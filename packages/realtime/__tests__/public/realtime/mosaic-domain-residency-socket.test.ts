import {
	createHydrationReceiver,
	createHydrationSender,
	createWebSocketTransport,
	MOSAIC_DOMAIN_RESIDENCY_EVENTS,
	type MosaicDomainResidencyAcceptedSlice,
	REALTIME_HYDRATION_CHUNKS,
} from "@atom.io/realtime"
import { createMosaicDomainResidencySocketTransport } from "@atom.io/realtime/client"
import { bindMosaicDomainResidencyServerSocket } from "@atom.io/realtime/server"
import { vi } from "vitest"

type Listener = (payload: any) => void

function socketPair(session?: string) {
	const clientListeners = new Map<string, Set<Listener>>()
	const serverListeners = new Map<string, Set<Listener>>()
	const endpoint = (
		own: Map<string, Set<Listener>>,
		peer: Map<string, Set<Listener>>,
	) => ({
		emit(event: string, payload: any) {
			for (const listener of peer.get(event) ?? []) listener(payload)
		},
		off(event: string, listener?: Listener) {
			if (listener === undefined) own.delete(event)
			else own.get(event)?.delete(listener)
		},
		on(event: string, listener: Listener) {
			const listeners = own.get(event) ?? new Set()
			listeners.add(listener)
			own.set(event, listeners)
		},
	})
	const client = endpoint(clientListeners, serverListeners)
	if (session !== undefined)
		Object.defineProperty(client, `id`, { get: () => session })
	return {
		client,
		clientListenerCount(event: string) {
			return clientListeners.get(event)?.size ?? 0
		},
		connect(id: string) {
			session = id
			for (const listener of clientListeners.get(`connect`) ?? [])
				listener(undefined)
		},
		disconnect() {
			session = undefined
			for (const listener of clientListeners.get(`disconnect`) ?? [])
				listener(undefined)
			for (const listener of serverListeners.get(`disconnect`) ?? [])
				listener(undefined)
		},
		server: endpoint(serverListeners, clientListeners),
	}
}

const accepted = (revision: number): MosaicDomainResidencyAcceptedSlice => ({
	invalidations: [],
	metadata: {
		actor: `ada`,
		affectedMemberCount: 0,
		batchId: `batch-${revision}`,
		dependencyCount: 0,
		group: null,
		operationCount: 0,
		revision,
		revisionToken: `revision-${revision}`,
		session: `tab`,
	},
})

