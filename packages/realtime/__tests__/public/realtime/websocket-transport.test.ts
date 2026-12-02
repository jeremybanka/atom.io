import type { RealtimeWebSocket } from "@atom.io/realtime"
import { createWebSocketTransport } from "@atom.io/realtime"
import {
	createMosaicDomainResidencySocketTransport,
	createRigidStateClient,
	pullAtom,
} from "@atom.io/realtime/client"
import { bindMosaicDomainResidencyServerSocket } from "@atom.io/realtime/server"
import { acceptCloudflareRealtimeConnection } from "@atom.io/realtime/server/cloudflare"
import { Silo } from "atom.io"
import { getFromStore } from "atom.io/internal"
import { describe, expect, test, vi } from "vitest"
import { z } from "zod"

class Wire extends EventTarget implements RealtimeWebSocket {
	public readyState = 0
	public bufferedAmount = 0
	public sent: string[] = []
	public closed: number | undefined
	public accept(): void {
		this.readyState = 1
	}
	public send(data: string): void {
		this.sent.push(data)
	}
	public close(code?: number): void {
		if (code !== undefined && code !== 1000 && (code < 3000 || code > 4999))
			throw new DOMException(`Reserved close code`, `InvalidAccessError`)
		this.closed = code
		this.readyState = 3
		this.dispatchEvent(new Event(`close`))
	}
	public open(): void {
		this.readyState = 1
		this.dispatchEvent(new Event(`open`))
	}
	public receive(data: string): void {
		this.dispatchEvent(new MessageEvent(`message`, { data }))
	}
}

