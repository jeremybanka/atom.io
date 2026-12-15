import { once } from "node:events"
import { createServer, type Server } from "node:http"

import { Silo } from "atom.io"
import { afterEach, expect, it, vi } from "vitest"
import { WebSocket } from "ws"

import {
	attachDevtoolsWebSocket,
	bindDevtoolsSockets,
	DEVTOOLS_ENDPOINT,
	type DevtoolsWebSocketOptions,
	MAX_COMMAND_BYTES,
} from "../src/devtools-websocket.ts"
import type { RemoteStoreUpdate } from "../src/remote-protocol.ts"
import { readRemoteStore, recordRemoteStore } from "../src/remote-read.ts"
import * as remoteStore from "../src/remote-store.ts"
import { serveRemoteViewer } from "../src/remote-viewer.ts"
import {
	decodeStandaloneFrame,
	DEVTOOLS_SOCKET_PROTOCOL,
	encodeStandaloneFrame,
} from "../src/standalone-wire.ts"

const token = `synthetic-test-token`
const cleanup: (() => void | Promise<void>)[] = []

afterEach(async () => {
	for (const close of cleanup.splice(0).reverse()) await close()
	vi.unstubAllEnvs()
	vi.restoreAllMocks()
})

async function listen(server: Server, detach: () => void) {
	server.listen(0, `127.0.0.1`)
	await once(server, `listening`)
	cleanup.push(
		() =>
			new Promise<void>((close) => {
				detach()
				server.close(() => {
					close()
				})
			}),
	)
	const address = server.address()
	if (!address || typeof address === `string`)
		throw new Error(`Expected a TCP listener`)
	return new URL(`http://127.0.0.1:` + address.port)
}

async function target(
	options: Partial<DevtoolsWebSocketOptions> = {},
	isProduction = false,
) {
	const silo = new Silo({ name: `Target`, lifespan: `ephemeral`, isProduction })
	const countAtom = silo.atom<number>({ key: `count`, default: 1 })
	silo.getState(countAtom)
	const server = createServer()
	const detach = attachDevtoolsWebSocket(server, silo, { token, ...options })
	return { url: await listen(server, detach), silo, countAtom, detach, server }
}

function open(
	url: URL,
	options?: WebSocket.ClientOptions,
	protocol = DEVTOOLS_SOCKET_PROTOCOL,
) {
	const socket = new WebSocket(url, protocol, options)
	socket.on(`error`, () => {})
	cleanup.push(() => {
		socket.terminate()
	})
	return socket
}

async function receive(socket: WebSocket) {
	const [data] = (await once(socket, `message`)) as [Buffer]
	return decodeStandaloneFrame(data.toString())
}

it(`authenticates the target and relays an edit to its production Silo`, async () => {
	const { url, silo, countAtom } = await target(
		{ productionAccess: `control` },
		true,
	)
	await expect(serveRemoteViewer(url.href, `wrong-token`, 0)).rejects.toThrow(
		/403/,
	)
	const viewer = await serveRemoteViewer(url.href, token, 0)
	cleanup.push(viewer.close)
	const page = await fetch(viewer.url)
	expect(await page.text()).toContain(`data-atom-io-devtools-page`)
	expect((await fetch(new URL(`events`, viewer.url))).status).toBe(404)
	const relay = new URL(`socket`, viewer.url)
	const origin = viewer.url.origin
	for (const options of [
		{ origin: `https://unrelated.test` },
		{ origin, headers: { Host: `unrelated.test` } },
	]) {
		await expect(once(open(relay, options), `open`)).rejects.toThrow(/403/)
	}
	const socket = open(relay, { origin })
	const snapshot = await receive(socket)
	expect(snapshot).toMatchObject({ type: `store`, snapshot: { control: true } })
	socket.send(
		JSON.stringify({ type: `edit`, key: countAtom.key, revision: 0, value: 9 }),
	)
	expect(await receive(socket)).toMatchObject({
		type: `store-update`,
		sequence: 1,
	})
	expect(silo.getState(countAtom)).toBe(9)
	socket.send(
		JSON.stringify({ type: `observe`, key: countAtom.key, observed: true }),
	)
	expect(await receive(socket)).toMatchObject({
		type: `store-update`,
		update: {
			ecology: { nodes: { upsert: [{ key: countAtom.key, observerCount: 1 }] } },
		},
	})
	const disconnected = once(socket, `close`)
	await viewer.close()
	await disconnected
	await vi.waitFor(() => {
		expect(silo.store.observation).toBeUndefined()
	})
})

