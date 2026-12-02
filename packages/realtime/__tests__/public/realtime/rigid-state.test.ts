import type { StandardSchemaV1 } from "@atom.io/realtime"
import {
	createRigidStateClient,
	type RigidStateClientOptions,
} from "@atom.io/realtime/client"
import {
	createRigidStateServer,
	type RigidStateServerOptions,
} from "@atom.io/realtime/server"
import {
	createDeterministicTransport,
	VirtualClock,
} from "@atom.io/realtime/testing/headless"
import { Silo } from "atom.io"
import { getFromStore, setIntoStore } from "atom.io/internal"
import { z } from "zod"

const tick = async () => {
	for (let i = 0; i < 30; i++) await Promise.resolve()
}
function fixture(
	schema: StandardSchemaV1<unknown, number> = z.number(),
	serverOptions: Partial<RigidStateServerOptions<number, string>> = {},
) {
	const clock = new VirtualClock()
	const transport = createDeterministicTransport({ clock })
	const authority = new Silo({
		name: `authority`,
		lifespan: `ephemeral`,
		isProduction: false,
	})
	const tokenAtom = authority.atom<number>({ key: `token`, default: 0 })
	const denied = new Set<string>()
	const writeDenied = new Set<string>()
	const server = createRigidStateServer({
		store: authority.store,
		token: tokenAtom,
		schema,
		clock,
		leaseDurationMs: 90,
		authorize: (identity: string, access) =>
			!denied.has(identity) &&
			(access !== `write` || !writeDenied.has(identity)),
		...serverOptions,
	})
	const clients: Array<{ dispose(): void }> = []
	function addClient(
		id: string,
		writable = true,
		clientOptions: Partial<RigidStateClientOptions<number>> = {},
	) {
		const silo = new Silo({
			name: id,
			lifespan: `ephemeral`,
			isProduction: false,
		})
		const valueAtom = silo.atom<number>({ key: `value`, default: -1 })
		const sockets = transport.createDuplex(
			{ id, role: `client` },
			{ id: `${id}-server`, role: `server` },
		)
		const stop = server.connect(sockets.right, id)
		const requests: Array<Record<string, unknown>> = []
		sockets.left.onAnyOutgoing((name, value) => {
			if (name.startsWith(`rigid:request:`))
				requests.push(value as Record<string, unknown>)
		})
		const client = createRigidStateClient({
			store: silo.store,
			token: valueAtom,
			resource: tokenAtom.key,
			socket: sockets.left,
			schema: z.number(),
			clock,
			writable,
			...clientOptions,
		})
		const entry = { client, silo, value: valueAtom, sockets, stop, requests }
		clients.push(client)
		return entry
	}
	return {
		authority,
		token: tokenAtom,
		clock,
		transport,
		denied,
		writeDenied,
		server,
		addClient,
		dispose() {
			for (const client of clients) client.dispose()
			server.dispose()
		},
	}
}

