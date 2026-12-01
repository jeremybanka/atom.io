import { DatabaseSync } from "node:sqlite"

import type { RealtimeSqliteStorage } from "@atom.io/realtime/server/cloudflare"
import { SqliteMosaicDomainBatchStorage } from "@atom.io/realtime/server/cloudflare"
import { testMosaicDomainBatchStorageAdapter } from "@atom.io/realtime/testing/headless"
import { expect, test } from "vitest"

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