describe(`native WebSocket transport`, () => {
	test(`fails closed when buffered sending fails and rejects non-JSON outgoing values`, () => {
		const wire = new Wire()
		const errors: Error[] = []
		const socket = createWebSocketTransport(wire, {
			sessionId: `session`,
			onError: (error) => {
				errors.push(error)
			},
		})
		expect(() => {
			socket.emit(`value`, Number.NaN)
		}).toThrow(/Invalid/)
		socket.emit(`subscribe`)
		wire.send = () => {
			throw new Error(`send failed`)
		}
		wire.open()
		expect(socket.id).toBeUndefined()
		expect(wire.closed).toBe(4011)
		expect(errors).toHaveLength(1)
	})

	test(`closes accepted Workers sockets if transport setup fails`, async () => {
		const wire = new Wire()
		await expect(
			acceptCloudflareRealtimeConnection({
				webSocket: wire,
				request: new Request(`https://example.com`),
				sessionId: ``,
				authenticate: () => Promise.resolve(`actor`),
				setup: () => () => {},
			}),
		).rejects.toThrow(/session ID/)
		expect(wire.closed).toBe(4011)
	})

	test(`buffers initial subscriptions, preserves listener identity, and restores on replacement`, () => {
		const wire = new Wire()
		const socket = createWebSocketTransport(wire, { sessionId: `first` })
		const received: unknown[] = []
		const listener = (value: unknown): void => {
			received.push(value)
		}
		socket.on(`serve:a`, listener)
		socket.emit(`sub:a`)
		expect(wire.sent).toEqual([])
		wire.open()
		expect(JSON.parse(wire.sent[0])).toEqual({ v: 1, event: `sub:a`, args: [] })
		wire.receive(JSON.stringify({ v: 1, event: `serve:a`, args: [4] }))
		expect(received).toEqual([4])
		socket.off(`serve:a`, listener)
		wire.receive(JSON.stringify({ v: 1, event: `serve:a`, args: [5] }))
		expect(received).toEqual([4])
		const sessions: (string | undefined)[] = []
		socket.on(`connect`, () => {
			sessions.push(socket.id)
			socket.emit(`sub:a`)
		})
		const replacement = new Wire()
		socket.replace(replacement, `second`)
		expect(socket.id).toBeUndefined()
		replacement.open()
		expect(sessions).toEqual([`second`])
		expect(replacement.sent).toHaveLength(1)
		socket.dispose()
		expect(socket.id).toBeUndefined()
		expect(replacement.closed).toBe(1000)
		// A coalesced disposer may run after the connection has been torn down.
		socket.emit(`unsub:a`)
		expect(replacement.sent).toHaveLength(1)
	})

	test.each([false, true])(
		`delivers an initial pull after an upgrade fails (replacement already open: %s)`,
		(alreadyOpen) => {
			const first = new Wire()
			const socket = createWebSocketTransport(first, { sessionId: `first` })
			const silo = new Silo({
				name: `ws-client`,
				lifespan: `ephemeral`,
				isProduction: false,
			})
			const countAtom = silo.atom<number>({ key: `count`, default: 0 })
			const stop = pullAtom(silo.store, socket, countAtom)
			first.close()
			const replacement = new Wire()
			if (alreadyOpen) replacement.accept()
			socket.replace(replacement, `replacement`)
			if (!alreadyOpen) replacement.open()
			expect(replacement.sent.map((frame) => JSON.parse(frame))).toEqual([
				{ v: 1, event: `sub:count`, args: [] },
			])
			replacement.receive(
				JSON.stringify({ v: 1, event: `serve:count`, args: [4] }),
			)
			expect(getFromStore(silo.store, countAtom)).toBe(4)
			stop()
			socket.dispose()
		},
	)

	test(`rejects forged lifecycle, oversized and incompatible frames without dispatching`, () => {
		for (const frame of [
			JSON.stringify({ v: 1, event: `connect`, args: [] }),
			JSON.stringify({ v: 2, event: `event`, args: [] }),
			`x`.repeat(129),
			`{"v":1,"event":"value","args":[1e999]}`,
		]) {
			const wire = new Wire()
			wire.accept()
			const socket = createWebSocketTransport(wire, {
				sessionId: `session`,
				maxMessageBytes: 128,
			})
			let calls = 0
			socket.onAny(() => {
				calls++
			})
			wire.receive(frame)
			expect(calls).toBe(0)
			expect(wire.closed).toBe(4008)
			expect(socket.id).toBeUndefined()
		}
	})

	test(`bounds initial buffering and native backpressure`, () => {
		const wire = new Wire()
		const socket = createWebSocketTransport(wire, {
			sessionId: `session`,
			maxBufferedBytes: 64,
		})
		socket.emit(`x`, `1234567890`)
		expect(() => {
			socket.emit(`x`, `1234567890`)
		}).toThrow(/backpressure/)
		wire.open()
		wire.bufferedAmount = 64
		expect(() => {
			socket.emit(`x`)
		}).toThrow(/backpressure/)
	})

	test(`authenticates before accepting and cleans up even when disconnect races setup`, async () => {
		const rejected = new Wire()
		await expect(
			acceptCloudflareRealtimeConnection({
				webSocket: rejected,
				request: new Request(`https://example.com`),
				sessionId: `session`,
				authenticate: () => Promise.reject(new Error(`Denied`)),
				setup: () => () => {},
			}),
		).rejects.toThrow(`Denied`)
		expect(rejected.readyState).toBe(0)
		const wire = new Wire()
		let finish!: (cleanup: () => void) => void
		let cleanups = 0
		const promise = acceptCloudflareRealtimeConnection({
			webSocket: wire,
			request: new Request(`https://example.com`),
			sessionId: `session`,
			authenticate: () => Promise.resolve(`actor`),
			setup: () =>
				new Promise<() => void>((resolve) => {
					finish = resolve
				}),
		})
		await Promise.resolve()
		await Promise.resolve()
		wire.close()
		finish(() => {
			cleanups++
		})
		const connection = await promise
		await connection.dispose()
		await connection.dispose()
		expect(cleanups).toBe(1)
	})
})