describe(`versioned Rigid state`, () => {
	test(`hydrates aliased state, accepts CAS writes, and preserves single-writer handoff`, async () => {
		const f = fixture()
		const a = f.addClient(`a`)
		const b = f.addClient(`b`)
		await tick()
		expect(a.client.state.status).toBe(`writable`)
		expect(b.client.state.status).toBe(`waiting`)
		const result = a.client.write(1)
		expect(getFromStore(a.silo.store, a.value)).toBe(0)
		await expect(result).resolves.toMatchObject({
			status: `accepted`,
			snapshot: { revision: 1, value: 1 },
		})
		await tick()
		expect(getFromStore(b.silo.store, b.value)).toBe(1)
		a.client.release()
		await tick()
		expect(b.client.state.status).toBe(`writable`)
		await expect(a.client.write(9)).resolves.toMatchObject({
			status: `rejected`,
			problem: { code: `lease-lost` },
		})
		f.dispose()
	})

	test(`rejects a write whose expected revision changes during async validation`, async () => {
		let finish!: (result: { value: number }) => void
		const schema: StandardSchemaV1<unknown, number> = {
			"~standard": {
				vendor: `test`,
				version: 1,
				validate: () =>
					new Promise((resolve) => {
						finish = resolve
					}),
			},
		}
		const f = fixture(schema)
		const a = f.addClient(`a`)
		await tick()
		const result = a.client.write(1)
		await tick()
		setIntoStore(f.authority.store, f.token, 5)
		finish({ value: 1 })
		await expect(result).resolves.toMatchObject({
			status: `rejected`,
			problem: { code: `conflict` },
		})
		await tick()
		expect(getFromStore(a.silo.store, a.value)).toBe(5)
		expect(getFromStore(f.authority.store, f.token)).toBe(5)
		f.dispose()
	})

	test(`fences an expired writer after asynchronous validation`, async () => {
		let finish!: (result: { value: number }) => void
		const f = fixture({
			"~standard": {
				vendor: `test`,
				version: 1,
				validate: () =>
					new Promise((resolve) => {
						finish = resolve
					}),
			},
		})
		const a = f.addClient(`a`)
		const b = f.addClient(`b`)
		await tick()
		const result = a.client.write(7)
		await tick()
		// Suppress client renewals while advancing the server's authority clock.
		f.transport.use({
			effect: { type: `drop` },
			filter: { direction: `client-to-server`, from: `a` },
		})
		f.clock.advance(90)
		await tick()
		finish({ value: 7 })
		await tick()
		expect(getFromStore(f.authority.store, f.token)).toBe(0)
		expect(b.client.state.status).toBe(`writable`)
		await expect(result).resolves.toMatchObject({
			status: `interrupted`,
			outcome: `unknown`,
		})
		f.dispose()
	})

	test(`revokes active reads and rechecks authorization after validation`, async () => {
		let finish!: (result: { value: number }) => void
		const f = fixture({
			"~standard": {
				vendor: `test`,
				version: 1,
				validate: () =>
					new Promise((resolve) => {
						finish = resolve
					}),
			},
		})
		const a = f.addClient(`a`)
		await tick()
		const result = a.client.write(7)
		await tick()
		f.denied.add(`a`)
		f.server.revalidate()
		await tick()
		finish({ value: 7 })
		await expect(result).resolves.toMatchObject({ status: `interrupted` })
		await tick()
		expect(a.client.state.status).toBe(`revoked`)
		setIntoStore(f.authority.store, f.token, 9)
		await tick()
		expect(getFromStore(a.silo.store, a.value)).toBe(0)
		f.dispose()
	})

	test(`rejects malformed values without poisoning the next publication`, async () => {
		const f = fixture(z.number().nonnegative())
		const a = f.addClient(`a`)
		await tick()
		await expect(a.client.write(-1)).resolves.toMatchObject({
			status: `rejected`,
			problem: { code: `invalid` },
		})
		await expect(a.client.write(2)).resolves.toMatchObject({
			status: `accepted`,
		})
		f.dispose()
	})

	test(`restores active subscription with a new epoch after a server restart`, async () => {
		const f = fixture()
		const a = f.addClient(`a`)
		await tick()
		const oldEpoch = a.client.state.snapshot!.epoch
		a.sockets.left.receive(`disconnect`, [])
		f.server.dispose()
		setIntoStore(f.authority.store, f.token, 4)
		const replacement = createRigidStateServer({
			store: f.authority.store,
			token: f.token,
			schema: z.number(),
			clock: f.clock,
			authorize: () => true,
		})
		replacement.connect(a.sockets.right, `a`)
		a.sockets.left.receive(`connect`, [])
		await tick()
		expect(a.client.state.snapshot?.epoch).not.toBe(oldEpoch)
		expect(a.client.state.snapshot?.value).toBe(4)
		expect(a.client.state.status).toBe(`writable`)
		f.dispose()
		replacement.dispose()
	})

	test(`settles lost acknowledgements and disposal with explicit unknown outcome`, async () => {
		const f = fixture()
		const a = f.addClient(`a`)
		await tick()
		f.transport.use({
			effect: { type: `drop` },
			filter: { direction: `server-to-client` },
		})
		const result = a.client.write(7)
		await tick()
		expect(getFromStore(f.authority.store, f.token)).toBe(7)
		a.client.dispose()
		await expect(result).resolves.toEqual({
			status: `interrupted`,
			outcome: `unknown`,
		})
		f.dispose()
	})
})

