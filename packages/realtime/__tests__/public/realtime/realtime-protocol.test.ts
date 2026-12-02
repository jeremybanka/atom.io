import {
	createRealtimeSessionRegistry,
	negotiateRealtimeProtocol,
} from "@atom.io/realtime"
import { createRealtimeProtocolSession } from "@atom.io/realtime/server"
import { VirtualClock } from "@atom.io/realtime/testing/headless"

const offer = {
	versions: [1, 2],
	capabilities: [`commands`, `rigid`],
	models: { text: [1, 2] },
}

describe(`protocol negotiation`, () => {
	test(`selects highest common protocol/model versions symmetrically`, () => {
		const older = {
			versions: [1],
			capabilities: [`commands`],
			models: { text: [1] },
		}
		expect(negotiateRealtimeProtocol(offer, older)).toEqual(
			negotiateRealtimeProtocol(older, offer),
		)
		expect(negotiateRealtimeProtocol(offer, older)).toMatchObject({
			status: `accepted`,
			version: 1,
			models: { text: 1 },
		})
	})
	test(`rejects incompatible versions, required capabilities, models, and malformed offers`, () => {
		expect(
			negotiateRealtimeProtocol(offer, { ...offer, versions: [3] }),
		).toMatchObject({ code: `incompatible-version` })
		expect(
			negotiateRealtimeProtocol(offer, {
				...offer,
				requiredCapabilities: [`missing`],
			}),
		).toMatchObject({ code: `missing-capability` })
		expect(
			negotiateRealtimeProtocol(offer, { ...offer, models: { text: [3] } }),
		).toMatchObject({ code: `incompatible-model` })
		expect(
			negotiateRealtimeProtocol(offer, { ...offer, versions: [Number.NaN] }),
		).toMatchObject({ code: `invalid-offer` })
		expect(
			negotiateRealtimeProtocol(
				{ ...offer, models: {} },
				{ ...offer, models: { constructor: [1] } },
			),
		).toMatchObject({ code: `incompatible-model` })
	})
	test(`never starts services for incompatible peers and seals one negotiation`, async () => {
		const start = vi.fn(() => () => {})
		const session = createRealtimeProtocolSession(offer, start)
		expect(await session.negotiate({ ...offer, versions: [3] })).toMatchObject({
			status: `rejected`,
		})
		await session.negotiate(offer)
		expect(start).not.toHaveBeenCalled()
		await session.dispose()
	})
	test(`disposal waits for asynchronous setup and cleans up exactly once`, async () => {
		let finish!: (value: () => void) => void
		const cleanup = vi.fn()
		const start = vi.fn(
			() =>
				new Promise<() => void>((resolve) => {
					finish = resolve
				}),
		)
		const session = createRealtimeProtocolSession(offer, start)
		const first = session.negotiate(offer)
		const second = session.negotiate(offer)
		const disposal = session.dispose()
		finish(cleanup)
		await Promise.all([first, second, disposal, session.dispose()])
		expect(start).toHaveBeenCalledTimes(1)
		expect(cleanup).toHaveBeenCalledTimes(1)
		await expect(session.negotiate(offer)).resolves.toMatchObject({
			status: `rejected`,
			code: `disposed`,
		})
	})
})

test(`application setup cannot start another negotiation synchronously`, async () => {
	let inner: Promise<unknown> | undefined
	const start = vi.fn(() => {
		if (start.mock.calls.length === 1) inner = session.negotiate(offer)
		return () => {}
	})
	const session = createRealtimeProtocolSession(offer, start)
	const outer = session.negotiate(offer)
	expect(inner).toBe(outer)
	expect((await outer).status).toBe(`accepted`)
	expect(start).toHaveBeenCalledOnce()
	await session.dispose()
})

