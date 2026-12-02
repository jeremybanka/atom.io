import type { RigidMutableStatus } from "@atom.io/realtime"
import {
	pullMutableAtom,
	pullMutableAtomFamilyMember,
	pullSelector,
} from "@atom.io/realtime/client"
import {
	realtimeAtomFamilyProvider,
	realtimeMutableFamilyProvider,
	realtimeMutableProvider,
} from "@atom.io/realtime/server"
import {
	createDeterministicTransport,
	VirtualClock,
} from "@atom.io/realtime/testing/headless"
import { Silo } from "atom.io"
import {
	findInStore,
	getFromStore,
	getJsonTokenFromStore,
} from "atom.io/internal"
import { UList } from "atom.io/transceivers/u-list"
import { z } from "zod"

const snapshotSchema = z.array(z.number())
const updateSchema = z.union([
	z.object({ type: z.enum([`add`, `delete`]), value: z.number() }),
	z.object({ type: z.literal(`clear`), values: z.array(z.number()) }),
])
const signalSchema = z.string().refine((value) => {
	try {
		return updateSchema.safeParse(UList.unpackUpdate(value)).success
	} catch {
		return false
	}
})
const tick = async () => {
	for (let i = 0; i < 40; i++) await Promise.resolve()
}
function fixture() {
	const server = new Silo({
		name: `server`,
		lifespan: `ephemeral`,
		isProduction: false,
	})
	const client = new Silo({
		name: `client`,
		lifespan: `ephemeral`,
		isProduction: false,
	})
	const numbers = (silo: Silo) =>
		silo.mutableAtom<UList<number>>({ key: `numbers`, class: UList })
	const sourceAtom = numbers(server)
	const targetAtom = numbers(client)
	const clock = new VirtualClock()
	const network = createDeterministicTransport({ clock })
	const pair = network.createDuplex(
		{ id: `client`, role: `client` },
		{ id: `server`, role: `server` },
	)
	const stopServer = realtimeMutableProvider({
		socket: pair.right,
		consumer: `user::a`,
		store: server.store,
	})(sourceAtom)
	const statuses: RigidMutableStatus[] = []
	const stopClient = pullMutableAtom(client.store, pair.left, targetAtom, {
		snapshotSchema,
		signalSchema,
		clock,
		onStatus: (status) => {
			statuses.push(status)
		},
	})
	return {
		server,
		client,
		sourceAtom,
		targetAtom,
		clock,
		network,
		pair,
		statuses,
		value: () =>
			getFromStore(
				client.store,
				getJsonTokenFromStore(client.store, targetAtom),
			),
		dispose() {
			stopClient()
			clock.advance(50)
			stopServer()
		},
	}
}

