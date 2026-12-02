import type { RealtimeObservation, RealtimeWebSocket } from "@atom.io/realtime"
import {
	createRealtimeRouteClient,
	createRealtimeServiceSocket,
	createRealtimeSessionRegistry,
	createWebSocketTransport,
	MOSAIC_DOMAIN_RESIDENCY_EVENTS,
} from "@atom.io/realtime"
import {
	createMosaicDomainResidencySocketTransport,
	createRigidStateClient,
	pullAtom,
} from "@atom.io/realtime/client"
import {
	bindMosaicDomainResidencyServerSocket,
	createRigidStateServer,
} from "@atom.io/realtime/server"
import {
	acceptCloudflareRealtimeConnection,
	createHibernatingRealtimeHost,
	serveRealtimeRoutes,
} from "@atom.io/realtime/server/cloudflare"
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

test(`a waking Durable Object restores the authenticated session before dispatch and isolates sockets`, async () => {
	class Peer extends Wire {
		public attachment: unknown
		public serializeAttachment(value: unknown): void {
			this.attachment = value
		}
		public deserializeAttachment(): unknown {
			return this.attachment
		}
	}
	const setup = vi.fn()
	const release = vi.fn()
	const received: unknown[] = []
	const makeHost = () =>
		createHibernatingRealtimeHost({
			acceptWebSocket: (peer: Peer) => {
				peer.accept()
			},
			authenticate: (request) => Promise.resolve(new URL(request.url).pathname),
			restore: (session) => Promise.resolve(session),
			setup: (socket, session) => {
				setup(session)
				socket.on(`message`, (value) => {
					received.push([session, value])
				})
				return release
			},
		})
	const first = makeHost()
	const a = new Peer()
	const b = new Peer()
	await first.accept(new Request(`https://test.example/a`), a)
	await first.accept(new Request(`https://test.example/b`), b)
	const awake = makeHost()
	const frame = JSON.stringify({ v: 1, event: `message`, args: [1] })
	await Promise.all([
		awake.webSocketMessage(a, frame),
		awake.webSocketMessage(a, frame),
		awake.webSocketMessage(b, frame),
	])
	expect(setup).toHaveBeenCalledTimes(4)
	expect(received).toEqual([
		[`/a`, 1],
		[`/a`, 1],
		[`/b`, 1],
	])
	await awake.webSocketClose(a, 1000)
	await awake.webSocketMessage(a, frame)
	await awake.webSocketError(b)
	expect(release).toHaveBeenCalledTimes(2)
	const malformed = new Peer()
	malformed.attachment = { version: 1, session: `/a`, connection: 5 }
	await expect(awake.webSocketMessage(malformed, frame)).rejects.toThrow(
		/attachment/,
	)
	expect(malformed.closed).toBe(4008)
	const bad = new Peer()
	await expect(awake.webSocketMessage(bad, frame)).rejects.toThrow(/attachment/)
	expect(bad.closed).toBe(4008)
})

test(`native reconnect restores the logical route on a different host and revocation fences reentrant attachment`, () => {
	const address = { kind: `cart`, key: `one` }
	const releases = vi.fn()
	const errors = vi.fn()
	const nodes: string[] = []
	const connect = (node: string) => {
		const clientWire = new Wire()
		const serverWire = new Wire()
		serverWire.accept()
		clientWire.send = (frame) => {
			serverWire.receive(frame)
		}
		const host = createWebSocketTransport(serverWire, { sessionId: node })
		const router = serveRealtimeRoutes({
			socket: host,
			maxMemberships: 1,
			authorize: (resource) => {
				if (resource.kind === `broken`) throw new Error(`denied`)
				return true
			},
			attach: (resource) => {
				if (resource.kind === `fail`) throw new Error(`setup`)
				if (resource.kind === `revoke`) router.revoke(resource)
				nodes.push(node)
				return releases
			},
			onError: errors,
		})
		return { clientWire, serverWire, router, host }
	}
	const first = connect(`node-a`)
	const socket = createWebSocketTransport(first.clientWire, {
		sessionId: `first`,
	})
	const routes = createRealtimeRouteClient(socket)
	const leave = routes.join(address)
	first.clientWire.open()
	expect(nodes).toEqual([`node-a`])
	first.host.dispose()
	const second = connect(`node-b`)
	socket.replace(second.clientWire, `second`)
	second.clientWire.open()
	expect(nodes).toEqual([`node-a`, `node-b`])
	socket.emit(`rt:route:join`, { ...address, key: `other` })
	expect(nodes).toHaveLength(2)
	leave()
	leave()
	for (const kind of [`broken`, `fail`, `revoke`, `revoke`])
		socket.emit(`rt:route:join`, { kind, key: `x` })
	expect(errors).toHaveBeenCalledTimes(2)
	expect(releases).toHaveBeenCalledTimes(4)
	second.router.dispose()
	routes.dispose()
	second.host.dispose()
	socket.dispose()
	expect(() => routes.join(address)).toThrow(/membership/)
})

