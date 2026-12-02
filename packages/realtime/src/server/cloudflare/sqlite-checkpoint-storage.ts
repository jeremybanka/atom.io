import type { MosaicDomainIdentity } from "@atom.io/realtime"

import {
	InMemoryMosaicDomainCheckpointStorage,
	type MosaicDomainCheckpointStorageAdapter,
} from "../mosaic-domain-checkpoint-storage.ts"
import type { RealtimeSqliteStorage } from "./sqlite-batch-storage.ts"

const encoder = new TextEncoder()
const sizeOf = (value: string): number => encoder.encode(value).length
const MAX_READ_LEASES = 32
const READ_LEASE_MS = 60_000

/** Keep bounded read pins separate from application state in the durable payload. */
class CheckpointTransaction extends InMemoryMosaicDomainCheckpointStorage {
	readonly #readLeaseIds = new Set<string>()

	public encode(domain: MosaicDomainIdentity, includeReadLeases = true): string {
		const state = this.domainState(domain)
		const retentionLeases = [...state.retentionLeases]
		const readLeases = retentionLeases.filter(([id]) =>
			this.#readLeaseIds.has(id),
		)
		return JSON.stringify({
			acceptedRoots: [...state.acceptedCheckpointRoots].map(
				([rev, roots]) => [rev, [...roots]] as const,
			),
			externalGraphs: [...state.externalGraphs],
			headRevision: state.headRevision,
			objects: [...state.objects],
			operations: [...state.operations],
			receipts: [...state.receipts],
			recentReceiptIds: state.recentReceiptIds,
			...(includeReadLeases && readLeases.length > 0 ? { readLeases } : {}),
			retentionEpoch: state.retentionEpoch,
			retentionLeases: retentionLeases.filter(
				([id]) => !this.#readLeaseIds.has(id),
			),
			rootKey: state.rootKey,
			sessionWatermarks: [...state.sessionWatermarks],
			tail: [...state.tail],
		})
	}

	public decode(domain: MosaicDomainIdentity, encoded: string): void {
		const state = this.domainState(domain)
		type Entries<T> =
			T extends Map<infer Key, infer Value> ? [Key, Value][] : never
		type AcceptedRoots = Entries<typeof state.acceptedCheckpointRoots>[number]
		const disk = JSON.parse(encoded) as {
			acceptedRoots: [number, Entries<AcceptedRoots[1]>][]
			externalGraphs?: Entries<typeof state.externalGraphs>
			headRevision: number
			objects: Entries<typeof state.objects>
			operations: Entries<typeof state.operations>
			receipts: Entries<typeof state.receipts>
			recentReceiptIds: string[]
			readLeases?: Entries<typeof state.retentionLeases>
			retentionEpoch: number
			retentionLeases: Entries<typeof state.retentionLeases>
			rootKey: typeof state.rootKey
			sessionWatermarks: Entries<typeof state.sessionWatermarks>
			tail: Entries<typeof state.tail>
		}
		state.acceptedCheckpointRoots = new Map(
			disk.acceptedRoots.map(([rev, roots]) => [rev, new Map(roots)]),
		)
		state.externalGraphs = new Map(disk.externalGraphs)
		state.headRevision = disk.headRevision
		state.objects = new Map(disk.objects)
		state.operations = new Map(disk.operations)
		state.receipts = new Map(disk.receipts)
		state.recentReceiptIds = disk.recentReceiptIds
		state.retentionEpoch = disk.retentionEpoch
		state.retentionLeases = new Map(disk.retentionLeases)
		for (const [id, lease] of disk.readLeases ?? []) {
			this.#readLeaseIds.add(id)
			state.retentionLeases.set(id, lease)
		}
		state.rootKey = disk.rootKey
		state.sessionWatermarks = new Map(disk.sessionWatermarks)
		state.tail = new Map(disk.tail)
	}

	public isEmpty(domain: MosaicDomainIdentity): boolean {
		const state = this.domainState(domain)
		return (
			state.headRevision === 0 &&
			state.objects.size === 0 &&
			state.retentionLeases.size === 0
		)
	}

