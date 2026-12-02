import { DatabaseSync } from "node:sqlite"

import type { RealtimeSqliteStorage } from "@atom.io/realtime/server/cloudflare"
import {
	createMosaicDomainCheckpointCoordinator,
	createSqliteMosaicCheckpointStorage,
	SqliteMosaicDomainBatchStorage,
	stageMosaicDomainExternalCheckpointGraph,
} from "@atom.io/realtime/server/cloudflare"
import {
	testMosaicDomainBatchStorageAdapter,
	testMosaicDomainCheckpointStorageAdapter,
} from "@atom.io/realtime/testing/headless"
import { expect, test, vi } from "vitest"

function sqlite(database: DatabaseSync): RealtimeSqliteStorage {
	return {
		sql: {
			exec(query, ...bindings) {
				const rows = database.prepare(query).all(...bindings)
				return { toArray: () => rows }
			},
		},
		transactionSync(callback) {
			database.exec(`BEGIN IMMEDIATE`)
			try {
				const result = callback()
				database.exec(`COMMIT`)
				return result
			} catch (error) {
				database.exec(`ROLLBACK`)
				throw error
			}
		},
	}
}

test(`SQLite adapter passes the public batch storage conformance contract`, async () => {
	const databases: DatabaseSync[] = []
	try {
		await testMosaicDomainBatchStorageAdapter(() => {
			const db = new DatabaseSync(`:memory:`)
			databases.push(db)
			return new SqliteMosaicDomainBatchStorage(sqlite(db))
		})
	} finally {
		for (const db of databases) db.close()
	}
})

test(`reconstruction preserves durable state and capacity checks roll back without changing it`, () => {
	const db = new DatabaseSync(`:memory:`)
	try {
		const state = sqlite(db)
		const storage = new SqliteMosaicDomainBatchStorage(state, {
			maxBatchesPerDomain: 1,
		})
		const domain = {
			definition: { key: `test`, version: 1 },
			instance: `document`,
		}
		const first = {
			batch: {
				affectedMembers: [],
				actor: `actor`,
				dependencies: [],
				domain,
				group: null,
				id: `one`,
				operations: [],
				protocolVersion: 1 as const,
				sequence: 1,
				session: `session`,
			},
			revision: 1,
		}
		expect(
			storage.appendBatch({
				accepted: first,
				expectedRevision: 0,
				fingerprint: `one`,
			}).status,
		).toBe(`accepted`)
		const restarted = new SqliteMosaicDomainBatchStorage(state, {
			maxBatchesPerDomain: 1,
		})
		expect(restarted.recover(domain).tail).toEqual([first])
		expect(() =>
			restarted.appendBatch({
				accepted: {
					batch: { ...first.batch, id: `two`, sequence: 2 },
					revision: 2,
				},
				expectedRevision: 1,
				fingerprint: `two`,
			}),
		).toThrow(/capacity/)
		expect(restarted.recover(domain).headRevision).toBe(1)
		expect(restarted.receipt(domain, `two`)).toBeNull()
	} finally {
		db.close()
	}
})

test(`bounds retained UTF-8 bytes per Domain across reconstruction`, () => {
	using db = new DatabaseSync(`:memory:`)
	const state = sqlite(db)
	const domain = {
		definition: { key: `document`, version: 1 },
		instance: `one`,
	}
	const first = {
		batch: {
			affectedMembers: [],
			actor: `actor`,
			dependencies: [],
			domain,
			group: null,
			id: `é`,
			operations: [],
			protocolVersion: 1 as const,
			sequence: 1,
			session: `session`,
		},
		revision: 1,
	}
	const second = {
		batch: { ...first.batch, id: `x`, sequence: 2 },
		revision: 2,
	}
	const written = { accepted: first, expectedRevision: 0, fingerprint: `one` }
	const storage = new SqliteMosaicDomainBatchStorage(state)
	expect(storage.appendBatch(written).status).toBe(`accepted`)
	const restarted = new SqliteMosaicDomainBatchStorage(state, {
		maxRetainedBytesPerDomain:
			JSON.stringify(first).length + JSON.stringify(second).length,
	})
	expect(restarted.appendBatch(written).status).toBe(`duplicate`)
	expect(() =>
		restarted.appendBatch({
			accepted: second,
			expectedRevision: 1,
			fingerprint: `two`,
		}),
	).toThrow(/byte capacity/)
	expect(restarted.receipt(domain, second.batch.id)).toBeNull()
	expect(restarted.recover(domain)).toEqual({ headRevision: 1, tail: [first] })
	const other = { ...domain, instance: `two` }
	expect(
		restarted.appendBatch({
			...written,
			accepted: { ...first, batch: { ...first.batch, domain: other } },
		}).status,
	).toBe(`accepted`)
})