test(`hibernation rejects unpersistable sessions and closes safely while identity restoration is pending`, async () => {
	class Peer extends Wire {
		public saved: unknown = { version: 1, session: `stored`, connection: `peer` }
		public serializeAttachment(value: unknown): void {
			this.saved = value
		}
		public deserializeAttachment(): unknown {
			return this.saved
		}
	}
	const peer = new Peer()
	peer.accept()
	const options = {
		acceptWebSocket: (wire: Peer) => {
			wire.accept()
		},
		authenticate: () => Promise.resolve(`valid`),
		restore: () => Promise.resolve(`valid`),
		maxMessageBytes: 100,
		setup: (socket: ReturnType<typeof createWebSocketTransport>) => {
			socket.emit(`ready`)
			return () => {}
		},
	}
	const request = new Request(`https://test.example`)
	await expect(
		createHibernatingRealtimeHost({
			...options,
			authenticate: () => Promise.resolve(``),
		}).accept(request, peer),
	).rejects.toThrow(/session/)
	const broken = new Peer()
	broken.serializeAttachment = () => {
		throw new Error(`full`)
	}
	await expect(
		createHibernatingRealtimeHost(options).accept(request, broken),
	).rejects.toThrow(`full`)
	expect(broken.closed).toBe(4011)
	const failed = new Peer()
	const disconnected = vi.fn()
	const failedClose = vi.spyOn(failed, `close`)
	await expect(
		createHibernatingRealtimeHost({
			...options,
			setup: (socket) => {
				socket.on(`disconnect`, disconnected)
				throw new Error(`service setup failed`)
			},
		}).accept(request, failed),
	).rejects.toThrow(`service setup failed`)
	expect(disconnected).toHaveBeenCalledOnce()
	expect(failedClose).toHaveBeenCalledExactlyOnceWith(
		4011,
		`Realtime setup failed`,
	)
	const host = createHibernatingRealtimeHost(options)
	await host.accept(request, peer)
	expect(peer.sent).toHaveLength(1)
	await host.webSocketClose(peer, 1000)
	await host.webSocketClose(peer, 1000)
	const restored = new Peer()
	const close = vi.spyOn(restored, `close`)
	const loading = Promise.withResolvers<string>()
	const waking = createHibernatingRealtimeHost({
		...options,
		restore: () => loading.promise,
	})
	const message = waking.webSocketMessage(restored, `{}`)
	const settling = waking.webSocketClose(restored, 1000)
	loading.resolve(`valid`)
	await expect(message).rejects.toThrow(/closed/)
	await settling
	expect(close).toHaveBeenCalledOnce()
	const idle = new Peer()
	const onClose = vi.fn()
	const onError = vi.fn()
	const cold = createHibernatingRealtimeHost({ ...options, onClose, onError })
	const acknowledge = vi.spyOn(idle, `close`)
	await cold.webSocketClose(idle, 1006)
	await cold.webSocketClose(idle, 1006)
	expect(acknowledge).not.toHaveBeenCalled()
	expect(onClose).toHaveBeenCalledExactlyOnceWith(idle.saved)
	const active = new Peer()
	active.accept()
	const release = vi.fn()
	const hot = createHibernatingRealtimeHost({
		...options,
		setup: () => release,
		onClose,
		onError,
	})
	const invalid = new Peer()
	invalid.saved = { version: 1, session: `legacy` }
	await hot.resume([invalid, active, active])
	expect(invalid.closed).toBe(4008)
	await hot.webSocketMessage(active, `{}`)
	expect(release).toHaveBeenCalledOnce()
	expect(active.closed).toBe(4008)
	await hot.webSocketClose(active, 4008)
	expect(onClose).toHaveBeenCalledTimes(2)
	expect(onError).toHaveBeenCalledTimes(2)
})