describe(`Mosaic Domain residency socket transport`, () => {
	test(`round-trips bounded requests and cleans subscriptions`, async () => {
		const pair = socketPair()
		let publish:
			| ((event: MosaicDomainResidencyAcceptedSlice) => void)
			| undefined
		const stop = vi.fn()
		const connection = {
			dispose: vi.fn(),
			hydrate: vi.fn(() =>
				Promise.resolve({
					headRevision: 3,
					members: [],
					resolutions: [],
				}),
			),
			propose: vi.fn(() =>
				Promise.resolve({
					rejection: { code: `rejected`, reason: `no` },
					status: `rejected` as const,
				}),
			),
			subscribe: vi.fn((_requests, listener) => {
				publish = listener
				return stop
			}),
		}
		const cleanup = bindMosaicDomainResidencyServerSocket(
			connection as never,
			pair.server,
			undefined,
			{ chunkBytes: 13 },
		)
		let chunks = 0
		pair.client.on(MOSAIC_DOMAIN_RESIDENCY_EVENTS.hydrateResult, (frame) => {
			if (frame.transfer) chunks++
		})
		const transport = createMosaicDomainResidencySocketTransport(pair.client, {
			idSource: (() => {
				let id = 0
				return () => `request-${++id}`
			})(),
			maxSubscriptions: 1,
		})

		await expect(transport.hydrate([])).resolves.toMatchObject({
			headRevision: 3,
		})
		expect(chunks).toBeGreaterThan(1)
		await expect(transport.propose({} as never)).resolves.toMatchObject({
			status: `rejected`,
		})
		const listener = vi.fn()
		const unsubscribe = await transport.subscribe([], listener)
		await expect(transport.subscribe([], vi.fn())).rejects.toThrow(
			`subscription limit`,
		)
		publish?.(accepted(4))
		expect(listener).toHaveBeenCalledWith(accepted(4))
		unsubscribe()
		unsubscribe()
		expect(stop).toHaveBeenCalledOnce()
		publish?.(accepted(5))
		expect(listener).toHaveBeenCalledTimes(1)

		transport[Symbol.dispose]()
		transport[Symbol.dispose]()
		cleanup()
		expect(connection.dispose).toHaveBeenCalledOnce()
		await expect(transport.hydrate([])).rejects.toThrow(`disposed`)
	})

	test(`filters malformed events and enforces client request bounds`, async () => {
		const malformed = socketPair()
		let requestId = ``
		malformed.server.on(MOSAIC_DOMAIN_RESIDENCY_EVENTS.hydrate, (request) => {
			requestId = request.requestId
		})
		const transport = createMosaicDomainResidencySocketTransport(
			malformed.client,
		)
		const hydration = transport.hydrate([])
		malformed.server.emit(MOSAIC_DOMAIN_RESIDENCY_EVENTS.hydrateResult, null)
		malformed.server.emit(MOSAIC_DOMAIN_RESIDENCY_EVENTS.hydrateResult, {
			ok: true,
			requestId: null,
		})
		malformed.server.emit(MOSAIC_DOMAIN_RESIDENCY_EVENTS.hydrateResult, {
			ok: true,
			requestId: `unknown`,
		})
		malformed.server.emit(MOSAIC_DOMAIN_RESIDENCY_EVENTS.hydrateResult, {
			ok: true,
			requestId,
			value: { headRevision: 0, members: [], resolutions: [] },
		})
		await expect(hydration).resolves.toMatchObject({ headRevision: 0 })
		malformed.server.emit(MOSAIC_DOMAIN_RESIDENCY_EVENTS.accepted, null)
		malformed.server.emit(MOSAIC_DOMAIN_RESIDENCY_EVENTS.accepted, {
			subscriptionId: null,
		})
		malformed.server.emit(MOSAIC_DOMAIN_RESIDENCY_EVENTS.accepted, {
			subscriptionId: `unknown`,
		})

		const invalidId = createMosaicDomainResidencySocketTransport(
			socketPair().client,
			{ idSource: () => `` },
		)
		await expect(invalidId.hydrate([])).rejects.toThrow(`unique and nonempty`)

		const queued = createMosaicDomainResidencySocketTransport(
			socketPair().client,
			{
				maxPendingRequests: 1,
				requestTimeoutMs: 10_000,
			},
		)
		const first = queued.hydrate([])
		await expect(queued.hydrate([])).rejects.toThrow(`queue is full`)
		queued[Symbol.dispose]()
		await expect(first).rejects.toThrow(`disposed`)
		transport[Symbol.dispose]()
	})

	test(`fails closed on malformed, throwing, disconnected, and timed-out work`, async () => {
		for (const options of [
			{ maxPendingRequests: 0 },
			{ maxSubscriptions: 0 },
			{ requestTimeoutMs: 0 },
		]) {
			expect(() =>
				createMosaicDomainResidencySocketTransport(socketPair().client, options),
			).toThrow(`positive integers`)
		}

		const malformed = socketPair()
		malformed.server.on(MOSAIC_DOMAIN_RESIDENCY_EVENTS.hydrate, (request) => {
			malformed.server.emit(MOSAIC_DOMAIN_RESIDENCY_EVENTS.hydrateResult, {
				ok: `yes`,
				requestId: request.requestId,
			})
		})
		const malformedTransport = createMosaicDomainResidencySocketTransport(
			malformed.client,
		)
		await expect(malformedTransport.hydrate([])).rejects.toThrow(
			`response is invalid`,
		)

		const disconnected = socketPair()
		const disconnectedTransport = createMosaicDomainResidencySocketTransport(
			disconnected.client,
		)
		const pending = disconnectedTransport.hydrate([])
		disconnected.disconnect()
		await expect(pending).rejects.toThrow(`disconnected`)

		const timed = createMosaicDomainResidencySocketTransport(
			socketPair().client,
			{
				requestTimeoutMs: 5,
			},
		)
		await expect(timed.hydrate([])).rejects.toThrow(`timed out`)

		const throwing = socketPair()
		throwing.client.emit = () => {
			throw new Error(`emit failed`)
		}
		const throwingTransport = createMosaicDomainResidencySocketTransport(
			throwing.client,
		)
		await expect(throwingTransport.hydrate([])).rejects.toThrow(`emit failed`)
	})

	test(`releases a subscription that resolves after server disposal`, async () => {
		const pair = socketPair()
		let resolve!: (stop: () => void) => void
		const delayed = new Promise<() => void>((settle) => {
			resolve = settle
		})
		const released = vi.fn()
		const cleanup = bindMosaicDomainResidencyServerSocket(
			{
				dispose: vi.fn(),
				hydrate: vi.fn(),
				propose: vi.fn(),
				subscribe: () => delayed,
			},
			pair.server,
			undefined,
			{ maxSubscriptions: 1 },
		)
		const transport = createMosaicDomainResidencySocketTransport(pair.client, {
			requestTimeoutMs: 5,
		})
		const subscribing = transport.subscribe([], vi.fn())
		await expect(
			transport.subscribe(
				[{ id: `different`, selection: { kind: `members`, addresses: [] } }],
				vi.fn(),
			),
		).rejects.toThrow(`subscription limit`)
		cleanup()
		resolve(released)
		await expect(subscribing).rejects.toThrow(`timed out`)
		expect(released).toHaveBeenCalledOnce()
		expect(() =>
			bindMosaicDomainResidencyServerSocket(
				{} as never,
				pair.server,
				undefined,
				{ maxSubscriptions: 0 },
			),
		).toThrow(`positive integers`)
	})

	test(`server socket rejects malformed request bodies and cleans active work`, async () => {
		const pair = socketPair()
		const responses: any[] = []
		for (const event of [
			MOSAIC_DOMAIN_RESIDENCY_EVENTS.hydrateResult,
			MOSAIC_DOMAIN_RESIDENCY_EVENTS.proposeResult,
			MOSAIC_DOMAIN_RESIDENCY_EVENTS.subscribeResult,
		]) {
			pair.client.on(event, (response) => responses.push(response))
		}
		const stop = vi.fn()
		const connection = {
			dispose: vi.fn(),
			hydrate: vi.fn(),
			propose: vi.fn(),
			subscribe: vi.fn(() => stop),
		}
		const cleanup = bindMosaicDomainResidencyServerSocket(
			connection,
			pair.server,
		)
		pair.client.emit(MOSAIC_DOMAIN_RESIDENCY_EVENTS.hydrate, {
			clone: () => undefined,
			requestId: `uncloneable`,
		})
		pair.client.emit(MOSAIC_DOMAIN_RESIDENCY_EVENTS.propose, {
			clone: () => undefined,
			requestId: `uncloneable`,
		})
		pair.client.emit(MOSAIC_DOMAIN_RESIDENCY_EVENTS.subscribe, {
			clone: () => undefined,
			requestId: `uncloneable`,
		})
		pair.client.emit(MOSAIC_DOMAIN_RESIDENCY_EVENTS.hydrate, {
			requestId: `hydrate`,
			requests: null,
		})
		pair.client.emit(MOSAIC_DOMAIN_RESIDENCY_EVENTS.propose, {
			proposal: null,
			requestId: `propose`,
		})
		pair.client.emit(MOSAIC_DOMAIN_RESIDENCY_EVENTS.subscribe, {
			requestId: `subscribe`,
			requests: null,
			subscriptionId: `bad`,
		})
		pair.client.emit(MOSAIC_DOMAIN_RESIDENCY_EVENTS.unsubscribe, {
			subscriptionId: null,
		})
		expect(responses).toHaveLength(3)
		expect(responses).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ ok: false, requestId: `hydrate` }),
				expect.objectContaining({ ok: false, requestId: `propose` }),
				expect.objectContaining({ ok: false, requestId: `subscribe` }),
			]),
		)
		pair.client.emit(MOSAIC_DOMAIN_RESIDENCY_EVENTS.subscribe, {
			requestId: `active`,
			requests: [],
			subscriptionId: `active`,
		})
		await Promise.resolve()
		await Promise.resolve()
		pair.disconnect()
		expect(stop).toHaveBeenCalledOnce()
		expect(connection.dispose).toHaveBeenCalledOnce()
		cleanup()
	})
})