describe(`versioned mutable streams`, () => {
	test(`hydrates then applies validated deltas in order`, async () => {
		const f = fixture()
		await tick()
		f.server.setState(f.sourceAtom, (previous) => previous.add(1))
		f.server.setState(f.sourceAtom, (previous) => previous.add(2))
		await tick()
		expect(f.value()).toEqual([1, 2])
		expect(f.statuses.at(-1)).toMatchObject({ status: `live`, revision: 2 })
		f.dispose()
	})

	test(`a missing delta triggers a new complete snapshot, not partial application`, async () => {
		const f = fixture()
		await tick()
		const stopDrop = f.network.use({
			effect: { type: `drop` },
			filter: { event: `next:numbers` },
		})
		f.server.setState(f.sourceAtom, (previous) => previous.add(1))
		stopDrop()
		f.server.setState(f.sourceAtom, (previous) => previous.add(2))
		await tick()
		expect(f.value()).toEqual([1, 2])
		expect(
			f.statuses.filter((status) => status.status === `hydrating`),
		).toHaveLength(2)
		f.dispose()
	})

	test(`duplicate and delayed old-subscription deltas cannot corrupt recovery`, async () => {
		const f = fixture()
		await tick()
		const delay = f.network.use({
			effect: { type: `delay`, by: 5 },
			filter: { event: `next:numbers` },
		})
		f.server.setState(f.sourceAtom, (previous) => previous.add(1))
		delay()
		f.network.use({
			effect: { type: `duplicate`, copies: 2 },
			filter: { event: `next:numbers` },
		})
		f.server.setState(f.sourceAtom, (previous) => previous.add(2))
		await tick()
		f.clock.advance(5)
		await tick()
		expect(f.value()).toEqual([1, 2])
		f.dispose()
	})

	test(`invalid signal fails closed without applying the update`, async () => {
		const f = fixture()
		await tick()
		let envelope: unknown
		f.pair.left.on(`next:numbers`, (value) => {
			envelope = value
		})
		f.server.setState(f.sourceAtom, (previous) => previous.add(1))
		await tick()
		f.pair.left.receive(`next:numbers`, [
			{ ...(envelope as object), revision: 2, value: `not-a-set-operation` },
		])
		await tick()
		expect(f.value()).toEqual([1])
		expect(f.statuses.at(-1)?.status).toBe(`failed`)
		f.dispose()
	})

	test(`family revocation invalidates in-flight streams and later grants rehydrate`, async () => {
		const f = fixture()
		const family = (silo: Silo) =>
			silo.mutableAtomFamily<UList<number>, string>({
				key: `family`,
				class: UList,
			})
		const sourceAtoms = family(f.server)
		const targetAtoms = family(f.client)
		const allowedAtom = f.server.atom<string[]>({
			key: `allowed`,
			default: [`a`],
		})
		const stopServer = realtimeMutableFamilyProvider({
			socket: f.pair.right,
			consumer: `user::a`,
			store: f.server.store,
		})(sourceAtoms, allowedAtom)
		const statuses: RigidMutableStatus[] = []
		let finishSignal: (() => void) | undefined
		const stopClient = pullMutableAtomFamilyMember(
			f.client.store,
			f.pair.left,
			targetAtoms,
			`a`,
			{
				snapshotSchema,
				signalSchema: signalSchema.refine(
					() =>
						new Promise<true>((resolve) => {
							finishSignal = () => {
								resolve(true)
							}
						}),
				),
				maxPendingMessages: 1,
				clock: f.clock,
				onStatus: (status) => {
					statuses.push(status)
				},
			},
		)
		await tick()
		const sourceAtom = findInStore(f.server.store, sourceAtoms, `a`)
		const targetAtom = findInStore(f.client.store, targetAtoms, `a`)
		f.server.setState(sourceAtom, (previous) => previous.add(1))
		await tick()
		expect(finishSignal).toBeDefined()
		f.server.setState(allowedAtom, [])
		await tick()
		expect(
			getFromStore(
				f.client.store,
				getJsonTokenFromStore(f.client.store, targetAtom),
			),
		).toEqual([])
		expect(statuses.at(-1)?.status).toBe(`revoked`)
		f.server.setState(allowedAtom, [`a`])
		await tick()
		expect(
			getFromStore(
				f.client.store,
				getJsonTokenFromStore(f.client.store, targetAtom),
			),
		).toEqual([1])
		expect(statuses.at(-1)?.status).toBe(`live`)
		const statusAfterGrant = statuses.at(-1)
		finishSignal!()
		await tick()
		expect(statuses.at(-1)).toBe(statusAfterGrant)
		stopClient()
		f.clock.advance(50)
		stopServer()
		f.dispose()
	})
})

describe(`mutable stream ownership`, () => {
	test(`shares one stream while notifying every compatible observer`, async () => {
		const f = fixture()
		const observed: RigidMutableStatus[] = []
		const stop = pullMutableAtom(f.client.store, f.pair.left, f.targetAtom, {
			snapshotSchema,
			signalSchema,
			clock: f.clock,
			onStatus: (status) => {
				observed.push(status)
			},
		})
		await tick()
		f.server.setState(f.sourceAtom, (previous) => previous.add(4))
		await tick()
		expect(observed.at(-1)).toEqual(f.statuses.at(-1))
		expect(() => {
			pullMutableAtom(f.client.store, f.pair.left, f.targetAtom)
		}).toThrow(`Cannot mix raw and versioned`)
		expect(() => {
			pullMutableAtom(f.client.store, f.pair.left, f.targetAtom, {
				snapshotSchema: z.array(z.number()),
				signalSchema,
				clock: f.clock,
			})
		}).toThrow(`same Store, schemas`)
		stop()
		f.dispose()
	})

	test(`a repeated subscription resends current snapshot with the same epoch`, async () => {
		const f = fixture()
		await tick()
		let request: unknown
		f.pair.left.onAnyOutgoing((event, value) => {
			if (event === `sub:numbers`) request = value
		})
		// A gap causes a fresh nonce, which we retain to simulate a duplicate request.
		const drop = f.network.use({
			effect: { type: `drop` },
			filter: { event: `next:numbers` },
		})
		f.server.setState(f.sourceAtom, (previous) => previous.add(1))
		drop()
		f.server.setState(f.sourceAtom, (previous) => previous.add(2))
		await tick()
		const epoch = f.statuses.at(-1)?.epoch
		const dropAgain = f.network.use({
			effect: { type: `drop` },
			filter: { event: `next:numbers` },
		})
		f.server.setState(f.sourceAtom, (previous) => previous.add(3))
		dropAgain()
		f.pair.left.emit(
			`sub:numbers`,
			request as { protocol: string; subscription: string },
		)
		await tick()
		expect(f.value()).toEqual([1, 2, 3])
		expect(f.statuses.at(-1)?.epoch).toBe(epoch)
		f.dispose()
	})
})