test(`hibernation isolates transport and durable-cleanup failures from healthy peers`, async () => {
	class Peer extends Wire {
		public saved: unknown = { version: 1, session: `stored`, connection: `peer` }
		public serializeAttachment(value: unknown): void {
			this.saved = value
		}
		public deserializeAttachment(): unknown {
			return this.saved
		}
	}
	const closeFailure = new Error(`transport already closed`)
	const durableFailure = new Error(`durable cleanup unavailable`)
	const releaseFailure = new Error(`service cleanup unavailable`)
	const denied = new Error(`session revoked`)
	const onClose = vi.fn(() => Promise.reject(durableFailure))
	const onError = vi.fn((_error: unknown) => {
		throw new Error(`observer unavailable`)
	})
	const release = vi.fn(() => {
		throw releaseFailure
	})
	const received = vi.fn()
	const host = createHibernatingRealtimeHost({
		acceptWebSocket: (wire: Peer) => {
			wire.accept()
		},
		authenticate: () => Promise.resolve(`stored`),
		restore: (session) =>
			session === `revoked` ? Promise.reject(denied) : Promise.resolve(session),
		setup: (socket) => {
			socket.on(`edit`, received)
			return release
		},
		onClose,
		onError,
	})
	const revoked = new Peer()
	revoked.saved = { version: 1, session: `revoked`, connection: `old` }
	const bad = new Peer()
	bad.saved = { version: 1, session: `stored`, connection: `bad` }
	const healthy = new Peer()
	for (const socket of [revoked, bad, healthy]) socket.accept()
	for (const socket of [revoked, bad]) {
		vi.spyOn(socket, `close`).mockImplementation(() => {
			throw closeFailure
		})
	}
	await host.resume([revoked, bad, healthy])
	expect(onError).toHaveBeenCalledWith(denied)
	expect(onClose).toHaveBeenCalledExactlyOnceWith(revoked.saved)
	await host.webSocketMessage(bad, `{}`)
	expect(release).toHaveBeenCalledOnce()
	expect(onError).toHaveBeenCalledWith(releaseFailure)
	expect(
		onError.mock.calls.filter(([error]) => error === closeFailure),
	).toHaveLength(2)
	expect(
		onError.mock.calls.filter(([error]) => error === durableFailure),
	).toHaveLength(2)
	await host.webSocketClose(bad, 4008)
	expect(onClose).toHaveBeenCalledTimes(2)
	const malformed = new Peer()
	malformed.saved = null
	await host.webSocketClose(malformed, 1006)
	expect(onError).toHaveBeenCalledWith(
		expect.objectContaining({ message: `Invalid realtime attachment.` }),
	)
	await host.webSocketMessage(
		healthy,
		JSON.stringify({ v: 1, event: `edit`, args: [`ok`] }),
	)
	expect(received).toHaveBeenCalledExactlyOnceWith(`ok`)
})

test(`hibernation discards a waiting frame when the peer closes during service setup`, async () => {
	class Peer extends Wire {
		public serializeAttachment(): void {}
		public deserializeAttachment() {
			return { version: 1, session: `stored`, connection: `peer` }
		}
	}
	const peer = new Peer()
	peer.accept()
	const entered = Promise.withResolvers<void>()
	const setup = Promise.withResolvers<() => void>()
	const received = vi.fn()
	const release = vi.fn()
	const onClose = vi.fn()
	const host = createHibernatingRealtimeHost({
		acceptWebSocket: (wire: Peer) => {
			wire.accept()
		},
		authenticate: () => Promise.resolve(`stored`),
		restore: () => Promise.resolve(`stored`),
		setup: (socket) => {
			socket.on(`ping`, received)
			entered.resolve()
			return setup.promise
		},
		onClose,
	})
	const message = host.webSocketMessage(
		peer,
		JSON.stringify({ v: 1, event: `ping`, args: [1] }),
	)
	await entered.promise
	const close = host.webSocketClose(peer, 1000)
	setup.resolve(release)
	await Promise.all([message, close])
	expect(received).not.toHaveBeenCalled()
	expect(release).toHaveBeenCalledOnce()
	expect(onClose).toHaveBeenCalledExactlyOnceWith(peer.deserializeAttachment())
})

test(`route joins retry a failed send and isolate cleanup errors`, () => {
	const wire = new Wire()
	wire.accept()
	const socket = createWebSocketTransport(wire, { sessionId: `a` })
	const routes = createRealtimeRouteClient(socket)
	const address = { kind: `room`, key: `k` }
	expect(() => routes.join({ ...address, key: `` })).toThrow(/membership/)
	const emit = vi.spyOn(socket, `emit`).mockImplementationOnce(() => {
		throw new Error(`full`)
	})
	expect(() => routes.join(address)).toThrow(`full`)
	routes.join(address)()
	expect(emit).toHaveBeenCalledTimes(3)
	const policy = {
		socket,
		authorize: () => true,
		attach: () => () => {
			throw new Error(`cleanup`)
		},
	}
	expect(() => serveRealtimeRoutes({ ...policy, maxMemberships: 0 })).toThrow(
		/limit/,
	)
	const report = vi.fn(() => {
		throw new Error(`reporter failed`)
	})
	const router = serveRealtimeRoutes({ ...policy, onError: report })
	wire.receive(JSON.stringify({ v: 1, event: `rt:route:join`, args: [address] }))
	router.dispose()
	expect(report).toHaveBeenCalledOnce()
	routes.dispose()
	socket.dispose()
})