test(`identical residency consumers share a wire subscription and receive isolated slices`, async () => {
	const pair = socketPair()
	const stop = vi.fn()
	let broadcast!: (slice: MosaicDomainResidencyAcceptedSlice) => void
	const subscribe = vi.fn((_requests, publish) => {
		broadcast = publish
		return stop
	})
	const close = bindMosaicDomainResidencyServerSocket(
		{ dispose: vi.fn(), hydrate: vi.fn(), propose: vi.fn(), subscribe },
		pair.server,
	)
	const transport = createMosaicDomainResidencySocketTransport(pair.client)
	const a = vi.fn()
	const b = vi.fn()
	const [first, second] = await Promise.all([
		transport.subscribe([], a),
		transport.subscribe([], b),
	])
	expect(subscribe).toHaveBeenCalledTimes(1)
	broadcast(accepted(1))
	expect(a).toHaveBeenCalledTimes(1)
	expect(b).toHaveBeenCalledTimes(1)
	expect(a.mock.calls[0][0]).not.toBe(b.mock.calls[0][0])
	first()
	expect(stop).not.toHaveBeenCalled()
	second()
	expect(stop).toHaveBeenCalledTimes(1)
	transport[Symbol.dispose]()
	close()
})

test(`disposing a residency client releases server subscriptions still opening`, async () => {
	const pair = socketPair()
	const pending = Promise.withResolvers<() => void>()
	const stop = vi.fn()
	const close = bindMosaicDomainResidencyServerSocket(
		{
			hydrate: vi.fn(),
			propose: vi.fn(),
			subscribe: () => pending.promise,
		},
		pair.server,
	)
	const client = createMosaicDomainResidencySocketTransport(pair.client)
	const waiting = client.subscribe([], vi.fn())
	client[Symbol.dispose]()
	await expect(waiting).rejects.toThrow(`disposed`)
	pending.resolve(stop)
	await vi.waitFor(() => {
		expect(stop).toHaveBeenCalledOnce()
	})
	close()
	expect(stop).toHaveBeenCalledOnce()
})

