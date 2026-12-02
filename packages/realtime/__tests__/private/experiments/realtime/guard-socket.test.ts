import type { EventsMap, Socket, StandardSchemaV1 } from "@atom.io/realtime"
import {
	createRealtimeServiceSocket,
	createRealtimeSessionRegistry,
	guardSocket,
} from "@atom.io/realtime"
import type { Json } from "atom.io/foundations/json"

class TestSocket implements Socket {
	public id = `test`
	public listeners = new Map<string, Set<(...args: Json.Array) => void>>()
	public anyListeners = new Set<(event: string, ...args: Json.Array) => void>()
	public on(event: string, listener: (...args: Json.Array) => void): void {
		const listeners = this.listeners.get(event) ?? new Set()
		listeners.add(listener)
		this.listeners.set(event, listeners)
	}
	public onAny(listener: (event: string, ...args: Json.Array) => void): void {
		this.anyListeners.add(listener)
	}
	public onAnyOutgoing(): void {}
	public off(event: string, listener?: (...args: Json.Array) => void): void {
		if (listener) this.listeners.get(event)?.delete(listener)
		else this.listeners.delete(event)
	}
	public offAny(listener?: (event: string, ...args: Json.Array) => void): void {
		if (listener) this.anyListeners.delete(listener)
		else this.anyListeners.clear()
	}
	public emit(event: string, ...args: Json.Array): void {
		for (const listener of this.anyListeners) listener(event, ...args)
		for (const listener of this.listeners.get(event) ?? []) listener(...args)
	}
}

type TestEvents = EventsMap & {
	message: (value: string) => void
}

const schema = (
	validate: (
		args: Json.Array,
	) =>
		| Promise<StandardSchemaV1.Result<[string]>>
		| StandardSchemaV1.Result<[string]>,
): StandardSchemaV1<Json.Array, [string]> => ({
	"~standard": {
		version: 1,
		vendor: `test`,
		validate,
	},
})

describe(`guardSocket`, () => {
	test(`passes through trusted sockets`, () => {
		const socket = new TestSocket()
		expect(guardSocket<TestEvents>(socket, `TRUST`)).toBe(socket)
	})

	test(`removes exact and all wrapped listeners symmetrically`, async () => {
		const socket = new TestSocket()
		const guarded = guardSocket<TestEvents>(socket, {
			message: schema((args) => ({ value: args as [string] })),
		})
		const listener0 = vi.fn()
		const listener1 = vi.fn()
		const anyListener = vi.fn()

		guarded.on(`message`, listener0)
		guarded.on(`message`, listener0)
		guarded.on(`message`, listener1)
		guarded.onAny(anyListener)
		guarded.onAny(anyListener)
		expect(socket.listeners.get(`message`)).toHaveLength(2)
		expect(socket.anyListeners).toHaveLength(1)
		socket.emit(`message`, `accepted`)
		await vi.waitFor(() => {
			expect(anyListener).toHaveBeenCalledWith(`message`, `accepted`)
		})

		guarded.off(`message`, listener0)
		guarded.offAny(anyListener)
		expect(socket.listeners.get(`message`)).toHaveLength(1)
		expect(socket.anyListeners).toHaveLength(0)

		guarded.off(`message`)
		expect(socket.listeners.get(`message`)).toHaveLength(0)
		guarded.off(`message`, listener0)
		guarded.offAny(anyListener)
		guarded.onAny(anyListener)
		guarded.offAny()
		expect(socket.anyListeners).toHaveLength(0)
	})

	test(`fails closed for unknown events and rejected validators`, async () => {
		const socket = new TestSocket()
		const diagnostics: unknown[] = []
		const listener = vi.fn()
		const guarded = guardSocket<TestEvents>(
			socket,
			{
				message: schema(() => Promise.reject(new Error(`validator rejected`))),
			},
			(error) => diagnostics.push(error),
		)
		guarded.on(`message`, listener)
		guarded.onAny(listener)

		socket.emit(`unknown`, `payload`)
		socket.emit(`message`, `payload`)
		await vi.waitFor(() => {
			expect(diagnostics).toHaveLength(3)
		})
		expect(listener).not.toHaveBeenCalled()
		expect(diagnostics.map(String).join(` `)).toContain(`Unknown`)
		expect(diagnostics.map(String).join(` `)).toContain(`validator rejected`)
	})

	test(`reports invalid values even when diagnostics throw`, async () => {
		const socket = new TestSocket()
		const listener = vi.fn()
		const guarded = guardSocket<TestEvents>(
			socket,
			{
				message: schema(() => ({
					issues: [{ message: `invalid` }],
				})),
			},
			() => {
				throw new Error(`diagnostic failed`)
			},
		)
		guarded.on(`message`, listener)
		socket.emit(`message`, `payload`)
		await new Promise((resolve) => setTimeout(resolve, 0))
		expect(listener).not.toHaveBeenCalled()
	})

	test(`preserves receive order across asynchronous validation`, async () => {
		const socket = new TestSocket()
		const received: string[] = []
		const guarded = guardSocket<TestEvents>(socket, {
			message: schema(async ([value]) => {
				if (value === `first`)
					await new Promise((resolve) => setTimeout(resolve, 10))
				return { value: [value as string] }
			}),
		})
		guarded.on(`message`, (value) => received.push(value))

		socket.emit(`message`, `first`)
		socket.emit(`message`, `second`)
		await vi.waitFor(() => {
			expect(received).toEqual([`first`, `second`])
		})
	})
})