test(`mutable validation uses an owned frame when another listener mutates delivery input`, async () => {
	const f = fixture()
	await tick()
	f.pair.left.on(`next:numbers`, (input) => {
		if (typeof input === `object` && input !== null && !Array.isArray(input))
			Reflect.set(input, `value`, UList.packUpdate({ type: `add`, value: 999 }))
	})
	f.server.setState(f.sourceAtom, (previous) => previous.add(1))
	await tick()
	expect(f.value()).toEqual([1])
	f.dispose()
})

describe(`mutable stream validation and recovery boundaries`, () => {
	test(`rejects invalid limits and mixing a raw subscription with a versioned one`, () => {
		const f = fixture()
		const rawAtom = f.client.mutableAtom<UList<number>>({
			key: `raw`,
			class: UList,
		})
		const raw = pullMutableAtom(f.client.store, f.pair.left, rawAtom)
		expect(() =>
			pullMutableAtom(f.client.store, f.pair.left, rawAtom, {
				snapshotSchema,
				signalSchema,
				maxPendingMessages: 0,
			}),
		).toThrow(`positive`)
		expect(() =>
			pullMutableAtom(f.client.store, f.pair.left, rawAtom, {
				snapshotSchema,
				signalSchema,
			}),
		).toThrow(`Cannot mix raw`)
		raw()
		f.dispose()
	})

	test.each([`oversized`, `invalid-metadata`])(
		`stops accepting updates after a %s frame or queue`,
		async (scenario) => {
			const f = fixture()
			await tick()
			let envelope!: Record<string, string | number>
			f.pair.left.on(`next:numbers`, (input) => {
				envelope = input as typeof envelope
			})
			f.server.setState(f.sourceAtom, (state) => state.add(1))
			await tick()
			if (scenario === `oversized`) {
				f.pair.left.receive(`next:numbers`, [
					{ ...envelope, value: ` `.repeat(1_048_576) },
				])
			} else {
				f.pair.left.receive(`next:numbers`, [{ ...envelope, revision: -1 }])
			}
			await tick()
			expect(f.statuses.at(-1)?.status).toBe(`failed`)
			expect(f.value()).toEqual([1])
			f.dispose()
		},
	)

	test(`duplicate snapshots do not replace live state and foreign epochs trigger recovery`, async () => {
		const f = fixture()
		await tick()
		let envelope!: Record<string, string | number>
		f.pair.left.on(`next:numbers`, (input) => {
			envelope = input as typeof envelope
		})
		f.server.setState(f.sourceAtom, (state) => state.add(2))
		await tick()
		const old = f.statuses.at(-1)
		f.pair.left.receive(`init:numbers`, [{ ...envelope, value: [9] }])
		await tick()
		expect(f.value()).toEqual([2])
		expect(f.statuses.at(-1)).toBe(old)
		f.pair.left.receive(`init:numbers`, [
			{ ...envelope, epoch: `stale-authority`, value: [9] },
		])
		await tick()
		expect(f.value()).toEqual([2])
		expect(f.statuses.at(-1)?.epoch).not.toBe(old?.epoch)
		f.dispose()
	})
})