test(`residency retries rejected reconnects and subscribes before hydrating while offline`, async () => {
	const pair = socketPair(`initial`)
	const requests: string[] = []
	const stop = vi.fn()
	let allow = true
	const connectServer = () =>
		bindMosaicDomainResidencyServerSocket(
			{
				hydrate: vi.fn(() => {
					requests.push(`hydrate`)
					return Promise.resolve({
						headRevision: 0,
						members: [],
						resolutions: [],
					})
				}),
				propose: vi.fn(),
				subscribe: () => {
					requests.push(`subscribe`)
					if (!allow) throw new Error(`try again`)
					return stop
				},
			},
			pair.server,
		)
	connectServer()
	const transport = createMosaicDomainResidencySocketTransport(pair.client)
	const first = await transport.subscribe([], vi.fn())
	pair.disconnect()
	const resync = async () => {
		const release = await transport.subscribe([], vi.fn())
		await transport.hydrate([])
		return release
	}
	const waiting = resync()
	expect(requests).toEqual([`subscribe`])
	allow = false
	const expectRejected = expect(waiting).rejects.toThrow(`try again`)
	connectServer()
	pair.connect(`replacement`)
	await expectRejected
	allow = true
	const recovered = await resync()
	expect(requests).toEqual([`subscribe`, `subscribe`, `subscribe`, `hydrate`])
	first()
	recovered()
	transport[Symbol.dispose]()
})

test(`an exhausted request queue during reconnect cannot reuse old residency readiness`, async () => {
	const pair = socketPair(`before`)
	let hydrationId: string | undefined
	const subscribe = vi.fn((request: { requestId: string }) => {
		pair.server.emit(MOSAIC_DOMAIN_RESIDENCY_EVENTS.subscribeResult, {
			requestId: request.requestId,
			ok: true,
		})
	})
	pair.server.on(MOSAIC_DOMAIN_RESIDENCY_EVENTS.subscribe, subscribe)
	pair.server.on(MOSAIC_DOMAIN_RESIDENCY_EVENTS.hydrate, (request) => {
		hydrationId = request.requestId
	})
	const transport = createMosaicDomainResidencySocketTransport(pair.client, {
		maxPendingRequests: 1,
	})
	const first = await transport.subscribe([], vi.fn())
	pair.disconnect()
	const hydration = transport.hydrate([])
	pair.connect(`after`)
	await expect(transport.subscribe([], vi.fn())).rejects.toThrow(`queue is full`)
	expect(subscribe).toHaveBeenCalledOnce()
	pair.server.emit(MOSAIC_DOMAIN_RESIDENCY_EVENTS.hydrateResult, {
		requestId: hydrationId,
		ok: true,
		value: { headRevision: 0, members: [], resolutions: [] },
	})
	await hydration
	const second = await transport.subscribe([], vi.fn())
	expect(subscribe).toHaveBeenCalledTimes(2)
	first()
	second()
	transport[Symbol.dispose]()
})