test(`a room reports active only after attachment, and client disposal during join releases it`, () => {
	const wire = new Wire()
	wire.accept()
	const socket = createWebSocketTransport(wire, { sessionId: `a` })
	const routes = createRealtimeRouteClient(socket)
	const address = { kind: `room`, key: `one` }
	const event = (name: string) =>
		JSON.stringify({ v: 1, event: name, args: [address] })
	const emit = vi.spyOn(socket, `emit`)
	const release = vi.fn()
	const router = serveRealtimeRoutes({
		socket,
		authorize: () => true,
		attach() {
			wire.receive(event(`rt:route:join`))
			expect(emit).not.toHaveBeenCalledWith(`rt:route:status`, expect.anything())
			return release
		},
	})
	wire.receive(event(`rt:route:join`))
	expect(emit).toHaveBeenCalledWith(`rt:route:status`, {
		address,
		status: `active`,
	})
	wire.receive(event(`rt:route:join`))
	expect(emit).toHaveBeenCalledTimes(2)
	emit.mockImplementationOnce(() => {
		routes.dispose()
	})
	expect(routes.join(address).status).toBe(`released`)
	expect(emit).toHaveBeenCalledWith(`rt:route:leave`, {
		...address,
		requestId: expect.any(String),
	})
	router.dispose()
	expect(release).toHaveBeenCalledOnce()
	socket.dispose()
})

test(`room acknowledgements follow the current join attempt and host disposal rejects it`, () => {
	const clientWire = new Wire()
	const serverWire = new Wire()
	clientWire.accept()
	serverWire.accept()
	clientWire.send = (frame) => {
		serverWire.receive(frame)
	}
	const client = createWebSocketTransport(clientWire, { sessionId: `client` })
	const server = createWebSocketTransport(serverWire, { sessionId: `server` })
	const router = serveRealtimeRoutes({
		socket: server,
		authorize: () => true,
		attach: () => () => {},
	})
	const routes = createRealtimeRouteClient(client)
	const address = { kind: `room`, key: `current` }
	const first = routes.join(address)
	const previous = serverWire.sent[0]
	first()
	const current = routes.join(address)
	expect(current.status).toBe(`subscribing`)
	clientWire.receive(previous)
	expect(current.status).toBe(`subscribing`)
	clientWire.receive(serverWire.sent[1])
	expect(current.status).toBe(`active`)
	router.dispose()
	clientWire.receive(serverWire.sent[2])
	expect(current.status).toBe(`rejected`)
	routes.dispose()
	client.dispose()
	server.dispose()
})

test(`stored permissions are checked again and accidental asynchronous policies fail closed`, async () => {
	const wire = new Wire()
	wire.accept()
	const socket = createWebSocketTransport(wire, { sessionId: `a` })
	const cart = { kind: `room`, key: `cart` }
	const denied = { kind: `room`, key: `private` }
	const release = vi.fn()
	const load = vi.fn(() => [cart, denied])
	const save = vi.fn()
	const error = vi.fn()
	const authorize = vi.fn((address: typeof cart) => address.key === cart.key)
	const router = serveRealtimeRoutes({
		socket,
		authorize,
		attach: () => release,
		persistence: { load, save },
		onError: error,
	})
	expect(save).toHaveBeenLastCalledWith([cart])
	const policyError = new Error(`policy unavailable`)
	authorize.mockReturnValueOnce(
		Promise.reject(policyError) as unknown as boolean,
	)
	wire.receive(JSON.stringify({ v: 1, event: `rt:route:join`, args: [cart] }))
	await Promise.resolve()
	expect(release).toHaveBeenCalledOnce()
	expect(save).toHaveBeenLastCalledWith([])
	expect(error).toHaveBeenCalledWith(policyError)
	router.dispose()
	socket.dispose()
})

test(`a resumed room can acknowledge and release the outstanding join attempt`, () => {
	const clientWire = new Wire()
	const firstWire = new Wire()
	const resumedWire = new Wire()
	for (const wire of [clientWire, firstWire, resumedWire]) wire.accept()
	let hostWire = firstWire
	clientWire.send = (frame) => {
		hostWire.receive(frame)
	}
	for (const wire of [firstWire, resumedWire]) {
		wire.send = (frame) => {
			clientWire.receive(frame)
		}
	}
	const client = createWebSocketTransport(clientWire, { sessionId: `client` })
	const first = createWebSocketTransport(firstWire, { sessionId: `room-host` })
	const resumed = createWebSocketTransport(resumedWire, {
		sessionId: `room-host`,
	})
	const routes = createRealtimeRouteClient(client)
	const address = { kind: `room`, key: `cart` }
	let saved: (typeof address & { readonly requestId?: string })[] = []
	const released = vi.fn()
	const policy = {
		authorize: () => true,
		attach: () => released,
		persistence: {
			load: () => saved,
			save: (
				addresses: readonly (typeof address & {
					readonly requestId?: string
				})[],
			) => {
				saved = [...addresses]
			},
		},
	}
	const original = serveRealtimeRoutes({ socket: first, ...policy })
	const membership = routes.join(address)
	expect(membership.status).toBe(`active`)
	expect(saved).toEqual([{ ...address, requestId: expect.any(String) }])
	hostWire = resumedWire
	const restored = serveRealtimeRoutes({ socket: resumed, ...policy })
	membership()
	expect(released).toHaveBeenCalledOnce()
	expect(saved).toEqual([])
	restored.dispose()
	original.dispose()
	routes.dispose()
	client.dispose()
	first.dispose()
	resumed.dispose()
})