describe(`Rigid delayed and invalid traffic`, () => {
	test(`state broadcasts do not postpone lease renewal`, async () => {
		const f = fixture()
		const a = f.addClient(`a`)
		await tick()
		const generation = a.client.state.lease!.generation
		for (let i = 1; i <= 12; i++) {
			f.clock.advance(10)
			setIntoStore(f.authority.store, f.token, i)
			await tick()
		}
		expect(a.client.state.status).toBe(`writable`)
		expect(a.client.state.lease!.generation).toBe(generation)
		expect(a.client.state.lease!.expiresAt).toBeGreaterThan(120)
		f.dispose()
	})

	test(`retains the publication sequence after a late renewal of the same lease`, async () => {
		const f = fixture()
		const a = f.addClient(`a`)
		await tick()
		const { generation, renewAfterMs } = a.client.state.lease!
		await expect(a.client.write(1)).resolves.toMatchObject({
			status: `accepted`,
		})
		const stopDelay = f.transport.use({
			effect: { type: `delay`, by: renewAfterMs + 1 },
			filter: { direction: `server-to-client` },
		})
		f.clock.advance(renewAfterMs)
		await tick()
		f.clock.advance(renewAfterMs)
		expect(a.client.state.lease).toBeNull()
		expect(a.client.state.problem?.code).toBe(`lease-lost`)
		f.clock.advance(1)
		await tick()
		stopDelay()
		expect(a.client.state.lease?.generation).toBe(generation)
		await expect(a.client.write(2)).resolves.toMatchObject({
			status: `accepted`,
			snapshot: { value: 2 },
		})
		f.dispose()
	})

	test(`late acknowledgement settles its write without reverting newer state`, async () => {
		const f = fixture()
		const a = f.addClient(`a`)
		await tick()
		f.transport.use({
			effect: { type: `delay`, by: 5 },
			filter: {
				direction: `server-to-client`,
				predicate: ({ args }) =>
					(args[0] as { kind?: string }).kind === `result`,
			},
		})
		const result = a.client.write(1)
		await tick()
		setIntoStore(f.authority.store, f.token, 2)
		await tick()
		f.clock.advance(5)
		await expect(result).resolves.toMatchObject({
			status: `accepted`,
			snapshot: { value: 1 },
		})
		expect(a.client.state.snapshot!.value).toBe(2)
		expect(getFromStore(a.silo.store, a.value)).toBe(2)
		f.dispose()
	})

	test(`out of order complete snapshots cannot revert the client projection`, async () => {
		const f = fixture()
		const a = f.addClient(`a`, false)
		await tick()
		const stop = f.transport.use({
			effect: { type: `delay`, by: 5 },
			filter: { direction: `server-to-client` },
		})
		setIntoStore(f.authority.store, f.token, 1)
		stop()
		setIntoStore(f.authority.store, f.token, 2)
		await tick()
		f.clock.advance(5)
		await tick()
		expect(a.client.state.snapshot!.value).toBe(2)
		expect(a.client.state.status).toBe(`readonly`)
		f.dispose()
	})

	test(`malformed state metadata cannot apply even a schema-valid value`, async () => {
		const f = fixture()
		const a = f.addClient(`a`, false)
		let last: Record<string, unknown> = {}
		a.sockets.left.onAny((_, input) => {
			last = input as Record<string, unknown>
		})
		await tick()
		setIntoStore(f.authority.store, f.token, 1)
		await tick()
		a.sockets.left.receive(`rigid:response:${f.token.key}`, [
			{
				...last,
				delivery: 999,
				status: `writable`,
				lease: null,
				snapshot: {
					epoch: a.client.state.snapshot!.epoch,
					revision: 999,
					value: 999,
				},
			},
		])
		await tick()
		expect(a.client.state.status).toBe(`failed`)
		expect(getFromStore(a.silo.store, a.value)).toBe(1)
		f.dispose()
	})

	test(`disposal while disconnected prevents reconnect restoration`, async () => {
		const f = fixture()
		const a = f.addClient(`a`)
		await tick()
		a.sockets.left.receive(`disconnect`, [])
		a.client.dispose()
		a.sockets.left.receive(`connect`, [])
		await tick()
		expect(a.client.state.status).toBe(`disconnected`)
		f.dispose()
	})
})