test(`residency skips released listeners and finishes disposal under backpressure`, async () => {
	const pair = socketPair()
	let subscriptionId: string | undefined
	pair.server.on(MOSAIC_DOMAIN_RESIDENCY_EVENTS.subscribe, (request) => {
		subscriptionId = request.subscriptionId
		pair.server.emit(MOSAIC_DOMAIN_RESIDENCY_EVENTS.subscribeResult, {
			requestId: request.requestId,
			ok: true,
		})
	})
	const report = vi.fn()
	const transport = createMosaicDomainResidencySocketTransport(pair.client)
	let releaseLater!: () => void
	await transport.subscribe([], () => {
		releaseLater()
	})
	releaseLater = await transport.subscribe([], report)
	pair.server.emit(MOSAIC_DOMAIN_RESIDENCY_EVENTS.accepted, {
		subscriptionId,
		accepted: accepted(1),
	})
	expect(report).not.toHaveBeenCalled()
	await transport.subscribe(
		[{ id: `different`, selection: { kind: `members`, addresses: [] } }],
		vi.fn(),
	)
	const hydration = transport.hydrate([])
	const rejected = expect(hydration).rejects.toThrow(`disposed`)
	const emit = vi.spyOn(pair.client, `emit`).mockImplementation(() => {
		throw new Error(`send queue is full`)
	})
	expect(() => {
		transport[Symbol.dispose]()
	}).toThrow(`cleanup failed`)
	expect(emit).toHaveBeenCalledTimes(2)
	await rejected
	expect(pair.clientListenerCount(MOSAIC_DOMAIN_RESIDENCY_EVENTS.accepted)).toBe(
		0,
	)
	expect(pair.clientListenerCount(`connect`)).toBe(0)
	expect(pair.clientListenerCount(`disconnect`)).toBe(0)
})

test(`residency request IDs also work on origins without crypto.randomUUID`, async () => {
	vi.stubGlobal(`crypto`, {
		getRandomValues: crypto.getRandomValues.bind(crypto),
	})
	try {
		const pair = socketPair()
		const hydrate = vi.fn((request: { requestId: string }) => {
			pair.server.emit(MOSAIC_DOMAIN_RESIDENCY_EVENTS.hydrateResult, {
				requestId: request.requestId,
				ok: true,
				value: { headRevision: 0 },
			})
		})
		pair.server.on(MOSAIC_DOMAIN_RESIDENCY_EVENTS.hydrate, hydrate)
		using first = createMosaicDomainResidencySocketTransport(pair.client)
		using second = createMosaicDomainResidencySocketTransport(pair.client, {
			idSource: () => `configured-id`,
		})
		await expect(first.hydrate([])).resolves.toEqual({ headRevision: 0 })
		await expect(second.hydrate([])).resolves.toEqual({ headRevision: 0 })
		expect(hydrate.mock.calls[0][0].requestId).not.toBe(`configured-id`)
		expect(hydrate.mock.calls[1][0].requestId).toBe(`configured-id`)
	} finally {
		vi.unstubAllGlobals()
	}
})

test(`pending residency subscriptions reject on disconnect and recover without leaking consumers`, async () => {
	const pair = socketPair(`first`)
	const transport = createMosaicDomainResidencySocketTransport(pair.client, {
		maxPendingRequests: 1,
	})
	const opening = transport.subscribe([], vi.fn())
	const distinct = [
		{ id: `distinct`, selection: { kind: `members` as const, addresses: [] } },
	]
	await expect(transport.subscribe(distinct, vi.fn())).rejects.toThrow(
		`queue is full`,
	)
	const disconnected = expect(opening).rejects.toThrow(
		`disconnected before acknowledgement`,
	)
	pair.disconnect()
	await disconnected
	pair.server.on(MOSAIC_DOMAIN_RESIDENCY_EVENTS.subscribe, (request) => {
		pair.server.emit(MOSAIC_DOMAIN_RESIDENCY_EVENTS.subscribeResult, {
			requestId: request.requestId,
			ok: true,
			value: null,
		})
	})
	pair.connect(`next`)
	const release = await transport.subscribe(distinct, vi.fn())
	release()
	transport[Symbol.dispose]()
	expect(pair.clientListenerCount(`connect`)).toBe(0)
})