test(`guarded socket follows live identity and cancels queued callbacks after removal`, async () => {
	const socket = new TestSocket()
	const pending: Array<(result: StandardSchemaV1.Result<[string]>) => void> = []
	const guarded = guardSocket<TestEvents>(socket, {
		message: schema(() => new Promise((resolve) => pending.push(resolve))),
	})
	const exact = vi.fn()
	const any = vi.fn()
	guarded.on(`message`, exact)
	guarded.onAny(any)
	socket.emit(`message`, `queued`)
	await Promise.resolve()
	guarded.off(`message`, exact)
	guarded.offAny(any)
	pending.shift()!({ value: [`queued`] })
	await vi.waitFor(() => {
		expect(pending).toHaveLength(1)
	})
	pending.shift()!({ value: [`queued`] })
	await Promise.resolve()
	await Promise.resolve()
	expect(exact).not.toHaveBeenCalled()
	expect(any).not.toHaveBeenCalled()
	socket.id = `reconnected`
	expect(guarded.id).toBe(`reconnected`)
})

test(`enforces validation bounds before queuing work and emits safe reasons`, async () => {
	const socket = new TestSocket()
	const validate = vi.fn((args: Json.Array) => ({ value: args as [string] }))
	const rejected = vi.fn()
	const guarded = guardSocket<TestEvents>(
		socket,
		{ message: schema(validate) },
		undefined,
		{
			maxPending: 1,
			maxPayloadBytes: 32,
			onReject: rejected,
		},
	)
	const listener = vi.fn()
	guarded.onAny(listener)
	socket.emit(`unknown`, `value`)
	socket.emit(`message`, `x`.repeat(64))
	socket.emit(`message`, `accepted`)
	socket.emit(`message`, `over-capacity`)
	await vi.waitFor(() => {
		expect(listener).toHaveBeenCalledOnce()
	})
	expect(rejected.mock.calls.map(([event]) => event.code)).toEqual([
		`unknown-event`,
		`invalid-payload`,
		`capacity`,
	])
	expect(validate).toHaveBeenCalledOnce()
})

test(`schema guards preserve legacy payloads and queue size unless bounds are supplied`, async () => {
	const wire = new TestSocket()
	const received = vi.fn()
	const large = `x`.repeat(65_537)
	const date = new Date(0)
	const guarded = guardSocket<TestEvents>(wire, {
		message: schema((args) => ({ value: args as [string] })),
	})
	guarded.on(`message`, received)
	wire.emit(`message`, date as unknown as Json.Serializable)
	wire.emit(`message`, large)
	for (let index = 0; index < 256; index++) wire.emit(`message`, String(index))
	await vi.waitFor(() => {
		expect(received).toHaveBeenCalledTimes(258)
	})
	expect(received.mock.calls[0]?.[0]).toBe(date)
	expect(received).toHaveBeenNthCalledWith(2, large)
})

test(`service listeners observe quotas, revocation and removal during delivery`, async () => {
	const wire = new TestSocket()
	const sessions = createRealtimeSessionRegistry()
	const session = sessions.open({
		actor: `alice`,
		session: `tab`,
		connection: `wire`,
	})
	const rejected = vi.fn()
	let now = 0
	const policy = {
		maxPayloadBytes: 32,
		maxEventsPerSecond: 2,
		clock: { now: () => now },
		onReject: rejected,
		authorize: (_session: unknown, _direction: unknown, event: string) => {
			if (event === `denied`) throw new Error(`private`)
			return true
		},
	}
	const socket = createRealtimeServiceSocket(wire, session, policy)
	const any = vi.fn()
	const other = vi.fn()
	socket.onAny(any)
	socket.on(`x`, () => {
		socket.off(`x`, other)
	})
	socket.on(`x`, other)
	wire.emit(`x`)
	expect(other).not.toHaveBeenCalled()
	wire.emit(`denied`)
	wire.emit(`x`)
	expect(any).toHaveBeenCalledTimes(1)
	now = 1000
	wire.emit(`x`, `x`.repeat(64))
	socket.offAny(any)
	expect(rejected).toHaveBeenNthCalledWith(1, session, `unauthorized`, {
		direction: `receive`,
		event: `denied`,
		cause: new Error(`private`),
	})
	expect(rejected.mock.calls.map(([, code]) => code)).toEqual([
		`unauthorized`,
		`rate-limited`,
		`invalid-payload`,
	])
	const validated = Promise.withResolvers<StandardSchemaV1.Result<[string]>>()
	const validate = vi.fn(() => validated.promise)
	const guarded = guardSocket<TestEvents>(socket, {
		message: schema(validate),
	})
	guarded.on(`message`, other)
	now = 2000
	wire.emit(`message`, `ok`)
	wire.emit(`message`, `skip`)
	await Promise.resolve()
	sessions.dispose()
	validated.resolve({ value: [`ok`] })
	await new Promise<void>((resolve) => {
		setTimeout(resolve, 0)
	})
	expect(validate).toHaveBeenCalledExactlyOnceWith([`ok`])
	expect(socket.id).toBeUndefined()
	expect(wire.anyListeners.size).toBe(0)
	expect(other).not.toHaveBeenCalled()
})