describe(`Rigid service ownership`, () => {
	test(`an initially denied subscription recovers on grant without reconnecting`, async () => {
		const f = fixture()
		f.denied.add(`a`)
		const a = f.addClient(`a`)
		await tick()
		f.clock.advance(10_000)
		a.client.release()
		expect(a.client.state.status).toBe(`revoked`)
		setIntoStore(f.authority.store, f.token, 4)
		expect(getFromStore(a.silo.store, a.value)).toBe(-1)
		f.denied.delete(`a`)
		f.server.revalidate()
		await tick()
		expect(a.client.state).toMatchObject({
			status: `readonly`,
			snapshot: { value: 4 },
			problem: null,
		})
		f.dispose()
	})

	test(`a subscriber can release its lease when notified of a pending write`, async () => {
		const f = fixture()
		const a = f.addClient(`a`)
		await tick()
		const stop = a.client.subscribe((state) => {
			if (state.pending && state.lease) a.client.release()
		})
		const result = await a.client.write(1)
		expect(result.status).toBe(`rejected`)
		expect(getFromStore(f.authority.store, f.token)).toBe(0)
		stop()
		f.dispose()
	})

	test(`write revocation downgrades a waiting reader immediately`, async () => {
		const f = fixture()
		f.addClient(`a`)
		const b = f.addClient(`b`)
		await tick()
		expect(b.client.state.status).toBe(`waiting`)
		f.writeDenied.add(`b`)
		f.server.revalidate()
		await tick()
		expect(b.client.state.status).toBe(`readonly`)
		f.dispose()
	})

	test(`a broken socket cannot prevent broadcast to healthy clients`, async () => {
		const f = fixture()
		const a = f.addClient(`a`)
		const b = f.addClient(`b`, false)
		await tick()
		a.sockets.right.emit = () => {
			throw new Error(`socket closed`)
		}
		expect(() => {
			setIntoStore(f.authority.store, f.token, 3)
		}).not.toThrow()
		await tick()
		expect(getFromStore(b.silo.store, b.value)).toBe(3)
		f.dispose()
	})

	test(`a duplicate authority cannot grant an independent lease for the same token`, () => {
		const f = fixture()
		expect(() =>
			createRigidStateServer({
				store: f.authority.store,
				token: f.token,
				schema: z.number(),
				authorize: () => true,
			}),
		).toThrow(`already exists`)
		f.dispose()
		const replacement = createRigidStateServer({
			store: f.authority.store,
			token: f.token,
			schema: z.number(),
			authorize: () => true,
		})
		replacement.dispose()
	})
})