test(`resource route setup unwinds if durable restore fails and isolates later failed writes`, () => {
	const wire = new Wire()
	wire.accept()
	const socket = createWebSocketTransport(wire, { sessionId: `a` })
	const address = { kind: `room`, key: `saved` }
	const unpersistable = new Error(`route storage unavailable`)
	const release = vi.fn()
	const attach = vi.fn(() => release)
	const save = vi.fn<() => void>(() => {
		throw unpersistable
	})
	const onError = vi.fn()
	const options = {
		socket,
		authorize: () => true,
		attach,
		persistence: { load: () => [address], save },
		onError,
	}
	const request = JSON.stringify({
		v: 1,
		event: `rt:route:join`,
		args: [address],
	})
	expect(() => serveRealtimeRoutes(options)).toThrow(unpersistable)
	expect(release).toHaveBeenCalledOnce()
	wire.receive(request)
	expect(attach).toHaveBeenCalledOnce()

	save.mockImplementationOnce(() => {})
	const router = serveRealtimeRoutes(options)
	expect(attach).toHaveBeenCalledTimes(2)
	router.revoke(address)
	expect(release).toHaveBeenCalledTimes(2)
	expect(onError).toHaveBeenCalledExactlyOnceWith(unpersistable)
	wire.receive(request)
	expect(release).toHaveBeenCalledTimes(3)
	expect(onError).toHaveBeenCalledTimes(2)
	router.dispose()
	socket.dispose()
})

test(`an asynchronous route attachment is rejected and eventually disposed`, async () => {
	const wire = new Wire()
	wire.accept()
	const socket = createWebSocketTransport(wire, { sessionId: `a` })
	const address = { kind: `room`, key: `async` }
	const release = vi.fn()
	const eventual = Promise.withResolvers<() => void>()
	const onError = vi.fn()
	const attach = vi.fn(() => eventual.promise as unknown as () => void)
	const router = serveRealtimeRoutes({
		socket,
		authorize: () => true,
		attach,
		onError,
	})
	const request = JSON.stringify({
		v: 1,
		event: `rt:route:join`,
		args: [address],
	})
	wire.receive(request)
	expect(onError).toHaveBeenCalledWith(
		expect.objectContaining({ message: expect.stringMatching(/synchronously/) }),
	)
	eventual.resolve(release)
	await eventual.promise
	expect(release).toHaveBeenCalledOnce()

	const unavailable = new Error(`async implementation refused the attach`)
	attach.mockReturnValueOnce(
		Promise.reject(unavailable) as unknown as () => void,
	)
	wire.receive(request)
	await Promise.resolve()
	await Promise.resolve()
	expect(onError).toHaveBeenCalledWith(unavailable)
	router.dispose()
	socket.dispose()
})

test(`negotiation precedes accept and a replaced session tears down once`, async () => {
	const registry = createRealtimeSessionRegistry()
	const offer = { versions: [1], capabilities: [] }
	const original = new Wire()
	let cleanups = 0
	const config = {
		webSocket: original,
		request: new Request(`https://example.com`),
		sessionId: `first`,
		authenticate: () => Promise.resolve(`alice`),
		sessions: {
			registry,
			identify: (actor: string) => ({ actor, session: `tab` }),
		},
		setup: () => () => {
			cleanups++
		},
	}
	await expect(
		acceptCloudflareRealtimeConnection({
			...config,
			protocol: { local: offer, remote: null },
		}),
	).rejects.toMatchObject({
		data: { status: `rejected`, code: `invalid-offer` },
	})
	expect(original.readyState).toBe(0)
	const first = await acceptCloudflareRealtimeConnection({
		...config,
		protocol: { local: offer, remote: offer },
	})
	expect(first.protocol?.version).toBe(1)
	const next = await acceptCloudflareRealtimeConnection({
		...config,
		webSocket: new Wire(),
		sessionId: `next`,
	})
	await first.dispose()
	expect(first.session?.signal.aborted).toBe(true)
	expect(original.closed).toBe(4009)
	expect(cleanups).toBe(1)
	expect(registry.online(`alice`)).toBe(true)
	await next.dispose()
	expect(cleanups).toBe(2)
	expect(registry.online(`alice`)).toBe(false)
})