test(`disconnect invalidates pending mutable deliveries and reconnect installs a fresh snapshot`, async () => {
	const f = fixture()
	await tick()
	const duplicate = f.network.use({
		effect: { type: `duplicate`, copies: 2 },
		filter: { event: `next:numbers` },
	})
	f.server.setState(f.sourceAtom, (before) => before.add(1))
	await tick()
	duplicate()
	expect(f.value()).toEqual([1])
	f.pair.left.receive(`disconnect`, [])
	expect(f.statuses.at(-1)).toEqual({
		status: `disconnected`,
		revision: null,
		epoch: null,
	})
	f.server.setState(f.sourceAtom, (before) => before.add(2))
	await tick()
	expect(f.value()).toEqual([1])
	Object.defineProperty(f.pair.left, `id`, { value: `replacement` })
	f.pair.left.receive(`connect`, [])
	await tick()
	expect(f.value()).toEqual([1, 2])
	expect(f.statuses.at(-1)?.status).toBe(`live`)
	f.dispose()
})

test(`a resumed connection with the same transport identity hydrates before applying deltas`, async () => {
	const f = fixture()
	await tick()
	const epoch = f.statuses.at(-1)?.epoch
	f.pair.left.receive(`disconnect`, [])
	f.server.setState(f.sourceAtom, (v) => v.add(3))
	await tick()
	expect(f.statuses.at(-1)?.status).toBe(`disconnected`)
	expect(f.value()).toEqual([])
	const stopDelay = f.network.use({
		effect: { type: `delay`, by: 10_001 },
		filter: { event: `init:numbers` },
	})
	f.pair.left.receive(`connect`, [])
	stopDelay()
	expect(f.statuses.at(-1)?.status).toBe(`hydrating`)
	f.clock.advance(10_000)
	expect(f.statuses.at(-1)?.status).toBe(`unavailable`)
	f.clock.advance(1)
	await tick()
	expect(f.statuses.at(-1)?.status).toBe(`live`)
	expect(f.statuses.at(-1)?.epoch).not.toBe(epoch)
	expect(f.value()).toEqual([3])
	f.dispose()
})

test(`family providers validate canonical keys before installing subscriptions`, () => {
	const f = fixture()
	const mutableAtoms = f.server.mutableAtomFamily<UList<number>, string>({
		key: `mutable`,
		class: UList,
	})
	const regularAtoms = f.server.atomFamily<number, string>({
		key: `regular`,
		default: 0,
	})
	const config = {
		socket: f.pair.right,
		store: f.server.store,
		consumer: `user::a` as const,
	}
	const stopMutable = realtimeMutableFamilyProvider(config)(mutableAtoms, [`ok`])
	const stopRegular = realtimeAtomFamilyProvider(config)(regularAtoms, [`ok`])
	const received: string[] = []
	f.pair.left.onAny((event) => {
		received.push(event)
	})
	for (const family of [regularAtoms, mutableAtoms]) {
		f.pair.left.emit(`sub:${family.key}`, { arbitrary: true })
		f.pair.left.emit(`sub:${family.key}`, ` `.repeat(65_537))
	}
	expect(received).toEqual([])
	f.pair.left.emit(`sub:${regularAtoms.key}`, `ok`)
	f.pair.left.emit(`sub:${mutableAtoms.key}`, `ok`)
	expect(received).toEqual([`serve:regular("ok")`, `init:mutable("ok")`])
	stopMutable()
	stopRegular()
	f.dispose()
})

test(`rehydrates the latest snapshot after a legitimate burst of deltas`, async () => {
	const f = fixture()
	await tick()
	for (let value = 0; value < 100; value++) {
		f.server.setState(f.sourceAtom, (state) => state.add(value))
	}
	await vi.waitFor(() => {
		expect(f.value()).toEqual(Array.from({ length: 100 }, (_, i) => i))
		expect(f.statuses.at(-1)?.status).toBe(`live`)
	})
	f.dispose()
})

test(`an undeliverable delta leaves the store and other streams usable`, async () => {
	const f = fixture()
	await tick()
	const first = f.pair.right.emit
	f.pair.right.emit = (name, ...args) => {
		if (name === `next:numbers`) throw new Error(`full wire`)
		first.call(f.pair.right, name, ...args)
	}
	const other = f.network.createDuplex(
		{ id: `second-client`, role: `client` },
		{ id: `second-server`, role: `server` },
	)
	const stop = realtimeMutableProvider({
		socket: other.right,
		consumer: `user::b`,
		store: f.server.store,
	})(f.sourceAtom)
	const received: unknown[] = []
	other.left.on(`next:numbers`, (value) => {
		received.push(value)
	})
	other.left.emit(`sub:numbers`)
	f.server.setState(f.sourceAtom, (state) => state.add(1))
	f.server.setState(f.sourceAtom, (state) => state.add(2))
	await tick()
	expect(received).toHaveLength(2)
	expect(f.statuses.at(-1)?.status).toBe(`failed`)
	stop()
	f.dispose()
})