test(`multiple sessions, replacement, reconnect, expiry and explicit retirement`, () => {
	const clock = new VirtualClock()
	const events: string[] = []
	const registry = createRealtimeSessionRegistry({
		clock,
		reconnectMs: 10,
		maxSessions: 2,
		onChange: (e) => {
			events.push(e.kind)
		},
	})
	const open = (session: string, connection: string) =>
		registry.open({ actor: `alice`, session, connection })
	const first = open(`tab`, `one`)
	const other = open(`other`, `two`)
	expect(() => open(`over`, `three`)).toThrow(/capacity/)
	const replacement = open(`tab`, `four`)
	first.disconnect()
	expect(first.signal.aborted).toBe(true)
	expect(replacement.signal.aborted).toBe(false)
	replacement.disconnect()
	const back = open(`tab`, `five`)
	clock.advance(10)
	expect(back.signal.aborted).toBe(false)
	back.disconnect()
	clock.advance(10)
	expect(registry.online(`alice`)).toBe(true)
	expect(registry.retire(`alice`, `tab`)).toBe(false)
	expect(registry.retire(`alice`, `other`)).toBe(true)
	expect(other.signal.aborted).toBe(true)
	expect(events).toEqual([
		`created`,
		`created`,
		`replaced`,
		`disconnected`,
		`reconnected`,
		`disconnected`,
		`expired`,
		`retired`,
	])
	expect(registry.online(`alice`)).toBe(false)
	registry.dispose()
	expect(() => open(`again`, `six`)).toThrow(/disposed/)
})

test(`connection-scoped sessions expire immediately and per-actor limits isolate capacity`, () => {
	const clock = new VirtualClock()
	const registry = createRealtimeSessionRegistry({
		clock,
		maxSessions: 2,
		maxSessionsPerActor: 1,
		reconnectMs: 30_000,
	})
	const alice = (session: string) => ({
		actor: `alice`,
		session,
		connection: session,
	})
	const local = registry.open(alice(`local`), { retainOnDisconnect: false })
	expect(() => registry.open(alice(`excess`))).toThrow(/capacity/)
	const other = registry.open({
		actor: `bob`,
		session: `tab`,
		connection: `socket`,
	})
	local.disconnect()
	const retained = registry.open(alice(`durable`))
	retained.disconnect()
	expect(() => registry.open(alice(`excess`))).toThrow(/capacity/)
	clock.advance(30_000)
	expect(registry.open(alice(`next`)).signal.aborted).toBe(false)
	expect(other.signal.aborted).toBe(false)
	registry.dispose()
})

test(`session observations keep transition order when an abort handler reconnects`, () => {
	const events: string[] = []
	const registry = createRealtimeSessionRegistry({
		onChange: ({ kind, connection }) => {
			events.push(`${connection}:${kind}`)
		},
	})
	const identity = { actor: `alice`, session: `tab` }
	const original = registry.open({ ...identity, connection: `original` })
	original.signal.addEventListener(`abort`, () => {
		registry.open({ ...identity, connection: `next` })
	})
	original.disconnect()
	expect(events).toEqual([
		`original:created`,
		`original:disconnected`,
		`next:reconnected`,
	])
	expect(registry.online(identity.actor)).toBe(true)
	registry.dispose()
})

test(`failed installation reports a protocol rejection and releases every installed service`, async () => {
	const released = vi.fn()
	const report = vi.fn()
	const session = createRealtimeProtocolSession(
		offer,
		(_selected, addCleanup) => {
			addCleanup(() => {
				throw new Error(`cleanup details`)
			})
			addCleanup(released)
			throw new Error(`install details`)
		},
		report,
	)
	const negotiation = session.negotiate(offer)
	const disposing = session.dispose()
	await expect(negotiation).resolves.toMatchObject({
		status: `rejected`,
		code: `setup-failed`,
	})
	await expect(disposing).resolves.toBeUndefined()
	expect(released).toHaveBeenCalledOnce()
	expect(report).toHaveBeenCalledTimes(2)
	expect(() =>
		createRealtimeProtocolSession({ ...offer, versions: [] }, () => released),
	).toThrow(`local protocol offer`)
})

test(`a delayed expiry cannot evict a replacement or consume its actor capacity`, () => {
	const clock = new VirtualClock()
	const registry = createRealtimeSessionRegistry({
		clock: {
			now: clock.now.bind(clock),
			schedule: clock.schedule.bind(clock),
			cancel: () => false,
		},
		maxSessionsPerActor: 2,
		reconnectMs: 10,
	})
	const actor = `alice`
	const first = registry.open({ actor, session: `first`, connection: `old` })
	const second = registry.open({ actor, session: `second`, connection: `other` })
	second.disconnect()
	expect(registry.online(actor)).toBe(true)
	first.disconnect()
	expect(registry.online(actor)).toBe(false)
	const replacement = registry.open({
		actor,
		session: `first`,
		connection: `new`,
	})
	clock.advance(10)
	expect(replacement.signal.aborted).toBe(false)
	registry.open({ actor, session: `third`, connection: `third` })
	expect(() =>
		registry.open({ actor, session: `fourth`, connection: `fourth` }),
	).toThrow(/capacity/)
	registry.dispose()
})