	public override openCheckpointRead(domain: MosaicDomainIdentity, id: string) {
		const state = this.domainState(domain)
		const now = Date.now()
		for (const previous of this.#readLeaseIds) {
			const lease = state.retentionLeases.get(previous)
			if (lease && (lease.expiresAt ?? Infinity) <= now) {
				this.deleteCheckpointRetentionLease(domain, previous)
			}
		}
		if (this.#readLeaseIds.size >= MAX_READ_LEASES)
			throw new Error(`SQLite checkpoint read capacity exhausted.`)
		const head = super.openCheckpointRead(domain, id)
		const lease = state.retentionLeases.get(id)!
		this.#readLeaseIds.add(id)
		state.retentionLeases.set(id, { ...lease, expiresAt: now + READ_LEASE_MS })
		return head
	}

	public override deleteCheckpointRetentionLease(
		domain: MosaicDomainIdentity,
		id: string,
	): number {
		this.#readLeaseIds.delete(id)
		return super.deleteCheckpointRetentionLease(domain, id)
	}

	public trimReceiptBytes(domain: MosaicDomainIdentity, limit: number): void {
		const state = this.domainState(domain)
		let remaining = limit
		for (let index = state.recentReceiptIds.length - 1; index >= 0; index--) {
			const id = state.recentReceiptIds[index]
			const receipt = state.receipts.get(id)!
			remaining -=
				sizeOf(JSON.stringify([id, receipt])) + sizeOf(JSON.stringify(id)) + 2
			for (const op of receipt.accepted.batch.operations) {
				remaining -= sizeOf(JSON.stringify([op.id, id])) + 1
			}
			if (remaining >= 0 || index === state.recentReceiptIds.length - 1) continue
			for (const retired of state.recentReceiptIds.splice(0, index + 1)) {
				const old = state.receipts.get(retired)!
				state.receipts.delete(retired)
				for (const op of old.accepted.batch.operations) {
					if (state.operations.get(op.id) === retired)
						state.operations.delete(op.id)
				}
			}
			break
		}
	}
}

/** Durable bounded domains with atomic root/tail publication and retention. */
export function createSqliteMosaicCheckpointStorage(
	storage: RealtimeSqliteStorage,
	options: {
		readonly maxDomainBytes?: number
		readonly maxDomains?: number
		/** Admission retains this much space for staging a new root before collection. */
		readonly checkpointReserveBytes?: number
		readonly maxRecentReceipts?: number
		readonly maxSessionWatermarks?: number
	} = {},
): MosaicDomainCheckpointStorageAdapter {
	const maxBytes = options.maxDomainBytes ?? 524_288
	const maxDomains = options.maxDomains ?? 16
	const reserve = options.checkpointReserveBytes ?? Math.floor(maxBytes / 4)
	const maxRecentReceipts =
		options.maxRecentReceipts ??
		Math.max(1, Math.min(128, Math.floor(maxBytes / 8_192)))
	if (
		!Number.isSafeInteger(maxDomains) ||
		maxDomains < 1 ||
		!Number.isSafeInteger(maxBytes) ||
		maxBytes < 1 ||
		maxBytes > 1_048_576 ||
		!Number.isSafeInteger(reserve) ||
		reserve < 0 ||
		reserve >= maxBytes
	)
		throw new Error(`Invalid SQLite checkpoint capacity.`)
	const sql = storage.sql
	const legacyTable =
		sql
			.exec(
				`SELECT name FROM sqlite_schema WHERE type='table' AND name='atom_io_rt_domains'`,
			)
			.toArray().length > 0
	if (
		legacyTable &&
		sql.exec(`SELECT 1 FROM atom_io_rt_domains LIMIT 1`).toArray().length
	)
		throw new Error(
			`Migrate existing SQLite batch storage before opening checkpoint storage.`,
		)
	sql.exec(
		`CREATE TABLE IF NOT EXISTS atom_io_rt_checkpoint_v1 (domain TEXT PRIMARY KEY, payload TEXT NOT NULL)`,
	)
	function run<T>(
		domain: MosaicDomainIdentity,
		write: boolean,
		operation: (engine: CheckpointTransaction, exists: boolean) => T,
		limit: number | null = maxBytes,
	): T {
		const key = JSON.stringify([
			domain.definition.key,
			domain.definition.version,
			domain.instance,
		])
		return storage.transactionSync(() => {
			const row = sql
				.exec(`SELECT payload FROM atom_io_rt_checkpoint_v1 WHERE domain=?`, key)
				.toArray()[0]
			const engine = new CheckpointTransaction({
				maxRecentReceipts,
				...(options.maxSessionWatermarks === undefined
					? {}
					: { maxSessionWatermarks: options.maxSessionWatermarks }),
			})
			if (row) engine.decode(domain, String(row[`payload`]))
			const before = write ? engine.encode(domain) : undefined
			const beforeBytes =
				write && limit !== null ? sizeOf(engine.encode(domain, false)) : 0
			const result = operation(engine, row !== undefined)
			if (write && (row || !engine.isEmpty(domain))) {
				const payload = engine.encode(domain)
				if (payload === before) return result
				if (limit !== null) {
					const bytes = sizeOf(engine.encode(domain, false))
					if (bytes > limit && (!row || bytes > beforeBytes))
						throw new Error(`SQLite checkpoint domain byte capacity exhausted.`)
				}
				if (
					!row &&
					Number(
						sql
							.exec(`SELECT COUNT(*) AS count FROM atom_io_rt_checkpoint_v1`)
							.toArray()[0]?.[`count`],
					) >= maxDomains
				)
					throw new Error(`SQLite checkpoint domain capacity exhausted.`)
				sql.exec(
					`INSERT INTO atom_io_rt_checkpoint_v1(domain,payload) VALUES (?,?) ON CONFLICT(domain) DO UPDATE SET payload=excluded.payload`,
					key,
					payload,
				)
			}
			return result
		})
	}
	return {
		appendBatch: (request) =>
			run(
				request.accepted.batch.domain,
				true,
				(engine) => {
					const result = engine.appendBatch(request)
					if (result.status === `accepted`)
						engine.trimReceiptBytes(
							request.accepted.batch.domain,
							Math.floor(maxBytes / 8),
						)
					return result
				},
				maxBytes - reserve,
			),
		checkpointHead: (domain) =>
			run(domain, false, (engine) => engine.checkpointHead(domain)),
		collectCheckpointGarbage: (request) =>
			run(request.domain, true, (engine, exists) => {
				const result = engine.collectCheckpointGarbage(request)
				return exists ? result : { ...result, retentionEpoch: 0 }
			}),
		commitCheckpoint: (request) =>
			run(request.domain, true, (engine) => engine.commitCheckpoint(request)),
		deleteCheckpointRetentionLease: (domain, id) =>
			run(domain, true, (engine) =>
				engine.deleteCheckpointRetentionLease(domain, id),
			),
		listCheckpointObjects: (domain, page) =>
			run(domain, false, (engine) => engine.listCheckpointObjects(domain, page)),
		openCheckpointRead: (domain, id) =>
			run(
				domain,
				true,
				(engine, exists) => {
					const head = engine.openCheckpointRead(domain, id)
					if (exists) return head
					// There is no root or tail to pin before the first write.
					engine.deleteCheckpointRetentionLease(domain, id)
					return { ...head, retentionEpoch: 0 }
				},
				null,
			),
		readCheckpointObject: (domain, key) =>
			run(domain, false, (engine) => engine.readCheckpointObject(domain, key)),
		readCheckpointTail: (domain, after, through) =>
			run(domain, false, (engine) =>
				engine.readCheckpointTail(domain, after, through),
			),
		receipt: (domain, id) =>
			run(domain, false, (engine) => engine.receipt(domain, id)),
		recover: (domain, after) =>
			run(domain, false, (engine) => engine.recover(domain, after)),
		stageCheckpointObjects: (domain, objects, stage) =>
			run(domain, true, (engine) =>
				engine.stageCheckpointObjects(domain, objects, {
					...stage,
					limits: {
						...(stage?.limits === undefined &&
						!stage?.externalGraph &&
						!stage?.proposal
							? {
									maxObjectDepth: Number.MAX_SAFE_INTEGER,
									maxObjectNodes: Number.MAX_SAFE_INTEGER,
									maxStagedObjects: Number.MAX_SAFE_INTEGER,
								}
							: {}),
						...stage?.limits,
						maxStagedBytes: Math.min(
							maxBytes,
							stage?.limits?.maxStagedBytes ?? maxBytes,
						),
					},
				}),
			),
		upsertCheckpointRetentionLease: (domain, lease) =>
			run(domain, true, (engine) =>
				engine.upsertCheckpointRetentionLease(domain, lease),
			),
	}
}