describe(`Rigid bounded failure outcomes`, () => {
	test.each([
		{ kind: `state`, snapshot: { epoch: ``, revision: 0, value: 1 } },
		{ kind: `state`, snapshot: { epoch: `server`, revision: 1, value: false } },
		{ kind: `unknown` },
		{
			kind: `state`,
			status: `unknown`,
			snapshot: { epoch: `server`, revision: 1, value: 1 },
		},
		{
			kind: `state`,
			status: `readonly`,
			snapshot: { epoch: `different`, revision: 1, value: 1 },
		},
	])(
		`rejects invalid full state metadata %# before changing the projection`,
		async (response) => {
			const f = fixture(z.number(), { epoch: `server` })
			const a = f.addClient(`a`, false)
			await tick()
			a.sockets.left.receive(`rigid:response:token`, [
				{
					...response,
					protocol: 1,
					subscription: a.requests[0][`subscription`] as string,
					delivery: 15,
				},
			])
			await tick()
			expect(a.client.state.status).toBe(`failed`)
			expect(a.silo.getState(a.value)).toBe(0)
			f.dispose()
		},
	)

	test(`bounds pending publications and settles unacknowledged writes at the deadline`, async () => {
		const f = fixture()
		const a = f.addClient(`a`, false, { timeoutMs: 5, maxPendingWrites: 1 })
		await tick()
		a.client.claim()
		await tick()
		f.transport.use({
			effect: { type: `drop` },
			filter: { direction: `server-to-client` },
		})
		const first = a.client.write(1)
		await expect(a.client.write(2)).resolves.toMatchObject({
			status: `rejected`,
			problem: { code: `unavailable` },
		})
		await tick()
		f.clock.advance(5)
		await expect(first).resolves.toEqual({
			status: `interrupted`,
			outcome: `unknown`,
		})
		expect(a.client.state.pending).toBe(0)
		expect(f.authority.getState(f.token)).toBe(1)
		f.dispose()
	})

	test(`reported transport failure interrupts a pending write and clears its lease`, async () => {
		const f = fixture()
		const a = f.addClient(`a`)
		await tick()
		a.sockets.left.emit = () => {
			throw new Error(`closed`)
		}
		await expect(a.client.write(1)).resolves.toMatchObject({
			status: `interrupted`,
		})
		expect(a.client.state).toMatchObject({
			status: `failed`,
			lease: null,
			problem: { code: `unavailable` },
		})
		f.dispose()
	})

	test(`accepted receipts can hydrate a publication whose broadcast was lost`, async () => {
		const f = fixture()
		const a = f.addClient(`a`)
		await tick()
		f.transport.use({
			effect: { type: `drop` },
			filter: {
				direction: `server-to-client`,
				predicate: ({ args }) => (args[0] as { kind: string }).kind === `state`,
			},
		})
		await expect(a.client.write(4)).resolves.toMatchObject({
			status: `accepted`,
		})
		expect(a.silo.getState(a.value)).toBe(4)
		f.dispose()
	})

	test(`limits and authority epochs must be valid before registering a resource`, () => {
		expect(() => fixture(z.number(), { leaseDurationMs: 0 })).toThrow(`positive`)
		expect(() =>
			fixture(z.number(), { leaseDurationMs: 2_147_483_648 }),
		).toThrow(`out of range`)
		expect(() => fixture(z.number(), { epoch: `` })).toThrow(`epoch`)
		const f = fixture()
		expect(() => f.addClient(`a`, false, { maxMessageBytes: 0 })).toThrow(
			`positive`,
		)
		f.server.dispose()
		expect(() => f.addClient(`b`)).toThrow(`disposed`)
		f.dispose()
	})

	test(`revocation during validation rejects the publication without updating authority`, async () => {
		let finish!: () => void
		const f = fixture({
			"~standard": {
				vendor: `test`,
				version: 1,
				validate: () =>
					new Promise((resolve) => {
						finish = () => {
							resolve({ value: 5 })
						}
					}),
			},
		})
		const a = f.addClient(`a`)
		await tick()
		const first = a.client.write(5)
		await tick()
		f.writeDenied.add(`a`)
		finish()
		await expect(first).resolves.toMatchObject({
			status: `rejected`,
			problem: { code: `unauthorized` },
		})
		await tick()
		expect(a.client.state.status).toBe(`readonly`)
		expect(f.authority.getState(f.token)).toBe(0)
		a.client.claim()
		await tick()
		expect(a.client.state.status).toBe(`readonly`)
		f.dispose()
	})

	test(`one throwing validator cannot stall later publications`, async () => {
		const f = fixture({
			"~standard": {
				vendor: `test`,
				version: 1,
				validate: (value) => {
					if (value === 1) throw new Error(`unexpected`)
					return { value: Number(value) }
				},
			},
		})
		const a = f.addClient(`a`)
		await tick()
		await expect(a.client.write(1)).resolves.toMatchObject({
			status: `rejected`,
			problem: { code: `invalid` },
		})
		await expect(a.client.write(2)).resolves.toMatchObject({
			status: `accepted`,
		})
		a.sockets.right.receive(`disconnect`, [])
		a.stop()
		f.server.revalidate()
		f.dispose()
	})

	test(`valid state bursts coalesce independently of the pending write limit`, async () => {
		const f = fixture()
		const a = f.addClient(`a`, false, { maxPendingWrites: 1 })
		await tick()
		f.authority.setState(f.token, 1)
		f.authority.setState(f.token, 2)
		f.authority.setState(f.token, 3)
		await tick()
		expect(a.client.state.status).toBe(`readonly`)
		expect(a.silo.getState(a.value)).toBe(3)
		f.dispose()
	})

	test(`a transport-sized response budget rejects oversized hydration`, async () => {
		const f = fixture()
		const a = f.addClient(`a`, false, { maxMessageBytes: 4 })
		await tick()
		expect(a.client.state.status).toBe(`failed`)
		expect(a.silo.getState(a.value)).toBe(-1)
		f.dispose()
	})
})