test(`pending family requests share a byte budget and leave room when unsubscribed`, () => {
	const f = fixture()
	const regularAtoms = f.server.atomFamily<number, string>({
		key: `regular`,
		default: 0,
	})
	const mutableAtoms = f.server.mutableAtomFamily<UList<number>, string>({
		key: `mutable`,
		class: UList,
	})
	const config = {
		socket: f.pair.right,
		store: f.server.store,
		consumer: `user::a` as const,
	}
	const expensive = Array.from({ length: 16 }, (_, index) =>
		String(index).padEnd(65_530, `x`),
	)
	const last = `last`.padEnd(65_530, `x`)
	const closeRegular = realtimeAtomFamilyProvider(config)(regularAtoms, [])
	const closeMutable = realtimeMutableFamilyProvider(config)(mutableAtoms, [
		last,
	])
	const rejected = vi.fn()
	const hydrated = vi.fn()
	f.pair.left.on(`unavailable:mutable`, rejected)
	f.pair.left.on(`init:mutable(${JSON.stringify(last)})`, hydrated)
	for (const key of expensive) f.pair.left.emit(`sub:regular`, key)
	f.pair.left.emit(`sub:mutable`, last)
	expect(rejected).toHaveBeenCalledWith(last)
	expect(hydrated).not.toHaveBeenCalled()
	f.pair.left.emit(`unsub:regular(${JSON.stringify(expensive[0])})`)
	f.pair.left.emit(`sub:mutable`, last)
	expect(hydrated).toHaveBeenCalledOnce()
	closeRegular()
	closeMutable()
	f.dispose()
})

test(`a selector retains the same versioned stream as its mutable root`, async () => {
	const f = fixture()
	await tick()
	const countSelector = f.client.selector<number>({
		key: `count`,
		get: ({ get }) => get(f.targetAtom).size,
	})
	expect(f.client.getState(countSelector)).toBe(0)
	const stop = pullSelector(f.client.store, f.pair.left, countSelector)
	f.server.setState(f.sourceAtom, (state) => state.add(4))
	await tick()
	expect(f.client.getState(countSelector)).toBe(1)
	stop()
	f.dispose()
})

test(`a versioned pull times out when its provider cannot speak the protocol`, () => {
	const f = fixture()
	const pair = f.network.createDuplex(
		{ id: `unsupported-client`, role: `client` },
		{ id: `unsupported-host`, role: `server` },
	)
	const status = vi.fn()
	expect(() =>
		pullMutableAtom(f.client.store, pair.left, f.targetAtom, {
			snapshotSchema,
			signalSchema,
			clock: f.clock,
			hydrationTimeoutMs: 2_147_483_648,
		}),
	).toThrow(`out of range`)
	const stop = pullMutableAtom(f.client.store, pair.left, f.targetAtom, {
		snapshotSchema,
		signalSchema,
		clock: f.clock,
		hydrationTimeoutMs: 10,
		onStatus: status,
	})
	f.clock.advance(10)
	expect(status).toHaveBeenLastCalledWith(
		expect.objectContaining({ status: `unavailable` }),
	)
	stop()
	f.dispose()
})

test(`a failed mutable initialization cannot leave a subscriber for later mutations`, async () => {
	const f = fixture()
	const other = f.network.createDuplex(
		{ id: `bad-client`, role: `client` },
		{ id: `bad-server`, role: `server` },
	)
	const reported = vi
		.spyOn(f.server.store.logger, `error`)
		.mockImplementation(() => {})
	const send = other.right.emit
	const attempted = vi
		.spyOn(other.right, `emit`)
		.mockImplementation((event, ...values) => {
			if (event === `init:numbers`)
				throw new Error(`initial snapshot could not be sent`)
			send.call(other.right, event, ...values)
		})
	const stop = realtimeMutableProvider({
		socket: other.right,
		consumer: `user::b`,
		store: f.server.store,
	})(f.sourceAtom)
	other.left.emit(`sub:numbers`)
	f.server.setState(f.sourceAtom, (state) => state.add(1))
	await tick()
	expect(attempted.mock.calls.map(([name]) => name)).toEqual([
		`init:numbers`,
		`stream-error:numbers`,
	])
	expect(reported).toHaveBeenCalledOnce()
	expect(f.value()).toEqual([1])
	stop()
	f.dispose()
})