test(`rejects invalid SQLite writes before advancing the head and detects incomplete recovery`, () => {
	const db = new DatabaseSync(`:memory:`)
	try {
		const state = sqlite(db)
		expect(
			() => new SqliteMosaicDomainBatchStorage(state, { maxDomains: 0 }),
		).toThrow(/positive/)
		const storage = new SqliteMosaicDomainBatchStorage(state, {
			maxDomains: 1,
			maxBatchBytes: 1024,
		})
		const domain = {
			definition: { key: `document`, version: 1 },
			instance: `one`,
		}
		const batch = {
			affectedMembers: [],
			actor: `actor`,
			dependencies: [],
			domain,
			group: null,
			id: `first`,
			operations: [],
			protocolVersion: 1 as const,
			sequence: 1,
			session: `session`,
		}
		const write = {
			accepted: { batch, revision: 1 },
			expectedRevision: 0,
			fingerprint: `first`,
		}
		expect(() =>
			storage.appendBatch({ ...write, fingerprint: `x`.repeat(1025) }),
		).toThrow(/fingerprint/)
		expect(() =>
			storage.appendBatch({
				...write,
				accepted: { batch: { ...batch, id: `x`.repeat(1024) }, revision: 1 },
			}),
		).toThrow(/byte limit/)
		expect(() =>
			storage.appendBatch({ ...write, accepted: { batch, revision: 2 } }),
		).toThrow(/revision/)
		expect(storage.recover(domain)).toEqual({ headRevision: 0, tail: [] })
		expect(storage.appendBatch(write).status).toBe(`accepted`)
		const other = { ...domain, instance: `two` }
		expect(() =>
			storage.appendBatch({
				...write,
				accepted: { batch: { ...batch, domain: other }, revision: 1 },
			}),
		).toThrow(/domain capacity/)
		expect(storage.recover(other)).toEqual({ headRevision: 0, tail: [] })
		expect(() => storage.recover(domain, -1)).toThrow(/non-negative/)
		const second = {
			batch: { ...batch, id: `second`, sequence: 2 },
			revision: 2,
		}
		expect(
			storage.appendBatch({
				accepted: second,
				expectedRevision: 1,
				fingerprint: `second`,
			}).status,
		).toBe(`accepted`)
		db.exec(`DELETE FROM atom_io_rt_batches WHERE revision = 1`)
		expect(() => storage.recover(domain)).toThrow(/gap/)
		db.exec(`DELETE FROM atom_io_rt_batches WHERE revision = 2`)
		expect(() => storage.recover(domain)).toThrow(/incomplete/)
	} finally {
		db.close()
	}
})

test(`SQLite checkpoint transactions survive reconstruction between every operation`, async () => {
	const db = new DatabaseSync(`:memory:`)
	try {
		const state = sqlite(db)
		await testMosaicDomainCheckpointStorageAdapter(() =>
			createSqliteMosaicCheckpointStorage(state),
		)
	} finally {
		db.close()
	}
})

test(`checkpoint capacity failures atomically preserve the existing graph and leases`, async () => {
	const db = new DatabaseSync(`:memory:`)
	try {
		const storage = sqlite(db)
		expect(() =>
			createSqliteMosaicCheckpointStorage(storage, { maxDomainBytes: 0 }),
		).toThrow(/capacity/)
		const checkpoint = createSqliteMosaicCheckpointStorage(storage, {
			maxDomains: 1,
			maxDomainBytes: 600,
		})
		const domain = { definition: { key: `test`, version: 1 }, instance: `one` }
		const lease = { id: `reader`, kind: `session` as const, minimumRevision: 0 }
		await checkpoint.upsertCheckpointRetentionLease(domain, lease)
		expect(() =>
			checkpoint.upsertCheckpointRetentionLease(domain, {
				...lease,
				id: `a`.repeat(480),
			}),
		).toThrow(/byte capacity/)
		const other = { ...domain, instance: `two` }
		expect(() =>
			checkpoint.upsertCheckpointRetentionLease(other, lease),
		).toThrow(/domain capacity/)
		expect((await checkpoint.checkpointHead(domain)).retentionEpoch).toBe(1)
		expect((await checkpoint.checkpointHead(other)).retentionEpoch).toBe(0)
		expect(await checkpoint.receipt(domain, `missing`)).toBeNull()
		expect(await checkpoint.recover(domain)).toEqual({
			headRevision: 0,
			tail: [],
		})
	} finally {
		db.close()
	}
})