test(`reports both subscription rejection and a failed unsubscribe`, async () => {
	const pair = socketPair()
	const send = pair.client.emit
	vi.spyOn(pair.client, `emit`).mockImplementation((event, input) => {
		if (event === MOSAIC_DOMAIN_RESIDENCY_EVENTS.unsubscribe)
			throw new Error(`full`)
		send(event, input)
	})
	pair.server.on(MOSAIC_DOMAIN_RESIDENCY_EVENTS.subscribe, (request) => {
		pair.server.emit(MOSAIC_DOMAIN_RESIDENCY_EVENTS.subscribeResult, {
			requestId: request.requestId,
			ok: false,
			reason: `denied`,
		})
	})
	const transport = createMosaicDomainResidencySocketTransport(pair.client)
	await expect(transport.subscribe([], vi.fn())).rejects.toMatchObject({
		errors: [expect.any(Error), expect.objectContaining({ message: `full` })],
	})
	transport[Symbol.dispose]()
	expect(pair.clientListenerCount(`connect`)).toBe(0)
})

test(`partial transfer metadata is bounded and decoding never exposes an incomplete checkpoint`, () => {
	const collect = vi.fn()
	const receiver = createHydrationReceiver(1024)
	const wire: unknown[] = []
	expect(
		createHydrationSender(1024, 2)({ unicode: `é🌱` }, (part) => {
			wire.push(part)
		}),
	).toBe(true)
	const first = wire[0] as Record<string, unknown>
	const last = wire.at(-1) as Record<string, unknown>
	for (const partial of [
		[wire[1]],
		[first, first],
		[first, { ...first, index: 1, bytes: 2048 }],
		[first, { ...first, index: 1, id: `` }],
		[{ ...first, data: `!` }],
		[{ ...first, bytes: 2, count: 2, data: `YWJj` }],
		[first, last],
		[
			{ ...first, index: 0, bytes: 3, count: 2, data: `YQ==` },
			{ ...first, index: 1, bytes: 3, count: 2, data: `Yg==` },
		],
		[
			{ ...first, index: 0, bytes: 2, count: 2, data: `YQ==` },
			{ ...first, index: 1, bytes: 2, count: 2, data: `Yg==` },
		],
	]) {
		const rejected = vi.fn()
		for (const part of [...partial, ...wire.slice(1)])
			receiver.read(part, collect, rejected)
		expect(rejected).toHaveBeenCalled()
		receiver.clear()
		expect(collect).not.toHaveBeenCalled()
	}
	for (const part of wire) receiver.read(part, collect)
	expect(collect).toHaveBeenCalledExactlyOnceWith({ unicode: `é🌱` })
	for (const [max, size] of [
		[0, 1],
		[1, 2],
		[2, 0],
	] as const) {
		expect(() => createHydrationSender(max, size)).toThrow(`limits`)
	}
	expect(() => createHydrationReceiver(0)).toThrow(`limits`)
	expect(createHydrationSender(8192, 1)(`a`.repeat(4096), collect)).toBe(false)
	expect(createHydrationSender(3)(`large`, collect)).toBe(false)
	expect(createHydrationSender(100, 50)(1, collect)).toBe(true)
	expect(collect).toHaveBeenLastCalledWith(1)
})

test(`unchunked hydration preserves legacy values and only fragments for a capable client`, async () => {
	const pair = socketPair()
	let nested: unknown = { known: true, optional: undefined }
	for (let i = 0; i < 40; i++) nested = { child: nested }
	const checkpoint = { headRevision: 2, members: [nested] }
	const authority = { hydrate: () => Promise.resolve(checkpoint) }
	const replies = vi.fn()
	pair.client.on(MOSAIC_DOMAIN_RESIDENCY_EVENTS.hydrateResult, replies)
	const stop = bindMosaicDomainResidencyServerSocket(
		authority as never,
		pair.server,
		undefined,
		{
			chunkBytes: 64,
		},
	)
	pair.client.emit(MOSAIC_DOMAIN_RESIDENCY_EVENTS.hydrate, {
		requestId: `legacy`,
		requests: [],
	})
	await vi.waitFor(() => {
		expect(replies).toHaveBeenCalledExactlyOnceWith({
			ok: true,
			requestId: `legacy`,
			value: checkpoint,
		})
	})
	stop()
	const plain = bindMosaicDomainResidencyServerSocket(
		authority as never,
		pair.server,
	)
	const transport = createMosaicDomainResidencySocketTransport(pair.client)
	await expect(transport.hydrate([])).resolves.toStrictEqual(checkpoint)
	transport[Symbol.dispose]()
	plain()
})