test(`service scopes detach outbound and inbound observers even when cleanup fails`, () => {
	const wire = new TestSocket()
	expect(() => createRealtimeSessionRegistry({ maxSessions: 0 })).toThrow(
		/limits/,
	)
	const registry = createRealtimeSessionRegistry({
		onChange() {
			throw new Error(`observer failed`)
		},
	})
	expect(() =>
		registry.open({ actor: ``, session: `a`, connection: `b` }),
	).toThrow(/identity/)
	const handle = registry.open({ actor: `a`, session: `b`, connection: `c` })
	expect(() =>
		createRealtimeServiceSocket(wire, handle, { maxEventsPerSecond: -1 }),
	).toThrow(/limits/)
	expect(() => guardSocket(wire, {}, undefined, { maxPending: -1 })).toThrow(
		/limits/,
	)
	const seen = vi.fn()
	const rejected = vi.fn(() => {
		throw new Error(`report failed`)
	})
	const socket = createRealtimeServiceSocket(wire, handle, {
		onReject: rejected,
		maxPayloadBytes: 32,
	})
	socket.onAnyOutgoing(seen)
	socket.emit(`out`, `ok`)
	socket.emit(`out`, `ok`.repeat(40))
	expect(seen).toHaveBeenCalledExactlyOnceWith(`out`, `ok`)
	expect(rejected).toHaveBeenCalledExactlyOnceWith(handle, `invalid-payload`, {
		direction: `send`,
		event: `out`,
	})

	const unknown = vi.fn()
	const guarded = guardSocket(wire, {}, unknown, { onReject: rejected })
	guarded.onAny(() => {})
	wire.emit(`unknown`)
	expect(unknown).toHaveBeenCalledTimes(2)
	guarded.offAny()

	const stopped = vi.fn()
	socket.on(`disconnect`, () => {
		throw new Error(`cleanup failed`)
	})
	socket.on(`disconnect`, stopped)
	socket.onAny(seen)
	socket.offAny()
	socket.on(`drop`, seen)
	socket.off(`drop`)
	wire.emit(`drop`)
	registry.dispose()
	expect(stopped).toHaveBeenCalledOnce()
	const closed = createRealtimeServiceSocket(wire, handle, {})
	closed.on(`closed`, seen)
	closed.onAny(seen)
	closed.onAnyOutgoing(seen)
	closed.emit(`closed`)
	expect(wire.anyListeners.size).toBe(0)
	expect(seen).toHaveBeenCalledTimes(1)
})

test(`a service drops unserializable outbound values and fences reentrant retirement`, () => {
	const wire = new TestSocket()
	const emitted = vi.spyOn(wire, `emit`)
	const controller = new AbortController()
	const session = {
		actor: `alice`,
		session: `tab`,
		connection: `wire`,
		signal: controller.signal,
		disconnect() {
			controller.abort(new Error(`private teardown failure`))
		},
	}
	const onReject = vi.fn()
	const service = createRealtimeServiceSocket(wire, session, {
		authorize(_, direction, event) {
			if (direction === `send` && event === `retire`) session.disconnect()
			return true
		},
		onReject,
	})
	const disconnected = vi.fn()
	service.on(`disconnect`, disconnected)

	const payload = {
		toJSON() {
			throw new Error(`serializer failed`)
		},
	}
	service.emit(`value`, payload as unknown as Json.Serializable)
	expect(onReject).toHaveBeenCalledExactlyOnceWith(session, `invalid-payload`, {
		direction: `send`,
		event: `value`,
	})
	service.emit(`retire`)
	expect(emitted).not.toHaveBeenCalled()
	expect(disconnected).toHaveBeenCalledExactlyOnceWith()
})