test(`isolates observer exceptions and detaches incoming observers and replaced wires`, () => {
	const first = new Wire()
	const received = vi.fn()
	const error = vi.fn()
	const sent = vi.fn()
	const socket = createWebSocketTransport(first, {
		sessionId: `a`,
		onError: error,
	})
	first.open()
	socket.onAnyOutgoing(sent)
	socket.onAny(received)
	socket.onAny(() => {
		throw new Error(`observer`)
	})
	const frame = JSON.stringify({ v: 1, event: `tick`, args: [1] })
	socket.emit(`tick`, 1)
	expect(sent).toHaveBeenCalledWith(`tick`, 1)
	first.receive(frame)
	expect(received).toHaveBeenCalledWith(`tick`, 1)
	socket.offAny(received)
	first.receive(frame)
	expect(error).toHaveBeenCalledTimes(2)
	socket.offAny()
	const next = new Wire()
	next.accept()
	const connect = vi.fn()
	socket.on(`connect`, connect)
	socket.replace(next, `b`)
	expect(connect).toHaveBeenCalledTimes(1)
	first.receive(frame)
	next.receive(frame)
	expect(received).toHaveBeenCalledTimes(1)
	expect(error).toHaveBeenCalledTimes(2)
	expect(() => {
		socket.emit(`disconnect`)
	}).toThrow(/event/)
	expect(() => {
		socket.replace(first, `b`)
	}).toThrow(/session ID/)
	next.dispatchEvent(new Event(`error`))
	expect(socket.id).toBeUndefined()
	expect(error).toHaveBeenCalledTimes(3)
	socket.dispose()
	expect(() => {
		socket.replace(first, `c`)
	}).toThrow(/disposed/)
	expect(() =>
		createWebSocketTransport(first, { sessionId: `c`, maxBufferedBytes: 0 }),
	).toThrow(/limits/)
})

test(`preserves Workers setup errors and releases accepted connections`, async () => {
	const wire = new Wire()
	const options = {
		webSocket: wire,
		sessionId: `session`,
		maxMessageBytes: 1000,
		request: new Request(`https://example.com`),
		authenticate: () => Promise.resolve(`actor`),
		setup: () => {
			throw new Error(`setup stopped`)
		},
	}
	await expect(acceptCloudflareRealtimeConnection(options)).rejects.toThrow(
		`setup stopped`,
	)
	expect(wire.closed).toBe(1000)
	const report = vi.fn()
	wire.close = () => {
		throw new Error(`cannot close`)
	}
	await expect(
		acceptCloudflareRealtimeConnection({
			...options,
			sessionId: ``,
			onError: report,
		}),
	).rejects.toThrow(/session ID/)
	expect(report).toHaveBeenCalledTimes(1)
})

test(`acknowledges and disposes a residency subscription over native WebSockets`, async () => {
	const clientWire = new Wire()
	const serverWire = new Wire()
	clientWire.accept()
	serverWire.accept()
	clientWire.send = (frame) => {
		serverWire.receive(frame)
	}
	serverWire.send = (frame) => {
		clientWire.receive(frame)
	}
	const stop = vi.fn()
	const clientSocket = createWebSocketTransport(clientWire, {
		sessionId: `client`,
	})
	const serverSocket = createWebSocketTransport(serverWire, {
		sessionId: `server`,
	})
	const dispose = bindMosaicDomainResidencyServerSocket(
		{
			subscribe: () => stop,
		} as never,
		serverSocket,
	)
	const transport = createMosaicDomainResidencySocketTransport(clientSocket)
	const unsubscribe = await transport.subscribe([], () => {})
	unsubscribe()
	expect(stop).toHaveBeenCalledOnce()
	transport[Symbol.dispose]()
	dispose()
	clientSocket.dispose()
	serverSocket.dispose()
})