test(`the server enforces outstanding write and sequence limits across lease handoff`, async () => {
	let finish!: () => void
	const f = fixture(
		{
			"~standard": {
				vendor: `test`,
				version: 1,
				validate: () =>
					new Promise((resolve) => {
						finish = () => {
							resolve({ value: 1 })
						}
					}),
			},
		},
		{ maxPendingWrites: 1 },
	)
	const a = f.addClient(`a`)
	await tick()
	a.client.claim()
	const first = a.client.write(1)
	const second = a.client.write(2)
	await expect(second).resolves.toMatchObject({
		status: `rejected`,
		problem: { code: `unavailable` },
	})
	finish()
	await expect(first).resolves.toMatchObject({ status: `accepted` })
	const lastWrite = a.requests.at(-1)!
	const replies: Array<Record<string, unknown>> = []
	a.sockets.left.on(`rigid:response:token`, (response) => {
		replies.push(response as Record<string, unknown>)
	})
	const envelope = {
		protocol: 1,
		kind: `write`,
		subscription: lastWrite[`subscription`] as string,
		sequence: 1,
		generation: lastWrite[`generation`] as number,
		requestId: `stale-publication`,
		epoch: lastWrite[`epoch`] as string,
		revision: 0,
		value: 2,
	}
	a.sockets.left.emit(`rigid:request:token`, envelope)
	expect(replies).toContainEqual(
		expect.objectContaining({
			kind: `result`,
			problem: expect.objectContaining({ code: `invalid` }),
		}),
	)
	replies.length = 0
	a.client.release()
	a.sockets.left.emit(`rigid:request:token`, envelope)
	expect(replies).toContainEqual(
		expect.objectContaining({
			kind: `result`,
			problem: expect.objectContaining({ code: `lease-lost` }),
		}),
	)
	a.client.dispose()
	f.server.revalidate()
	f.authority.setState(f.token, 7)
	replies.length = 0
	a.sockets.left.emit(`rigid:request:token`, envelope)
	expect(replies).toHaveLength(0)
	f.dispose()
})

test(`rejects writes outside either endpoint's byte budget without breaking the next sequence`, async () => {
	const f = fixture(z.number(), { maxMessageBytes: 300 })
	const a = f.addClient(`a`, true, { maxMessageBytes: 600 })
	await tick()
	const local = `l`.repeat(600) as unknown as number
	const remote = `r`.repeat(350) as unknown as number
	await expect(a.client.write(local)).resolves.toMatchObject({
		status: `rejected`,
		problem: { code: `invalid` },
	})
	await expect(a.client.write(remote)).resolves.toMatchObject({
		status: `rejected`,
		problem: { code: `invalid` },
	})
	await expect(a.client.write(4)).resolves.toMatchObject({ status: `accepted` })
	expect(f.authority.getState(f.token)).toBe(4)
	f.dispose()
})