test(`ephemeral bursts leave persistent capacity available`, () => {
	const wire = new Wire()
	wire.accept()
	const socket = createWebSocketTransport(wire, { sessionId: `one` })
	const registry = createRealtimeSessionRegistry()
	const session = registry.open({ actor: `a`, session: `s`, connection: `c` })
	let now = 0
	const rejected: string[] = []
	const trace: string[] = []
	const events: string[] = []
	const service = createRealtimeServiceSocket(socket, session, {
		clock: { now: () => now },
		budgets: {
			persistent: { burst: 1, perSecond: 1 },
			ephemeral: { burst: 2, perSecond: 4 },
		},
		events: {
			cursor: { traffic: `ephemeral` },
			command: { traffic: `persistent`, maxPayloadBytes: 100 },
		},
		onReject: (_session, reason) => {
			rejected.push(reason)
		},
		observe: (sample) => {
			trace.push([sample.stage, sample.traceId].join(`:`))
			throw new Error(`collector failed`)
		},
	})
	service.onAny((event) => {
		events.push(event)
	})
	service.emit(`raw-value`, {
		id: `application-data`,
		requestId: `application-key`,
	})
	const receive = (event: string, value: unknown) => {
		wire.receive(JSON.stringify({ v: 1, event, args: [value] }))
	}
	receive(`cursor`, {})
	receive(`cursor`, {})
	receive(`cursor`, {})
	receive(`command`, { requestId: `r1` })
	receive(`command`, {})
	now = 250
	receive(`cursor`, {})
	receive(`command`, {})
	now = 1000
	receive(`command`, `x`.repeat(120))
	expect(events).toEqual([`cursor`, `cursor`, `command`, `cursor`])
	expect(rejected).toEqual([
		`rate-limited`,
		`rate-limited`,
		`rate-limited`,
		`invalid-payload`,
	])
	expect(trace).toEqual([
		`send:`,
		`receive:`,
		`receive:`,
		`rejection:`,
		`receive:`,
		`rejection:`,
		`receive:`,
		`rejection:`,
		`rejection:`,
	])
	expect(() =>
		createRealtimeServiceSocket(socket, session, {
			budgets: { persistent: { burst: 0, perSecond: 1 } },
		}),
	).toThrow(/budget/)
	expect(() =>
		createRealtimeServiceSocket(socket, session, {
			events: { x: { traffic: `persistent`, maxPayloadBytes: 0 } },
		}),
	).toThrow(/limits/)
	registry.dispose()
	socket.dispose()
})

test(`a close failure while retiring a Worker session still releases its services`, async () => {
	const registry = createRealtimeSessionRegistry()
	const webSocket = new Wire()
	const error = new Error(`close failed`)
	vi.spyOn(webSocket, `close`).mockImplementation(() => {
		throw error
	})
	const cleanUp = vi.fn()
	const onError = vi.fn()
	const connection = await acceptCloudflareRealtimeConnection({
		webSocket,
		request: new Request(`https://example.com`),
		sessionId: `socket`,
		authenticate: () => Promise.resolve(`alice`),
		sessions: {
			registry,
			identify: (actor) => ({ actor, session: `tab` }),
		},
		setup: () => cleanUp,
		onError,
	})

	expect(registry.retire(`alice`, `tab`)).toBe(true)
	await connection.dispose()
	expect(webSocket.close).toHaveBeenCalledExactlyOnceWith(
		4009,
		`Realtime session ended`,
	)
	expect(cleanUp).toHaveBeenCalledOnce()
	expect(onError).toHaveBeenCalledExactlyOnceWith(error)
	expect(connection.socket.id).toBeUndefined()
})

test.each([`open`, `accept`])(
	`retirement during %s prevents Workers service setup`,
	async (phase) => {
		const registry = createRealtimeSessionRegistry({
			onChange: ({ kind, actor, session }) => {
				if (phase === `open` && kind === `created`)
					registry.retire(actor, session)
			},
		})
		const webSocket = new Wire()
		const accept = vi.spyOn(webSocket, `accept`).mockImplementation(() => {
			webSocket.readyState = 1
			if (phase === `accept`) registry.retire(`alice`, `tab`)
		})
		const setup = vi.fn(() => () => {})
		await expect(
			acceptCloudflareRealtimeConnection({
				webSocket,
				request: new Request(`https://example.com`),
				sessionId: `connection`,
				authenticate: () => Promise.resolve(`alice`),
				sessions: { registry, identify: (actor) => ({ actor, session: `tab` }) },
				setup,
			}),
		).rejects.toThrow(`Realtime session has ended.`)
		expect(accept).toHaveBeenCalledTimes(phase === `open` ? 0 : 1)
		expect(webSocket.readyState).toBe(3)
		expect(setup).not.toHaveBeenCalled()
		expect(registry.online(`alice`)).toBe(false)
	},
)