test(`SQLite preserves accepted external roots across restart, duplicate delivery, and garbage collection`, async () => {
	const db = new DatabaseSync(`:memory:`)
	try {
		const storage = createSqliteMosaicCheckpointStorage(sqlite(db))
		const domain = {
			definition: { key: `document`, version: 1 },
			instance: `one`,
		}
		const proposal = {
			id: `external`,
			expiresAfterRevision: 1,
			expiresAt: Date.now() + 60_000,
			minimumRevision: 0,
		}
		const staged = await stageMosaicDomainExternalCheckpointGraph({
			baseRevision: 1,
			domain,
			proposal,
			storage,
			updates: [{ index: `text`, path: `root`, value: `value` }],
		})
		const write = {
			accepted: {
				revision: 1,
				batch: {
					affectedMembers: [],
					actor: `a`,
					dependencies: [],
					domain,
					group: null,
					id: `b`,
					operations: [],
					protocolVersion: 1 as const,
					sequence: 1,
					session: `s`,
				},
			},
			checkpointProposals: [{ id: proposal.id, rootKey: staged.rootKey }],
			expectedRevision: 0,
			fingerprint: `receipt`,
		}
		expect((await storage.appendBatch(write)).status).toBe(`accepted`)
		const restarted = createSqliteMosaicCheckpointStorage(sqlite(db))
		expect((await restarted.appendBatch(write)).status).toBe(`duplicate`)
		const head = await restarted.checkpointHead(domain)
		expect(head.acceptedRootKeys).toEqual([staged.rootKey])
		await restarted.collectCheckpointGarbage({
			domain,
			expectedRetentionEpoch: head.retentionEpoch,
		})
		expect(
			(await restarted.readCheckpointObject(domain, staged.rootKey))?.kind,
		).toBe(`external-root`)
	} finally {
		db.close()
	}
})

const sqliteCheckpointDomain = {
	definition: { key: `checkpoint-review`, version: 1 },
	instance: `one`,
}
const checkpointBatch = (revision: number) => ({
	accepted: {
		revision,
		batch: {
			affectedMembers: [],
			actor: `alice`,
			dependencies: [],
			domain: sqliteCheckpointDomain,
			group: null,
			id: `batch-${revision}`,
			operations: [],
			protocolVersion: 1 as const,
			sequence: revision,
			session: `session`,
		},
	},
	expectedRevision: revision - 1,
	fingerprint: `record-${revision}`,
})

test(`SQLite checkpoint reclamation repeatedly restores append capacity without dropping the session fence`, async () => {
	const db = new DatabaseSync(`:memory:`)
	try {
		const storage = createSqliteMosaicCheckpointStorage(sqlite(db), {
			maxDomainBytes: 8_192,
		})
		const domain = sqliteCheckpointDomain
		const coordinator = createMosaicDomainCheckpointCoordinator({
			domain,
			readMember: () => null,
			storage,
		})
		let reclaimed = 0
		for (let revision = 1; revision <= 100; revision++) {
			const batch = checkpointBatch(revision)
			try {
				expect((await storage.appendBatch(batch)).status).toBe(`accepted`)
			} catch (error) {
				expect(error).toMatchObject({
					message: `SQLite checkpoint domain byte capacity exhausted.`,
				})
				const head = await storage.openCheckpointRead(domain, `full-domain-read`)
				expect(head.headRevision).toBe(revision - 1)
				await storage.deleteCheckpointRetentionLease(domain, `full-domain-read`)
				await coordinator.checkpoint()
				const published = await storage.checkpointHead(domain)
				const reclaimedResult = await storage.collectCheckpointGarbage({
					domain,
					expectedRetentionEpoch: published.retentionEpoch,
				})
				expect(reclaimedResult.status).toBe(`collected`)
				expect((await storage.appendBatch(batch)).status).toBe(`accepted`)
				reclaimed++
			}
		}
		expect(reclaimed).toBeGreaterThan(2)
		expect(await storage.receipt(domain, `batch-1`)).toBeNull()
		expect((await storage.appendBatch(checkpointBatch(100))).status).toBe(
			`duplicate`,
		)
		const old = checkpointBatch(1)
		expect(
			await storage.appendBatch({
				...old,
				accepted: { ...old.accepted, revision: 101 },
				expectedRevision: 100,
			}),
		).toEqual({ actualSequence: 100, status: `retired` })
	} finally {
		db.close()
	}
})

test(`SQLite checkpoint probes don't reserve domains and legacy data requires explicit migration`, async () => {
	const db = new DatabaseSync(`:memory:`)
	try {
		const state = sqlite(db)
		const storage = createSqliteMosaicCheckpointStorage(state, { maxDomains: 1 })
		for (let probe = 0; probe < 3; probe++) {
			const domain = { ...sqliteCheckpointDomain, instance: `probe-${probe}` }
			expect(
				await storage.deleteCheckpointRetentionLease(domain, `missing`),
			).toBe(0)
			expect(
				(await storage.openCheckpointRead(domain, `read`)).retentionEpoch,
			).toBe(0)
			expect(
				(
					await storage.collectCheckpointGarbage({
						domain,
						expectedRetentionEpoch: 0,
					})
				).retentionEpoch,
			).toBe(0)
		}
		expect((await storage.appendBatch(checkpointBatch(1))).status).toBe(
			`accepted`,
		)
	} finally {
		db.close()
	}
	const legacy = new DatabaseSync(`:memory:`)
	try {
		const state = sqlite(legacy)
		const batch = new SqliteMosaicDomainBatchStorage(state)
		expect((await batch.appendBatch(checkpointBatch(1))).status).toBe(`accepted`)
		expect(() => createSqliteMosaicCheckpointStorage(state)).toThrow(
			/migrate existing/i,
		)
	} finally {
		legacy.close()
	}
})