test(`keeps a reader subscribed through a temporarily unavailable snapshot`, async () => {
	const f = fixture(z.number(), { maxMessageBytes: 300 })
	const a = f.addClient(`a`, false)
	await tick()
	f.authority.setState(f.token, `x`.repeat(400) as unknown as number)
	await tick()
	expect(a.client.state).toMatchObject({
		status: `failed`,
		problem: { code: `unavailable` },
	})
	f.authority.setState(f.token, 7)
	await tick()
	expect(a.client.state).toMatchObject({
		status: `readonly`,
		snapshot: { value: 7 },
	})
	f.dispose()
})

test(`a missed initial snapshot recovers on later delivery even if an observer throws`, async () => {
	const f = fixture()
	const restore = f.transport.use({
		effect: { type: `drop` },
		filter: { direction: `server-to-client` },
	})
	const reader = f.addClient(`reader`, false, { timeoutMs: 10 })
	const report = vi
		.spyOn(reader.silo.store.logger, `error`)
		.mockImplementation(() => {})
	const broken = reader.client.subscribe(() => {
		throw new Error(`observer failure`)
	})
	const observed = vi.fn()
	const unsubscribe = reader.client.subscribe(observed)
	f.clock.advance(10)
	expect(reader.client.state).toMatchObject({
		status: `failed`,
		problem: { code: `unavailable`, reason: `The resource did not respond.` },
	})
	expect(report).toHaveBeenCalledOnce()
	expect(observed).toHaveBeenCalledOnce()
	restore()
	f.authority.setState(f.token, 3)
	await tick()
	expect(reader.client.state).toMatchObject({
		status: `readonly`,
		snapshot: { value: 3 },
	})
	expect(observed).toHaveBeenCalledTimes(2)
	broken()
	unsubscribe()
	f.dispose()
})

test(`an unavailable authorization callback revokes readers without interrupting peers`, async () => {
	let unavailable = false
	const f = fixture(z.number(), {
		authorize: (identity) => {
			if (identity === `affected` && unavailable)
				throw new Error(`policy unavailable`)
			return true
		},
	})
	const affected = f.addClient(`affected`, false)
	const healthy = f.addClient(`healthy`, false)
	await tick()
	unavailable = true
	f.authority.setState(f.token, 3)
	await tick()
	expect(affected.client.state.status).toBe(`revoked`)
	expect(healthy.client.state.snapshot?.value).toBe(3)
	f.dispose()
})

test(`an invalid rejection for a pending write interrupts the write and fails the stream`, async () => {
	const f = fixture()
	const writer = f.addClient(`writer`)
	await tick()
	const stop = f.transport.use({
		effect: { type: `drop` },
		filter: { direction: `client-to-server` },
	})
	const result = writer.client.write(1)
	const request = writer.requests.at(-1)
	writer.sockets.left.receive(`rigid:response:token`, [
		{
			kind: `result`,
			status: `rejected`,
			protocol: 1,
			subscription: request?.[`subscription`] as string,
			requestId: request?.[`requestId`] as string,
			delivery: 50,
			problem: { code: `unknown`, reason: `bad` },
		},
	])
	await expect(result).resolves.toMatchObject({ status: `interrupted` })
	expect(writer.client.state.status).toBe(`failed`)
	stop()
	f.dispose()
})

test(`a validator exception fails only the affected reader`, async () => {
	const f = fixture()
	const throwingSchema: StandardSchemaV1<unknown, number> = {
		"~standard": {
			version: 1,
			vendor: `test`,
			validate: () => {
				throw new Error(`validation failure`)
			},
		},
	}
	const affected = f.addClient(`affected`, false, { schema: throwingSchema })
	const healthy = f.addClient(`healthy`, false)
	await tick()
	expect(affected.client.state.status).toBe(`failed`)
	expect(affected.client.state.snapshot).toBeNull()
	expect(healthy.client.state.snapshot?.value).toBe(0)
	f.dispose()
})