test(`an invalid clock rejects traffic without corrupting either budget or observations`, async () => {
	const wire = new Wire()
	wire.accept()
	const socket = createWebSocketTransport(wire, { sessionId: `one` })
	const samples: RealtimeObservation[] = []
	const registry = createRealtimeSessionRegistry({
		reconnectMs: 1_000,
		observe: (sample) => {
			samples.push(sample)
		},
	})
	const session = registry.open({ actor: `a`, session: `s`, connection: `c` })
	let now = Number.NaN
	const service = createRealtimeServiceSocket(socket, session, {
		clock: { now: () => now },
		budgets: { persistent: { burst: 1, perSecond: 0.5 } },
		async observe(sample) {
			samples.push(sample)
			await Promise.resolve()
			throw new Error(`async collector failed`)
		},
	})
	const receive = () => {
		wire.receive(JSON.stringify({ v: 1, event: `test`, args: [] }))
	}
	wire.receive(
		JSON.stringify({
			v: 1,
			event: MOSAIC_DOMAIN_RESIDENCY_EVENTS.propose,
			args: [
				{ requestId: `discarded-request`, proposal: { id: `discarded-batch` } },
			],
		}),
	)
	now = 0
	receive()
	now = Number.POSITIVE_INFINITY
	receive()
	now = 1_999
	receive()
	now = 2_000
	receive()
	session.disconnect()
	registry.open({ actor: `a`, session: `s`, connection: `c2` })
	await Promise.resolve()
	expect(
		samples.map(({ stage, reason, durationMs, traceId }) => [
			stage,
			reason,
			durationMs,
			traceId,
		]),
	).toEqual([
		[`rejection`, `rate-limited`, 0, null],
		[`receive`, undefined, 0, null],
		[`rejection`, `rate-limited`, 0, null],
		[`rejection`, `rate-limited`, 0, null],
		[`receive`, undefined, 0, null],
		[`reconnect`, undefined, 0, `s`],
	])
	registry.dispose()
	socket.dispose()
})