it(`reads a store once and leaves no observer on the target`, async () => {
	const { url, silo, countAtom } = await target()
	silo.timeline({ key: `history`, scope: [countAtom] })
	const incrementTransaction = silo.transaction<() => void>({
		key: `increment`,
		do: ({ set }) => {
			set(countAtom, 2)
		},
	})
	// A timeline's copy of a transaction outcome carries a symbol-keyed group.
	silo.runTransaction(incrementTransaction)()
	const store = await readRemoteStore(url.href, token)
	expect(store.states).toMatchObject([
		{ token: { key: `count` }, cache: { status: `value`, value: 2 } },
	])
	expect(store.timelines[0].history).toMatchObject([
		{ type: `transaction_outcome`, timelineOutcomeSequence: expect.any(Number) },
	])
	await vi.waitFor(() => {
		expect(silo.store.observation).toBeUndefined()
	})
	expect(silo.getState(countAtom)).toBe(2)
	await expect(readRemoteStore(url.href, `wrong-token`)).rejects.toThrow(
		/connection to the Devtools target failed.*403/,
	)
})

it(`reports a target that sends no readable store`, async () => {
	const replies: ((socket: WebSocket) => void)[] = [
		(socket) => {
			socket.close()
		},
		(socket) => {
			socket.send(encodeStandaloneFrame({ type: `close` }))
		},
		(socket) => {
			socket.send(`["not a frame"`)
		},
		(socket) => {
			socket.send(Buffer.from(`{}`))
		},
		(socket) => {
			socket.send(JSON.stringify([{ type: 1, version: 2 }, `store`, 2]))
		},
		() => {},
	]
	const server = createServer()
	const detach = bindDevtoolsSockets(
		server,
		`/debug`,
		() => true,
		(socket) => {
			replies.shift()!(socket)
		},
	)
	const address = new URL(`/debug`, await listen(server, detach)).href
	await expect(readRemoteStore(address, token)).rejects.toThrow(
		/closed the connection before sending its store/,
	)
	for (let unreadable = 0; unreadable < 4; unreadable++)
		await expect(readRemoteStore(address, token)).rejects.toThrow(
			/sent a store this CLI cannot read/,
		)
	await expect(readRemoteStore(address, token, 20)).rejects.toThrow(/Timed out/)
	expect(replies).toHaveLength(0)
})

it(`records a store's updates until its time is up or the target leaves`, async () => {
	const { url, silo, countAtom, detach } = await target()
	const incrementTransaction = silo.transaction<() => void>({
		key: `increment`,
		do: ({ set }) => {
			set(countAtom, (count) => count + 1)
		},
	})
	const recording = await recordRemoteStore(url.href, token, 250, () => {
		void (async () => {
			for (let run = 0; run < 7; run++) {
				silo.runTransaction(incrementTransaction)()
				await new Promise((resolve) => setImmediate(resolve))
			}
		})()
	})
	expect(recording).toMatchObject({ ended: `duration`, updates: 7 })
	expect(recording.elapsed).toBeGreaterThanOrEqual(240)
	expect(recording.before.states).toMatchObject([
		{ token: { key: `count` }, cache: { value: 1 } },
	])
	expect(recording.after.states).toMatchObject([
		{ token: { key: `count` }, cache: { value: 8 }, revision: 7 },
	])
	expect(recording.outcomes).toHaveLength(7)
	expect(recording.outcomes[6]).toMatchObject({
		token: { key: `increment` },
		subEvents: [{ update: { oldValue: 7, newValue: 8 } }],
	})
	const trail = recording.trails.get(`count`)!
	expect(trail.frames).toBe(7)
	expect(trail.recent.map(({ cache }) => cache)).toMatchObject(
		[4, 5, 6, 7, 8].map((value) => ({ value })),
	)
	// Recording recorded the transaction's writes, which a later read can show.
	expect(recording.after.ecology.operations?.records).toMatchObject([
		{ key: `increment`, targets: [{ kind: `state`, key: `count` }] },
	])
	await vi.waitFor(() => {
		expect(silo.store.observation).toBeUndefined()
	})
	expect(silo.getState(countAtom)).toBe(8)

	const quiet = await recordRemoteStore(url.href, token, 20)
	expect(quiet).toMatchObject({ ended: `duration`, updates: 0, outcomes: [] })
	const stopped = await recordRemoteStore(url.href, token, 60_000, (stop) => {
		stop()
	})
	expect(stopped.ended).toBe(`stopped`)
	const left = await recordRemoteStore(url.href, token, 60_000, detach)
	expect(left.ended).toBe(`closed`)
})