test(`SQLite verifies an external graph based on a protected staged root after restarting`, async () => {
	const db = new DatabaseSync(`:memory:`)
	try {
		const domain = sqliteCheckpointDomain
		const adapter = () => createSqliteMosaicCheckpointStorage(sqlite(db))
		const proposal = {
			id: `parent`,
			expiresAfterRevision: 1,
			expiresAt: Date.now() + 60_000,
			minimumRevision: 0,
		}
		const parent = await stageMosaicDomainExternalCheckpointGraph({
			baseRevision: 1,
			domain,
			proposal,
			storage: adapter(),
			updates: [{ index: `text`, path: `one`, value: `old` }],
		})
		const child = await stageMosaicDomainExternalCheckpointGraph({
			baseRevision: 1,
			domain,
			proposal: { ...proposal, id: `child` },
			previousRootKey: parent.rootKey,
			storage: adapter(),
			updates: [{ index: `text`, path: `other`, value: `new` }],
		})
		expect(child.rootKey).not.toBe(parent.rootKey)
		expect(
			(await adapter().readCheckpointObject(domain, child.rootKey))?.kind,
		).toBe(`external-root`)
	} finally {
		db.close()
	}
})

test(`SQLite bounds read pins separately and restores capacity after their expiry`, async () => {
	const db = new DatabaseSync(`:memory:`)
	const now = vi.spyOn(Date, `now`).mockReturnValue(90_000)
	try {
		const state = sqlite(db)
		const limits = { maxDomainBytes: 1_280, maxSessionWatermarks: 1 }
		const storage = createSqliteMosaicCheckpointStorage(state, limits)
		const domain = sqliteCheckpointDomain
		expect((await storage.appendBatch(checkpointBatch(1))).status).toBe(
			`accepted`,
		)
		for (let index = 0; index < 32; index++) {
			const head = await storage.openCheckpointRead(domain, `read-${index}`)
			expect(head.headRevision).toBe(1)
		}
		const restarted = createSqliteMosaicCheckpointStorage(state, limits)
		expect(() => restarted.openCheckpointRead(domain, `read-next`)).toThrow(
			/read capacity/,
		)
		const second = checkpointBatch(2)
		expect(
			await restarted.appendBatch({
				...second,
				accepted: {
					...second.accepted,
					batch: {
						...second.accepted.batch,
						session: `new-session`,
						sequence: 1,
					},
				},
			}),
		).toEqual({ status: `session-capacity` })
		now.mockReturnValue(150_001)
		const head = await restarted.openCheckpointRead(domain, `read-0`)
		expect(head).toMatchObject({ headRevision: 1, retentionEpoch: 65 })
	} finally {
		now.mockRestore()
		db.close()
	}
})

test(`SQLite evicts oversized receipt windows and releases their operation reservations`, async () => {
	const db = new DatabaseSync(`:memory:`)
	try {
		const storage = createSqliteMosaicCheckpointStorage(sqlite(db), {
			maxDomainBytes: 32_768,
			maxRecentReceipts: 8,
		})
		const domain = sqliteCheckpointDomain
		const write = (revision: number, id: string) => {
			const request = checkpointBatch(revision)
			const address = { domain, member: `docs`, key: `one` }
			return storage.appendBatch({
				...request,
				accepted: {
					...request.accepted,
					batch: {
						...request.accepted.batch,
						affectedMembers: [address],
						operations: [
							{
								address,
								id,
								model: { key: `doc`, version: 1 },
								operation: { text: `a`.repeat(2_000) },
							},
						],
					},
				},
			})
		}
		expect((await write(1, `first`)).status).toBe(`accepted`)
		expect((await write(2, `second`)).status).toBe(`accepted`)
		expect(await storage.receipt(domain, `batch-1`)).toBeNull()
		expect((await storage.receipt(domain, `batch-2`))?.accepted.revision).toBe(2)
		expect((await write(3, `first`)).status).toBe(`accepted`)
		const tail = await storage.readCheckpointTail(domain, 0, 3)
		expect(tail.map(({ revision }) => revision)).toEqual([1, 2, 3])
	} finally {
		db.close()
	}
})