test(`distinguishes transport backpressure from a sent residency broadcast`, () => {
	const wire = new Wire()
	wire.accept()
	const socket = createWebSocketTransport(wire, {
		sessionId: `socket`,
		maxBufferedBytes: 512,
	})
	const registry = createRealtimeSessionRegistry()
	const session = registry.open({ actor: `a`, session: `s`, connection: `c` })
	const observe = vi.fn()
	const outgoing = vi.fn()
	const service = createRealtimeServiceSocket(socket, session, {
		clock: { now: () => 0 },
		observe,
	})
	service.onAnyOutgoing(outgoing)
	const event = MOSAIC_DOMAIN_RESIDENCY_EVENTS.accepted
	const broadcast = {
		subscriptionId: `selection`,
		accepted: { metadata: { batchId: `durable-batch` } },
	}

	wire.bufferedAmount = 512
	expect(() => {
		service.emit(event, broadcast)
	}).toThrow(/backpressure/)
	expect(wire.sent).toHaveLength(0)
	expect(outgoing).not.toHaveBeenCalled()
	expect(observe).toHaveBeenCalledExactlyOnceWith({
		stage: `rejection`,
		traceId: null,
		durationMs: 0,
		reason: `transport-failed`,
	})

	wire.bufferedAmount = 0
	service.emit(event, broadcast)
	expect(outgoing).toHaveBeenCalledExactlyOnceWith(event, broadcast)
	expect(wire.sent).toHaveLength(1)
	expect(observe).toHaveBeenLastCalledWith({
		stage: `send`,
		traceId: `durable-batch`,
		durationMs: 0,
	})
	registry.dispose()
	socket.dispose()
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

test(`route disposal releases every handle even when a leave cannot be sent`, () => {
	const wire = new Wire()
	wire.accept()
	const socket = createWebSocketTransport(wire, { sessionId: `client` })
	const routes = createRealtimeRouteClient(socket)
	const one = routes.join({ kind: `room`, key: `one` })
	const two = routes.join({ kind: `room`, key: `two` })
	const leave = vi.spyOn(socket, `emit`).mockImplementationOnce(() => {
		throw new Error(`full`)
	})
	expect(() => {
		routes.dispose()
	}).toThrow(`Room membership cleanup failed`)
	expect(leave).toHaveBeenCalledTimes(2)
	expect(one.status).toBe(`released`)
	expect(two.status).toBe(`released`)
	socket.dispose()
})

test(`a failed persistent join update leaves the original request ID valid`, () => {
	const wire = new Wire()
	wire.accept()
	const socket = createWebSocketTransport(wire, { sessionId: `host` })
	const address = { kind: `room`, key: `cart` }
	const error = new Error(`storage full`)
	const report = vi.fn()
	const release = vi.fn()
	const save = vi.fn()
	const router = serveRealtimeRoutes({
		socket,
		authorize: () => true,
		attach: () => release,
		persistence: { load: () => [], save },
		onError: report,
	})
	const send = (operation: string, requestId: string) => {
		wire.receive(
			JSON.stringify({
				v: 1,
				event: `rt:route:${operation}`,
				args: [{ ...address, requestId }],
			}),
		)
	}
	send(`join`, `first`)
	save.mockImplementationOnce(() => {
		throw error
	})
	send(`join`, `rejected`)
	expect(JSON.parse(wire.sent.at(-1)!)).toMatchObject({
		event: `rt:route:status`,
		args: [{ address, requestId: `rejected`, status: `rejected` }],
	})
	expect(report).toHaveBeenCalledWith(error)
	send(`leave`, `rejected`)
	expect(release).not.toHaveBeenCalled()
	send(`leave`, `first`)
	expect(release).toHaveBeenCalledOnce()
	router.dispose()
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
						{
							protocol: 1,
							kind: `subscribe`,
							subscription: expect.any(String),
							transfer: `realtime:hydration-chunk:v1`,
						},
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

test(`Rigid recovers through native encoding limits and temporary send backpressure`, async () => {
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
	const clientSocket = createWebSocketTransport(clientWire, {
		sessionId: `client`,
		maxMessageBytes: 520,
	})
	const serverSocket = createWebSocketTransport(serverWire, {
		sessionId: `server`,
		maxMessageBytes: 520,
		maxBufferedBytes: 690,
	})
	const f = new Silo({
		name: `authority`,
		lifespan: `ephemeral`,
		isProduction: false,
	})
	const g = new Silo({
		name: `projection`,
		lifespan: `ephemeral`,
		isProduction: false,
	})
	const valueAtom = f.atom<string>({ key: `value`, default: `first` })
	const projectionAtom = g.atom<string>({
		key: `projection`,
		default: `pending`,
	})
	const schema = z.string()
	const server = createRigidStateServer({
		store: f.store,
		token: valueAtom,
		schema,
		authorize: () => true,
	})
	server.connect(serverSocket, `client`)
	const client = createRigidStateClient({
		store: g.store,
		token: projectionAtom,
		socket: clientSocket,
		resource: valueAtom.key,
		schema,
		writable: true,
	})
	try {
		await vi.waitFor(() => {
			expect(client.state.status).toBe(`writable`)
		})
		await expect(client.write(`x`.repeat(500))).resolves.toMatchObject({
			status: `rejected`,
			problem: { code: `invalid` },
		})
		await expect(client.write(`second`)).resolves.toMatchObject({
			status: `accepted`,
		})
		serverWire.bufferedAmount = 520
		f.setState(valueAtom, `x`.repeat(35))
		expect(client.state.status).toBe(`unavailable`)
		serverWire.bufferedAmount = 0
		f.setState(valueAtom, `x`.repeat(500))
		expect(client.state.problem?.reason).toContain(`transport delivery budget`)
		f.setState(valueAtom, `repaired`)
		await vi.waitFor(() => {
			expect(g.getState(projectionAtom)).toBe(`repaired`)
		})
		expect(clientSocket.id).toBe(`client`)
	} finally {
		client.dispose()
		server.dispose()
		clientSocket.dispose()
		serverSocket.dispose()
	}
})

test(`WebSocket batches validate all frames and use the same failure teardown as one send`, () => {
	const wire = new Wire()
	wire.accept()
	const onError = vi.fn()
	const disconnected = vi.fn()
	const observed = vi.fn()
	const socket = createWebSocketTransport(wire, {
		sessionId: `batch`,
		maxMessageBytes: 120,
		onError,
	})
	socket.on(`disconnect`, disconnected)
	socket.onAnyOutgoing(observed)
	expect(socket.emitBatch?.(`connect`, [1])).toBe(false)
	expect(socket.emitBatch?.(`data`, [1, `x`.repeat(150)])).toBe(false)
	expect(socket.emitBatch?.(`data`, [1, 2], () => false)).toBe(false)
	expect(wire.sent).toEqual([])
	expect(socket.emitBatch?.(`data`, [3, 4])).toBe(true)
	expect(observed.mock.calls).toEqual([
		[`data`, 3],
		[`data`, 4],
	])
	const failure = new Error(`physical send failed`)
	vi.spyOn(wire, `send`).mockImplementationOnce(() => {
		throw failure
	})
	expect(socket.emitBatch?.(`data`, [5])).toBe(false)
	expect(disconnected).toHaveBeenCalledOnce()
	expect(onError).toHaveBeenCalledWith(failure)
	expect(socket.emitBatch?.(`data`, [6])).toBe(false)
	socket.dispose()
})