it(`follows every part of an update and rejects one it cannot place`, async () => {
	const { url, silo, countAtom } = await target()
	silo.timeline({ key: `history`, scope: [countAtom] })
	silo.transaction<() => void>({ key: `increment`, do: () => {} })
	const snapshot = await readRemoteStore(url.href, token)
	const [count] = snapshot.states
	const [history] = snapshot.timelines
	const [increment] = snapshot.transactions
	const outcome = {
		type: `transaction_outcome`,
		token: increment.token,
		id: `outcome`,
		timestamp: 0,
		params: [],
		output: undefined,
		subEvents: [],
	} satisfies RemoteStoreUpdate[`transactions`][number][`history`][`append`][number]
	const none = { start: 0, length: 0, append: [] }
	const updates: RemoteStoreUpdate[] = [
		{
			states: [{ ...count, cache: { status: `value`, value: 5 }, revision: 1 }],
			removedStates: [],
			timelines: [
				{ ...history, at: 0, history: none },
				{ ...history, token: { key: `later`, type: `timeline` }, history: none },
			],
			removedTimelines: [],
			transactions: [
				{ token: increment.token, history: { ...none, append: [outcome] } },
				{
					token: { key: `fresh`, type: `transaction` },
					history: { ...none, append: [outcome] },
				},
			],
			ecology: { nodes: { upsert: [], remove: [`count`] } },
		},
		{
			states: [],
			removedStates: [`count`],
			timelines: [],
			removedTimelines: [`history`],
			transactions: [
				{ token: increment.token, history: { start: 0, length: 1, append: [] } },
			],
		},
	]
	const store = encodeStandaloneFrame({ type: `store`, version: 1, snapshot })
	const update = (sequence: number) =>
		encodeStandaloneFrame({
			type: `store-update`,
			sequence,
			update: updates[sequence - 1],
		})
	const replies: ((socket: WebSocket) => void)[] = [
		(socket) => {
			socket.send(store)
			socket.send(update(1))
			socket.send(encodeStandaloneFrame({ type: `edit-error`, message: `No` }))
			socket.send(update(2))
			socket.send(encodeStandaloneFrame({ type: `close` }))
		},
		(socket) => {
			socket.send(store)
			socket.send(update(2))
		},
		(socket) => {
			socket.send(store)
			socket.send(`["not a frame"`)
		},
		() => {},
	]
	const server = createServer()
	const detach = bindDevtoolsSockets(
		server,
		`/debug`,
		() => true,
		(socket) => {
			replies.shift()!(socket)
		},
	)
	const address = new URL(`/debug`, await listen(server, detach)).href
	const recording = await recordRemoteStore(address, token, 60_000)
	expect(recording).toMatchObject({ ended: `closed`, updates: 2 })
	expect(recording.after).toMatchObject({
		states: [],
		timelines: [{ token: { key: `later` }, history: [] }],
		transactions: [
			{ token: { key: `increment` }, history: [outcome] },
			{ token: { key: `fresh` }, history: [outcome] },
		],
	})
	expect(recording.after.ecology.nodes).toEqual([])
	expect(recording.outcomes).toEqual([outcome, outcome])
	for (let unreadable = 0; unreadable < 2; unreadable++)
		await expect(recordRemoteStore(address, token, 60_000)).rejects.toThrow(
			/sent an update this CLI cannot read/,
		)
	await expect(
		recordRemoteStore(address, token, 60_000, undefined, 20),
	).rejects.toThrow(/Timed out/)
	expect(replies).toHaveLength(0)
})

it(`validates remote addresses and requires an explicit production grant`, async () => {
	for (const [url, secret, diagnostic] of [
		[`./server.ts`, token, /HTTP\(S\) or WebSocket/],
		[`ftp://example.test`, token, /HTTP\(S\) or WebSocket/],
		[`https://operator@example.test`, token, /without credentials/],
		[`wss://example.test?token=secret`, token, /without credentials/],
		[`wss://example.test/#fragment`, token, /without credentials/],
		[`http://example.test`, token, /outside loopback/],
		[`ws://127.0.0.1`, undefined, /ATOM_IO_DEVTOOLS_TOKEN/],
		[`ws://127.0.0.1`, `with spaces`, /ATOM_IO_DEVTOOLS_TOKEN/],
	] as const) {
		await expect(serveRemoteViewer(url, secret, 0)).rejects.toThrow(diagnostic)
	}
	const server = createServer()
	const production = new Silo({
		name: `Production`,
		lifespan: `ephemeral`,
		isProduction: true,
	})
	expect(() => attachDevtoolsWebSocket(server, production, { token })).toThrow(
		/explicit control/,
	)
	const dev = new Silo({
		name: `Development`,
		lifespan: `ephemeral`,
		isProduction: false,
	})
	expect(() =>
		attachDevtoolsWebSocket(server, dev, { token, path: `relative` }),
	).toThrow(/absolute/)
	vi.stubEnv(`NODE_ENV`, `production`)
	expect(() => attachDevtoolsWebSocket(server, dev, { token })).toThrow(
		/explicit control/,
	)
})

