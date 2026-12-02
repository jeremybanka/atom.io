import {
	type EventListener,
	REALTIME_HYDRATION_CHUNKS,
	type RealtimeObservation,
	type Socket,
	type StandardSchemaV1,
} from "@atom.io/realtime"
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
import {
	getFromStore,
	getJsonTokenFromStore,
	setIntoStore,
} from "atom.io/internal"
import { UList } from "atom.io/transceivers/u-list"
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

	test(`unsubscribe observes lease completion without a snapshot`, async () => {
		const samples: RealtimeObservation[] = []
		const f = fixture(z.number(), {
			observe: (sample) => {
				samples.push(sample)
			},
		})
		const a = f.addClient(`lease-observer`)
		await tick()
		const subscription = a.requests[0][`subscription`]
		expect(samples).toContainEqual({
			stage: `snapshot`,
			traceId: subscription,
			durationMs: 0,
		})
		samples.length = 0
		f.clock.advance(12)
		a.client.dispose()
		expect(samples).toEqual([
			{
				stage: `lease`,
				traceId: subscription,
				durationMs: 12,
			},
		])
		f.dispose()
	})

	test(`a lease observer can claim without cancelling the next owner's expiry`, async () => {
		const leases: RealtimeObservation[] = []
		let reenter: (() => void) | undefined
		const f = fixture(z.number(), {
			observe: (sample) => {
				if (sample.stage !== `lease`) return
				leases.push(sample)
				if (leases.length === 1) reenter?.()
			},
		})
		const a = f.addClient(`a`)
		const b = f.addClient(`b`, false)
		await tick()
		reenter = () => {
			b.client.claim()
		}
		f.clock.advance(12)
		a.client.release()
		await tick()
		expect(b.client.state.status).toBe(`writable`)

		const c = f.addClient(`c`)
		await tick()
		expect(c.client.state.status).toBe(`waiting`)
		f.transport.use({
			effect: { type: `drop` },
			filter: { direction: `client-to-server`, from: `b` },
		})

		f.clock.advance(90)
		await tick()
		expect(c.client.state.status).toBe(`writable`)
		expect(leases).toEqual([
			{
				stage: `lease`,
				traceId: a.requests[0][`subscription`],
				durationMs: 12,
			},
			{
				stage: `lease`,
				traceId: b.requests[0][`subscription`],
				durationMs: 90,
			},
		])
		f.dispose()
	})

	test(`a snapshot observer can revoke a writer before its acknowledgement`, async () => {
		let revoke: (() => void) | undefined
		const f = fixture(z.number(), {
			observe: ({ stage }) => {
				if (stage === `snapshot`) revoke?.()
			},
		})
		const writer = f.addClient(`writer`)
		const reader = f.addClient(`reader`, false)
		await tick()
		expect(writer.client.state.status).toBe(`writable`)
		revoke = () => {
			revoke = undefined
			f.denied.add(`writer`)
			f.server.revalidate()
		}

		await expect(writer.client.write(4)).resolves.toMatchObject({
			status: `interrupted`,
		})
		await tick()
		expect(writer.client.state.status).toBe(`revoked`)
		expect(reader.client.state.snapshot?.value).toBe(4)
		expect(f.authority.getState(f.token)).toBe(4)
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

test(`a client timeline records only explicitly scoped projections and local undo stays local`, async () => {
	const f = fixture()
	const followed = f.addClient(`followed`, false)
	const other = f.addClient(`other`, false)
	await tick()
	const trackedTimeline = followed.silo.timeline({
		key: `tracked`,
		scope: [followed.value],
	})
	const draftAtom = other.silo.atom<number>({ key: `draft`, default: 0 })
	const untrackedTimeline = other.silo.timeline({
		key: `untracked`,
		scope: [draftAtom],
	})
	f.authority.setState(f.token, 1)
	await tick()
	expect(followed.silo.inspectTimeline(trackedTimeline).length).toBe(1)
	expect(other.silo.inspectTimeline(untrackedTimeline).length).toBe(0)
	followed.silo.undo(trackedTimeline)
	expect(followed.silo.getState(followed.value)).toBe(0)
	expect(f.authority.getState(f.token)).toBe(1)
	expect(followed.client.state.snapshot?.value).toBe(1)
	f.authority.setState(f.token, 2)
	await tick()
	expect(followed.silo.getState(followed.value)).toBe(2)
	f.dispose()
})

test(`a new session hydrates even when the previous session's validation never completes`, async () => {
	const f = fixture()
	let first = true
	const a = f.addClient(`a`, false, {
		schema: {
			"~standard": {
				version: 1,
				vendor: `test`,
				validate(input) {
					if (first) {
						first = false
						return new Promise(() => {})
					}
					return { value: Number(input) }
				},
			},
		},
	})
	await tick()
	expect(a.client.state.status).toBe(`hydrating`)
	a.sockets.left.receive(`disconnect`, [])
	f.authority.setState(f.token, 3)
	a.sockets.left.receive(`connect`, [])
	await tick()
	expect(a.client.state.snapshot?.value).toBe(3)
	f.dispose()
})

test(`late hydration recovers an unavailable resource and never grants an expired write generation`, async () => {
	const f = fixture()
	f.transport.use({
		effect: { type: `delay`, by: 6 },
		filter: { direction: `server-to-client` },
	})
	const a = f.addClient(`a`, false, { timeoutMs: 5 })
	f.clock.advance(5)
	expect(a.client.state.status).toBe(`unavailable`)
	f.clock.advance(1)
	await tick()
	expect(a.client.state.status).toBe(`readonly`)
	const observed: string[] = []
	const unobserve = a.client.subscribe((state) => {
		observed.push(state.status)
	})
	const response = a.sockets.right.emit.bind(a.sockets.right)
	let delayed: Parameters<EventListener> | undefined
	a.sockets.right.emit = (name, ...args) => {
		if (
			name === `rigid:response:token` &&
			(args[0] as { status?: string }).status === `writable`
		)
			delayed = args
	}
	a.client.claim()
	f.authority.setState(f.token, 1)
	a.client.release()
	a.sockets.right.emit = response
	expect(delayed).toBeDefined()
	a.sockets.left.receive(`rigid:response:token`, delayed!)
	await tick()
	expect(a.client.state.lease).toBeNull()
	expect(a.client.state.snapshot?.value).toBe(1)
	expect(observed).not.toContain(`writable`)
	unobserve()
	f.dispose()
})

test(`server delivery bounds report unavailable without applying an oversized snapshot`, async () => {
	const f = fixture(z.number(), { maxMessageBytes: 135 })
	const a = f.addClient(`a`, false)
	await tick()
	expect(a.client.state).toMatchObject({
		status: `unavailable`,
		problem: { code: `unavailable` },
		snapshot: null,
	})
	f.dispose()
})

test.each([`regular`, `regular-family`, `mutable`, `mutable-family`] as const)(
	`version and lease lifecycle on %s projections`,
	async (kind) => {
		const clock = new VirtualClock()
		const transport = createDeterministicTransport({ clock })
		const sockets = transport.createDuplex(
			{ id: `client`, role: `client` },
			{ id: `server`, role: `server` },
		)
		const makeStore = (name: string) =>
			new Silo({ name, lifespan: `ephemeral`, isProduction: false })
		const pick = (silo: Silo) => {
			switch (kind) {
				case `regular`:
					return silo.atom<number[]>({ key: `v`, default: [] })
				case `regular-family`:
					return silo.findState(
						silo.atomFamily<number[], string>({ key: `v`, default: [] }),
						`member`,
					)
				case `mutable`:
					return getJsonTokenFromStore(
						silo.store,
						silo.mutableAtom<UList<number>>({ key: `v`, class: UList }),
					)
				case `mutable-family`:
					return getJsonTokenFromStore(
						silo.store,
						silo.findState(
							silo.mutableAtomFamily<UList<number>, string>({
								key: `v`,
								class: UList,
							}),
							`member`,
						),
					)
			}
		}
		let allowed = true
		const schema = z.array(z.number())
		const authority = makeStore(`authority`)
		const projection = makeStore(`projection`)
		const token = pick(authority)
		const server = createRigidStateServer({
			store: authority.store,
			token,
			schema,
			clock,
			authorize: () => allowed,
		})
		server.connect(sockets.right, `user`)
		const client = createRigidStateClient({
			store: projection.store,
			token: pick(projection),
			socket: sockets.left,
			schema,
			clock,
			writable: true,
		})
		let publication: NonNullable<Parameters<EventListener>[0]> | undefined
		sockets.left.onAnyOutgoing((name, frame) => {
			if (name === `rigid:request:${token.key}`) {
				if (
					frame &&
					typeof frame === `object` &&
					`kind` in frame &&
					frame[`kind`] === `write`
				)
					publication = frame
			}
		})
		await tick()
		const firstGeneration = client.state.lease!.generation
		const initialRevision = client.state.snapshot!.revision
		await expect(client.write([2])).resolves.toMatchObject({
			status: `accepted`,
			snapshot: { value: [2] },
		})
		const acceptedRevision = client.state.snapshot!.revision
		expect(acceptedRevision).toBeGreaterThan(initialRevision)
		expect(authority.getState(token)).toEqual([2])
		allowed = false
		server.revalidate()
		expect(client.state.status).toBe(`revoked`)
		await expect(client.write([3])).resolves.toMatchObject({
			status: `rejected`,
		})
		if (!publication) throw new Error(`Expected a captured publication`)
		sockets.left.emit(`rigid:request:${token.key}`, publication)
		expect(authority.getState(token)).toEqual([2])
		allowed = true
		server.revalidate()
		await tick()
		expect(client.state.lease!.generation).toBeGreaterThan(firstGeneration)
		sockets.left.receive(`disconnect`, [])
		sockets.right.receive(`disconnect`, [])
		expect(client.state.status).toBe(`disconnected`)
		authority.setState(token, [5])
		server.connect(sockets.right, `user`)
		sockets.left.receive(`connect`, [])
		await tick()
		expect(client.state).toMatchObject({
			status: `writable`,
			snapshot: { value: [5] },
		})
		expect(client.state.snapshot!.revision).toBeGreaterThan(acceptedRevision)
		sockets.left.emit(`rigid:request:${token.key}`, publication)
		await tick()
		expect(authority.getState(token)).toEqual([5])
		client.dispose()
		server.dispose()
	},
)

test(`a lost publication does not leave the writer permanently out of sequence`, async () => {
	const f = fixture()
	const a = f.addClient(`a`, true, { timeoutMs: 10 })
	await tick()
	const generation = a.client.state.lease!.generation
	const restore = f.transport.use({
		effect: { type: `drop` },
		filter: { direction: `client-to-server` },
	})
	const lost = a.client.write(1)
	restore()
	f.clock.advance(10)
	await expect(lost).resolves.toMatchObject({ status: `interrupted` })
	await expect(a.client.write(2)).resolves.toMatchObject({
		status: `rejected`,
		problem: { code: `invalid` },
	})
	await tick()
	expect(a.client.state.status).toBe(`readonly`)
	a.client.claim()
	await tick()
	expect(a.client.state.lease!.generation).toBeGreaterThan(generation)
	await expect(a.client.write(3)).resolves.toMatchObject({
		status: `accepted`,
		snapshot: { value: 3 },
	})
	f.dispose()
})

test(`fragmented hydration validates the configured model and recovers a missing part on resubscribe`, async () => {
	const f = fixture(z.number(), { chunkBytes: 24, modelVersion: 2 })
	const incompatible = f.addClient(`older`, false)
	await tick()
	expect(incompatible.client.state.status).toBe(`failed`)
	expect(incompatible.silo.getState(incompatible.value)).toBe(-1)
	const losePart = f.transport.use({
		effect: { type: `drop` },
		filter: {
			direction: `server-to-client`,
			predicate: ({ args }) => (args[0] as { index?: number }).index === 1,
		},
	})
	const a = f.addClient(`a`, false, { modelVersion: 2, timeoutMs: 5 })
	await tick()
	expect(a.client.state).toMatchObject({
		status: `unavailable`,
		problem: { reason: `Snapshot fragments are invalid or out of order.` },
	})
	f.clock.advance(5)
	expect(a.silo.getState(a.value)).toBe(-1)
	losePart()
	a.sockets.left.receive(`disconnect`, [])
	a.sockets.left.receive(`connect`, [])
	await tick()
	expect(a.client.state.snapshot).toMatchObject({
		value: 0,
		identity: { resource: `token`, modelVersion: 2, revision: 0 },
	})
	f.dispose()
})

test(`a larger Rigid snapshot invalidates an older projection and the subscription recovers`, async () => {
	const f = fixture(z.number(), { chunkBytes: 80, maxMessageBytes: 1024 })
	const a = f.addClient(`budget`, false, { maxMessageBytes: 420 })
	await tick()
	expect(a.client.state.snapshot?.value).toBe(0)
	Object.defineProperty(a.sockets.right, `canEncodeEvent`, {
		value: (event: string, ...args: unknown[]) =>
			new TextEncoder().encode(JSON.stringify({ event, args, v: 1 })).length <=
			512,
	})
	f.authority.setState(f.token, `a`.repeat(580) as unknown as number)
	await tick()
	expect(a.client.state).toMatchObject({
		status: `unavailable`,
		snapshot: null,
		problem: { reason: `The snapshot exceeds the configured transfer budget.` },
	})
	f.authority.setState(f.token, 9)
	await tick()
	expect(a.client.state.snapshot?.value).toBe(9)
	f.dispose()
})

test(`an authority with chunks enabled still serves an unfragmented snapshot to an older subscriber`, () => {
	const f = fixture(z.number(), { chunkBytes: 24 })
	const sockets = f.transport.createDuplex(
		{ id: `legacy`, role: `client` },
		{ id: `authority`, role: `server` },
	)
	const stop = f.server.connect(sockets.right, `legacy`)
	const received = vi.fn()
	sockets.left.on(`rigid:response:token`, received)
	sockets.left.emit(`rigid:request:token`, {
		protocol: 1,
		subscription: `legacy`,
		kind: `subscribe`,
	})
	expect(received).toHaveBeenCalledExactlyOnceWith(
		expect.objectContaining({
			kind: `state`,
			snapshot: expect.objectContaining({ value: 0 }),
		}),
	)
	stop()
	f.dispose()
})

test(`the first model version accepts an unfragmented snapshot from an older authority`, async () => {
	const f = fixture()
	const a = f.addClient(`legacy`, false)
	await tick()
	const { subscription } = a.requests[0]
	a.sockets.right.emit(`rigid:response:token`, {
		protocol: 1,
		subscription: subscription as string,
		delivery: 2,
		kind: `state`,
		status: `readonly`,
		lease: null,
		snapshot: { epoch: a.client.state.snapshot!.epoch, revision: 1, value: 42 },
	})
	await tick()
	expect(a.client.state.snapshot).toMatchObject({
		identity: { resource: `token`, modelVersion: 1, revision: 1 },
		value: 42,
	})
	f.dispose()
})

test(`rejects writes outside either endpoint's byte budget without breaking the next sequence`, async () => {
	const f = fixture(z.number(), { maxMessageBytes: 440 })
	const a = f.addClient(`a`, true, { maxMessageBytes: 780 })
	await tick()
	const local = `l`.repeat(780) as unknown as number
	const remote = `r`.repeat(480) as unknown as number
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
	const f = fixture(z.number(), { maxMessageBytes: 440 })
	const a = f.addClient(`a`, false)
	await tick()
	f.authority.setState(f.token, `x`.repeat(400) as unknown as number)
	await tick()
	expect(a.client.state).toMatchObject({
		status: `unavailable`,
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

test(`a subscription send failure remains failed after the hydration deadline`, () => {
	const f = fixture()
	f.transport.use({
		effect: { type: `drop` },
		filter: { direction: `client-to-server` },
	})
	const sockets = f.transport.createDuplex(
		{ id: `late`, role: `client` },
		{ id: `late-authority`, role: `server` },
	)
	sockets.left.emit = () => {
		throw new Error(`transport unavailable`)
	}
	const silo = new Silo({
		name: `late`,
		lifespan: `ephemeral`,
		isProduction: false,
	})
	const tokenAtom = silo.atom<number>({ key: `token`, default: -1 })
	const client = createRigidStateClient({
		store: silo.store,
		token: tokenAtom,
		socket: sockets.left,
		schema: z.number(),
		clock: f.clock,
		timeoutMs: 10,
	})
	f.clock.advance(10)
	expect(client.state).toMatchObject({
		status: `failed`,
		problem: { reason: `The transport could not send the request.` },
	})
	client.dispose()
	f.dispose()
})

test(`retries hydration once after the host installs authorization asynchronously`, async () => {
	const f = fixture()
	const sockets = f.transport.createDuplex(
		{ id: `late`, role: `client` },
		{ id: `late-authority`, role: `server` },
	)
	const silo = new Silo({
		name: `late`,
		lifespan: `ephemeral`,
		isProduction: false,
	})
	const tokenAtom = silo.atom<number>({ key: `token`, default: -1 })
	const client = createRigidStateClient({
		store: silo.store,
		token: tokenAtom,
		socket: sockets.left,
		schema: z.number(),
		clock: f.clock,
		timeoutMs: 10,
	})
	expect(client.state.status).toBe(`hydrating`)
	const stop = f.server.connect(sockets.right, `late`)
	f.clock.advance(10)
	await tick()
	expect(client.state).toMatchObject({
		status: `readonly`,
		snapshot: { value: 0 },
	})
	client.dispose()
	stop()
	f.dispose()
})

test(`uses normal JSON projection semantics and rejects writes that cannot be delivered`, async () => {
	const schema = z
		.unknown()
		.transform((value) => (value === 99 ? `x`.repeat(450) : value) as number)
	const f = fixture(schema, { maxMessageBytes: 540 })
	const a = f.addClient(`a`, true, {
		schema: z.unknown() as unknown as StandardSchemaV1<unknown, number>,
	})
	await tick()
	const stored = { title: `cue`, optional: undefined, date: new Date(0) }
	f.authority.setState(f.token, stored as unknown as number)
	await tick()
	expect(a.client.state).toMatchObject({
		status: `writable`,
		snapshot: { value: { title: `cue`, date: `1970-01-01T00:00:00.000Z` } },
	})
	expect(a.client.state.snapshot!.value).not.toHaveProperty(`optional`)
	await expect(a.client.write(99)).resolves.toMatchObject({
		status: `rejected`,
		problem: {
			code: `invalid`,
			reason: expect.stringContaining(`delivery budget`),
		},
	})
	expect(f.authority.getState(f.token)).toBe(stored)
	expect(await a.client.write(7)).toMatchObject({ status: `accepted` })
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
		status: `unavailable`,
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

test.each([
	{ status: `rejected`, problem: { code: `unknown`, reason: `bad` } },
	{ status: `invalid` },
])(
	`an invalid $status reply interrupts the pending write and fails the stream`,
	async (reply) => {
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
				...reply,
				protocol: 1,
				subscription: request?.[`subscription`] as string,
				requestId: request?.[`requestId`] as string,
				delivery: 50,
			},
		])
		await expect(result).resolves.toMatchObject({ status: `interrupted` })
		expect(writer.client.state.status).toBe(`failed`)
		stop()
		f.dispose()
	},
)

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

test(`reentrant revocation during JSON serialization cannot send the revoked reader a snapshot`, async () => {
	const f = fixture()
	const denied = f.addClient(`denied`, false)
	const healthy = f.addClient(`healthy`, false)
	await tick()
	const frames: unknown[] = []
	denied.sockets.left.on(`rigid:response:token`, (frame) => {
		frames.push(frame)
	})
	try {
		const rejected = {
			toJSON() {
				throw new Error(`unserializable state`)
			},
		}
		f.authority.setState(f.token, rejected as unknown as number)
		expect(denied.client.state).toMatchObject({
			status: `unavailable`,
			problem: { reason: `The resource cannot be serialized as JSON.` },
		})
		frames.length = 0
		const value = {
			toJSON() {
				f.denied.add(`denied`)
				f.server.revalidate()
				return 2
			},
		}
		f.authority.setState(f.token, value as unknown as number)
		await tick()
		expect(frames).toEqual([expect.objectContaining({ kind: `revoked` })])
		expect(denied.client.state.status).toBe(`revoked`)
		expect(healthy.silo.getState(healthy.value)).toBe(2)
	} finally {
		f.dispose()
	}
})

test.each([`version`, `lease`] as const)(
	`write preflight fences a synchronous %s change triggered by JSON serialization`,
	async (trigger) => {
		let duringSerialization = (): void => {}
		const schema = z.unknown().transform((value) => {
			if (value !== 99) return value as number
			return {
				toJSON() {
					duringSerialization()
					return 99
				},
			} as unknown as number
		})
		const f = fixture(schema)
		const a = f.addClient(`writer`)
		await tick()
		duringSerialization = () => {
			duringSerialization = () => {}
			if (trigger === `version`) f.authority.setState(f.token, 1)
			else a.client.release()
		}
		try {
			await expect(a.client.write(99)).resolves.toMatchObject({
				status: `rejected`,
				problem: { code: trigger === `version` ? `conflict` : `lease-lost` },
			})
			expect(f.authority.getState(f.token)).toBe(trigger === `version` ? 1 : 0)
		} finally {
			f.dispose()
		}
	},
)

test(`revocation during fragmented delivery prevents the remaining fragments from being sent`, async () => {
	const f = fixture(z.number(), { chunkBytes: 70 })
	const a = f.addClient(`reader`, false)
	await tick()
	expect(a.client.state.snapshot?.value).toBe(0)
	const original = a.sockets.right.emit.bind(a.sockets.right)
	const parts = vi.fn()
	a.sockets.right.emit = (event, ...args) => {
		const first = args[0] as { index?: unknown }
		if (typeof first.index === `number`) {
			parts(first.index)
			if (first.index === 0) {
				f.denied.add(`reader`)
				f.server.revalidate()
			}
		}
		original(event, ...args)
	}
	f.authority.setState(f.token, 1)
	await tick()
	expect(parts.mock.calls).toEqual([[0]])
	expect(a.client.state).toMatchObject({ status: `revoked`, snapshot: null })
	expect(a.silo.getState(a.value)).toBe(0)
	f.dispose()
})

test(`Rigid batch delivery recovers from backpressure and releases a peer when even the control reply fails`, async () => {
	const f = fixture(z.number(), { chunkBytes: 64 })
	const reader = f.addClient(`batch-reader`, false)
	const other = f.addClient(`other-reader`, false)
	await tick()
	const socket = reader.sockets.right
	const emit = socket.emit.bind(socket)
	const sendBatch = vi.fn<NonNullable<Socket[`emitBatch`]>>((event, parts) => {
		for (const part of parts) emit(event, part)
		return true
	})
	const close = vi.fn(() => {
		throw new Error(`peer close failed`)
	})
	Object.assign(socket, { emitBatch: sendBatch, dispose: close })

	f.authority.setState(f.token, 1)
	await tick()
	expect(sendBatch).toHaveBeenCalledOnce()
	expect(reader.client.state.snapshot?.value).toBe(1)

	const fragment = {
		transfer: REALTIME_HYDRATION_CHUNKS,
		id: `stale`,
		index: 1,
		count: 2,
		bytes: 2,
		data: `YQ==`,
		correlation: {
			kind: `rigid`,
			subscription: reader.requests[0][`subscription`] as string,
			delivery: 1,
		},
	}
	emit(`rigid:response:token`, fragment)
	emit(`rigid:response:token`, {
		...fragment,
		id: `other-subscription`,
		correlation: { kind: `rigid`, subscription: `unknown`, delivery: 50 },
	})
	await tick()
	expect(reader.client.state.snapshot?.value).toBe(1)

	sendBatch.mockReturnValue(false)
	f.authority.setState(f.token, 2)
	await tick()
	expect(reader.client.state).toMatchObject({
		status: `unavailable`,
		snapshot: null,
	})
	expect(close).not.toHaveBeenCalled()

	const failure = vi.fn()
	socket.emit = (event, ...args) => {
		const frame = args[0] as { kind?: string }
		if (frame.kind === `unavailable`) {
			failure()
			throw new Error(`even the control reply did not fit`)
		}
		emit(event, ...args)
	}
	f.authority.setState(f.token, 3)
	expect(failure).toHaveBeenCalledOnce()
	expect(close).toHaveBeenCalledOnce()
	f.authority.setState(f.token, 4)
	await tick()
	expect(sendBatch).toHaveBeenCalledTimes(3)
	expect(other.client.state.snapshot?.value).toBe(4)
	f.dispose()
})

test(`Rigid reports a snapshot that fits the byte budget but exceeds the fragment count`, async () => {
	const f = fixture(z.number(), { chunkBytes: 1, maxMessageBytes: 8_192 })
	const a = f.addClient(`reader`, false)
	await tick()
	expect(a.client.state.snapshot?.value).toBe(0)
	f.authority.setState(f.token, `x`.repeat(4_097) as unknown as number)
	await tick()
	expect(a.client.state).toMatchObject({
		status: `unavailable`,
		snapshot: null,
		problem: { reason: `The resource exceeds the Rigid transfer budget.` },
	})
	f.authority.setState(f.token, 2)
	await tick()
	expect(a.client.state.snapshot?.value).toBe(2)
	f.dispose()
})

test(`Rigid rejects invalid model versions on both endpoints`, () => {
	expect(() => fixture(z.number(), { modelVersion: -1 })).toThrow(
		`Invalid Rigid model version.`,
	)
	const f = fixture()
	expect(() => f.addClient(`reader`, false, { modelVersion: 0.5 })).toThrow(
		`Invalid Rigid model version.`,
	)
	f.dispose()
})