test(`a bounded receiving client rejects only its oversized checkpoint without waiting for the timeout`, async () => {
	const pair = socketPair()
	let members = [`x`.repeat(512)]
	const stop = bindMosaicDomainResidencyServerSocket(
		{ hydrate: () => Promise.resolve({ members }) } as never,
		pair.server,
		undefined,
		{ chunkBytes: 64 },
	)
	const transport = createMosaicDomainResidencySocketTransport(pair.client, {
		maxHydrationBytes: 200,
	})
	await expect(transport.hydrate([])).rejects.toThrow(
		`configured transfer budget`,
	)
	members = [`small`]
	await expect(transport.hydrate([])).resolves.toEqual({ members })
	transport[Symbol.dispose]()
	stop()
})

test(`native transport rejects an entire fragmented reply that would exceed its buffer and can retry`, async () => {
	class Wire extends EventTarget {
		public readyState = 1
		public bufferedAmount = 0
		public sent: string[] = []
		public peer?: Wire
		public send(data: string): void {
			this.sent.push(data)
			this.peer?.dispatchEvent(new MessageEvent(`message`, { data }))
		}
		public close(): void {
			this.readyState = 3
			this.dispatchEvent(new Event(`close`))
			if (this.peer) this.peer.readyState = 3
			this.peer?.dispatchEvent(new Event(`close`))
		}
	}
	const left = new Wire()
	const right = new Wire()
	left.peer = right
	right.peer = left
	const client = createWebSocketTransport(left, { sessionId: `client` })
	const server = createWebSocketTransport(right, {
		sessionId: `server`,
		maxMessageBytes: 512,
		maxBufferedBytes: 1_024,
	})
	let members = [`x`.repeat(800)]
	const errors = vi.fn()
	const stop = bindMosaicDomainResidencyServerSocket(
		{ hydrate: () => Promise.resolve({ members }) } as never,
		server,
		undefined,
		{ chunkBytes: 100, onError: errors },
	)
	const transport = createMosaicDomainResidencySocketTransport(client)
	await expect(transport.hydrate([])).rejects.toThrow(`transport buffer budget`)
	expect(right.sent).toHaveLength(1)
	expect(JSON.parse(right.sent[0]).args[0]).toMatchObject({ ok: false })
	members = [`x`.repeat(100)]
	await expect(transport.hydrate([])).resolves.toEqual({ members })
	const retried = right.sent.slice(1)
	expect(retried.length).toBeGreaterThan(1)
	expect(JSON.parse(retried[0]).args[0]).toMatchObject({
		index: 0,
		count: retried.length,
	})
	right.bufferedAmount = 1024
	await expect(transport.hydrate([])).rejects.toThrow(`disconnected`)
	expect(errors).toHaveBeenCalledWith(expect.any(Error))
	expect(server.id).toBeUndefined()
	transport[Symbol.dispose]()
	stop()
	client.dispose()
	server.dispose()
})

test(`a fragment with a different request identity rejects the affected transfer`, () => {
	const sender = createHydrationSender(1024, 4)
	const receiver = createHydrationReceiver(1024)
	const frames: unknown[] = []
	const delivered = vi.fn()
	const rejected = vi.fn()
	const correlation = { kind: `residency` as const, requestId: `first` }
	expect(
		sender(
			{ requestId: `first`, value: `text` },
			(frame) => {
				frames.push(frame)
			},
			{
				correlation,
			},
		),
	).toBe(true)
	const [head, next, ...tail] = frames as Record<string, unknown>[]
	expect(head[`transfer`]).toBe(REALTIME_HYDRATION_CHUNKS)
	for (const frame of [
		head,
		{ ...next, correlation: { ...correlation, requestId: `other` } },
		...tail,
	]) {
		receiver.read(frame, delivered, rejected)
	}
	expect(delivered).not.toHaveBeenCalled()
	expect(rejected).toHaveBeenCalledExactlyOnceWith({
		code: `invalid`,
		correlation,
	})
})