it(`keeps relaying updates after a large snapshot with an unsupported value`, async () => {
	const { url, silo, countAtom } = await target()
	const large = `x`.repeat(16 * 1024 * 1024)
	const largeAtom = silo.atom<string>({ key: `large`, default: large })
	const opaqueAtom = silo.atom<unknown>({
		key: `opaque`,
		default: JSON.parse(`{"nested":{"__proto__":{}}}`),
	})
	silo.getState(largeAtom)
	silo.getState(opaqueAtom)

	const viewer = await serveRemoteViewer(url.href, token, 0)
	cleanup.push(viewer.close)
	const socket = open(new URL(`socket`, viewer.url), {
		origin: viewer.url.origin,
	})
	const snapshot = await receive(socket)
	if (snapshot.type !== `store`) throw new Error(`Expected an initial snapshot`)
	const cached = snapshot.snapshot.states.find(
		(state) => state.token.key === largeAtom.key,
	)?.cache
	if (cached?.status !== `value`)
		throw new Error(`Expected the large cached value`)
	expect(cached.value).toHaveLength(large.length)
	expect(
		snapshot.snapshot.states.find((state) => state.token.key === opaqueAtom.key)
			?.cache,
	).toMatchObject({ status: `value`, value: expect.any(Error) })

	const updated = receive(socket)
	silo.setState(countAtom, 2)
	expect(await updated).toMatchObject({ type: `store-update`, sequence: 1 })
})

it(`keeps upgrades private and rejects invalid command frames`, async () => {
	const { url, silo, detach, server } = await target({ path: `/debug` })
	const endpoint = new URL(`/debug`, url)
	const authorization = { headers: { authorization: `Bearer ` + token } }
	await expect(once(open(endpoint), `open`)).rejects.toThrow(/403/)
	await expect(
		once(open(endpoint, authorization, `other`), `open`),
	).rejects.toThrow(/403/)
	await expect(
		once(open(new URL(DEVTOOLS_ENDPOINT, url), authorization), `open`),
	).rejects.toThrow()
	server.on(`upgrade`, (request, socket) => {
		if (request.url === `/other`)
			socket.end(`HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n`)
	})
	await expect(once(open(new URL(`/other`, url)), `open`)).rejects.toThrow(/404/)
	for (const invalid of [
		`{`,
		`{"type":"timeline","key":"count","action":"run"}`,
		Buffer.from(`{}`),
	]) {
		const socket = open(endpoint, authorization)
		expect(await receive(socket)).toMatchObject({ type: `store` })
		const closed = once(socket, `close`)
		socket.send(invalid)
		expect((await closed)[0]).toBe(1008)
	}
	const oversized = open(endpoint, authorization)
	await receive(oversized)
	const rejected = once(oversized, `close`)
	oversized.send(`x`.repeat(MAX_COMMAND_BYTES + 1))
	await rejected

	vi.spyOn(remoteStore, `exposeWholeStore`).mockImplementationOnce(() => {
		throw new Error(`Could not publish the initial store`)
	})
	await once(open(endpoint, authorization), `close`)
	const socket = open(endpoint, authorization)
	await receive(socket)
	const closed = once(socket, `close`)
	detach()
	await closed
	expect(silo.store.observation).toBeUndefined()
})

it(`closes both sides of the relay on a non-text frame`, async () => {
	const connections: WebSocket[] = []
	const server = createServer()
	const detach = bindDevtoolsSockets(
		server,
		`/debug`,
		() => true,
		(socket) => {
			connections.push(socket)
		},
	)
	const address = await listen(server, detach)
	const viewer = await serveRemoteViewer(
		new URL(`/debug`, address).href,
		token,
		0,
	)
	cleanup.push(viewer.close)
	const relay = new URL(`socket`, viewer.url)
	for (const direction of [`target`, `browser`]) {
		const previous = connections.length
		const socket = open(relay, { origin: viewer.url.origin })
		await once(socket, `open`)
		await vi.waitFor(() => {
			expect(connections).toHaveLength(previous + 1)
		})
		const upstream = connections.at(-1)!
		const disconnected = [once(socket, `close`), once(upstream, `close`)]
		const sender = direction === `target` ? upstream : socket
		sender.send(Buffer.from(`{}`))
		await Promise.all(disconnected)
	}
})