test(`defers a pull begun during reconnect backoff and rejects too many arguments`, () => {
	const first = new Wire()
	first.accept()
	const socket = createWebSocketTransport(first, { sessionId: `first` })
	first.close()
	const silo = new Silo({
		name: `waiting-client`,
		lifespan: `ephemeral`,
		isProduction: false,
	})
	const countAtom = silo.atom<number>({ key: `count`, default: 0 })
	const stop = pullAtom(silo.store, socket, countAtom)
	const next = new Wire()
	next.accept()
	socket.replace(next, `second`)
	expect(next.sent.map((frame) => JSON.parse(frame))).toEqual([
		{ v: 1, event: `sub:count`, args: [] },
	])
	next.receive(
		JSON.stringify({
			v: 1,
			event: `data`,
			args: Array.from({ length: 1_025 }, () => 0),
		}),
	)
	expect(next.closed).toBe(4008)
	stop()
	socket.dispose()
})

test(`keeps disconnect handlers on the old connection when a listener replaces it`, () => {
	const first = new Wire()
	first.accept()
	const next = new Wire()
	next.accept()
	const socket = createWebSocketTransport(first, { sessionId: `old` })
	socket.on(`disconnect`, () => {
		socket.replace(next, `new`)
	})
	socket.on(`disconnect`, () => {
		socket.emit(`unsub:old`)
	})
	socket.on(`connect`, () => {
		socket.emit(`sub:new`)
	})
	first.close()
	expect(next.sent.map((frame) => JSON.parse(frame))).toEqual([
		{ v: 1, event: `sub:new`, args: [] },
	])
	next.send = () => {
		throw new Error(`send failed`)
	}
	expect(() => {
		socket.emit(`data`)
	}).toThrow(`send failed`)
	expect(next.closed).toBe(4011)
	socket.dispose()
})

test.each([true, false])(
	`pulls recover across failed upgrades without requiring randomUUID (%s)`,
	(hasCrypto) => {
		const original = globalThis.crypto
		vi.stubGlobal(
			`crypto`,
			hasCrypto
				? { getRandomValues: original.getRandomValues.bind(original) }
				: undefined,
		)
		try {
			const first = new Wire()
			const socket = createWebSocketTransport(first, { sessionId: `initial` })
			const silo = new Silo({
				name: `reconnecting-rigid-client`,
				lifespan: `ephemeral`,
				isProduction: false,
			})
			const valueAtom = silo.atom<number>({ key: `value`, default: 0 })
			const state = createRigidStateClient({
				store: silo.store,
				token: valueAtom,
				socket,
				schema: z.number(),
			})
			first.close()
			const second = new Wire()
			socket.replace(second, `replacement`)
			second.open()
			const frames = second.sent.map((frame) => JSON.parse(frame))
			expect(frames).toEqual([
				{
					v: 1,
					event: `rigid:request:value`,
					args: [
						{ protocol: 1, kind: `subscribe`, subscription: expect.any(String) },
					],
				},
			])
			state.dispose()
			socket.dispose()
		} finally {
			vi.unstubAllGlobals()
		}
	},
)

test(`an oversized outbound argument list leaves the socket usable, and close errors report a disconnect`, () => {
	const wire = new Wire()
	wire.accept()
	const report = vi.fn()
	const onDisconnect = vi.fn()
	const socket = createWebSocketTransport(wire, {
		sessionId: `one`,
		onError: report,
	})
	socket.on(`disconnect`, onDisconnect)
	expect(() => {
		socket.emit(`data`, ...Array.from({ length: 1025 }, () => 0))
	}).toThrow(`Too many realtime event arguments`)
	expect(socket.id).toBe(`one`)
	const sendError = new Error(`send`)
	const closeError = new Error(`close`)
	vi.spyOn(wire, `send`).mockImplementationOnce(() => {
		throw sendError
	})
	vi.spyOn(wire, `close`).mockImplementationOnce(() => {
		throw closeError
	})
	expect(() => {
		socket.emit(`data`, 1)
	}).toThrow(sendError)
	expect(socket.id).toBeUndefined()
	expect(onDisconnect).toHaveBeenCalledOnce()
	expect(report.mock.calls.flat()).toEqual([closeError, sendError])
	socket.dispose()
})