test(`a custom socket throwing after a fragment settles the request and permits a retry`, async () => {
	const pair = socketPair()
	const failure = new Error(`socket writer failed`)
	const observed = vi.fn(() => {
		throw new Error(`diagnostics unavailable`)
	})
	const original = pair.server.emit.bind(pair.server)
	let shouldThrow = true
	pair.server.emit = (event, payload) => {
		if (shouldThrow && payload.index === 1) {
			shouldThrow = false
			throw failure
		}
		original(event, payload)
	}
	const checkpoint = { members: [`x`.repeat(160)] }
	const stop = bindMosaicDomainResidencyServerSocket(
		{ hydrate: () => Promise.resolve(checkpoint) } as never,
		pair.server,
		undefined,
		{ chunkBytes: 100, onError: observed },
	)
	const transport = createMosaicDomainResidencySocketTransport(pair.client)
	await expect(transport.hydrate([])).rejects.toThrow(
		`could not deliver the response`,
	)
	expect(observed).toHaveBeenCalledWith(failure)
	await expect(transport.hydrate([])).resolves.toEqual(checkpoint)
	transport[Symbol.dispose]()
	stop()
})

test(`an explicit residency limit still applies to an unfragmented response from an older socket`, async () => {
	const pair = socketPair()
	const checkpoint = { members: [`x`.repeat(500)] }
	const stop = bindMosaicDomainResidencyServerSocket(
		{ hydrate: () => Promise.resolve(checkpoint) } as never,
		pair.server,
	)
	const transport = createMosaicDomainResidencySocketTransport(pair.client, {
		maxHydrationBytes: 200,
	})
	await expect(transport.hydrate([])).rejects.toThrow(
		`configured transfer budget`,
	)
	transport[Symbol.dispose]()
	stop()
})

test(`a complete fragment stream cannot settle a different request through its body`, () => {
	const sender = createHydrationSender(1024, 15)
	const receiver = createHydrationReceiver(1024)
	const frames: unknown[] = []
	const delivered = vi.fn()
	const rejected = vi.fn()
	const correlation = { kind: `residency` as const, requestId: `expected` }
	expect(
		sender(
			{ requestId: `different`, value: `text` },
			(frame) => {
				frames.push(frame)
			},
			{ correlation },
		),
	).toBe(true)
	for (const frame of frames) receiver.read(frame, delivered, rejected)
	expect(delivered).not.toHaveBeenCalled()
	expect(rejected).toHaveBeenCalledExactlyOnceWith({
		code: `invalid`,
		correlation,
	})
})

test(`failed checkpoint delivery unbinds even when socket and authority cleanup fail`, async () => {
	const pair = socketPair()
	const sendError = new Error(`socket writer failed`)
	const closeError = new Error(`socket close failed`)
	const disposeError = new Error(`authority dispose failed`)
	const hydrate = vi.fn(() => Promise.reject(new Error(`checkpoint failed`)))
	const dispose = vi.fn(() => {
		throw disposeError
	})
	const diagnostics = vi.fn()
	const server = Object.assign(pair.server, {
		emit() {
			throw sendError
		},
		dispose() {
			throw closeError
		},
	})
	const stop = bindMosaicDomainResidencyServerSocket(
		{ hydrate, dispose } as never,
		server,
		undefined,
		{ onError: diagnostics },
	)
	const request = { requestId: `checkpoint`, requests: [] }
	pair.client.emit(MOSAIC_DOMAIN_RESIDENCY_EVENTS.hydrate, request)
	await vi.waitFor(() => {
		expect(diagnostics.mock.calls).toEqual([
			[sendError],
			[closeError],
			[disposeError],
		])
	})
	pair.client.emit(MOSAIC_DOMAIN_RESIDENCY_EVENTS.hydrate, request)
	expect(hydrate).toHaveBeenCalledOnce()
	expect(dispose).toHaveBeenCalledOnce()
	expect(() => {
		stop()
	}).not.toThrow()
})

test(`a non-serializable checkpoint sends no fragments and permits a later transfer`, () => {
	const send = vi.fn()
	const transfer = createHydrationSender(1_024, 5)
	const cyclic = { next: {} }
	cyclic.next = cyclic
	expect(transfer(cyclic, send)).toBe(false)
	expect(send).not.toHaveBeenCalled()
	expect(transfer({ next: `ready` }, send)).toBe(true)
	expect(send).toHaveBeenCalledWith(expect.objectContaining({ index: 0 }))
})
