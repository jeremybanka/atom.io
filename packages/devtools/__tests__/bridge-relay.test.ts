import { once } from "node:events"
import { createServer } from "node:http"

import { atom, getState, setState, Silo } from "atom.io"
import { clearStore, IMPLICIT } from "atom.io/internal"
import { afterEach, expect, it, vi } from "vitest"
import { WebSocket } from "ws"

import { connectDevtoolsBridge } from "../src/bridge.ts"
import {
	decodeBridgeFrame,
	DEVTOOLS_BRIDGE_PROTOCOL,
	encodeBridgeFrame,
} from "../src/bridge-protocol.ts"
import { attachDevtoolsRelay } from "../src/devtools-relay.ts"
import {
	DEVTOOLS_ENDPOINT,
	MAX_COMMAND_BYTES,
} from "../src/devtools-websocket.ts"
import {
	listRelayStores,
	readRemoteStore,
	recordRemoteStore,
} from "../src/remote-read.ts"
import * as remoteStore from "../src/remote-store.ts"
import {
	decodeStandaloneFrame,
	DEVTOOLS_SOCKET_PROTOCOL,
} from "../src/standalone-wire.ts"

const token = `synthetic-client-token`
const pageToken = `synthetic-page-token`
const cleanup: (() => unknown)[] = []

afterEach(async () => {
	for (const close of cleanup.splice(0).reverse()) await close()
	clearStore(IMPLICIT.STORE)
	vi.unstubAllGlobals()
	vi.restoreAllMocks()
	vi.useRealTimers()
})

async function relay(path?: string) {
	const server = createServer()
	const detach = attachDevtoolsRelay(server, {
		token,
		pageToken,
		...(path && { path }),
	})
	server.listen(0, `127.0.0.1`)
	await once(server, `listening`)
	cleanup.push(
		() =>
			new Promise<void>((done) => {
				detach()
				server.close(() => {
					done()
				})
			}),
	)
	const { port } = server.address() as { port: number }
	const origin = `http://127.0.0.1:${port}`
	const base = origin + (path ?? DEVTOOLS_ENDPOINT)
	return {
		origin,
		base,
		page: `${base}/page?token=${pageToken}`.replace(`http`, `ws`),
		detach,
		server,
	}
}

/** Give the bridge a browser's WebSocket, which names the page's origin itself. */
function browser(origin: string, page?: { id?: string | null; title?: string }) {
	const sockets: WebSocket[] = []
	vi.stubGlobal(
		`WebSocket`,
		class extends WebSocket {
			public constructor(url: URL | string, protocol: string) {
				super(url, protocol, { origin })
				sockets.push(this)
			}
		},
	)
	const storage = new Map<string, string>()
	if (page) {
		if (page.id) storage.set(`atom.io devtools bridge`, page.id)
		vi.stubGlobal(`sessionStorage`, {
			getItem: (key: string) => storage.get(key) ?? null,
			setItem: (key: string, value: string) => storage.set(key, value),
		})
		vi.stubGlobal(`location`, { href: origin + `/app` })
		vi.stubGlobal(`document`, { title: page.title })
	}
	return { sockets, storage }
}

function connect(options: Parameters<typeof connectDevtoolsBridge>[0]) {
	const disconnect = connectDevtoolsBridge(options)
	cleanup.push(disconnect)
	return disconnect
}

function client(
	url: string,
	bearer = token,
	protocol = DEVTOOLS_SOCKET_PROTOCOL,
) {
	const socket = new WebSocket(url.replace(`http`, `ws`), protocol, {
		headers: { authorization: `Bearer ` + bearer },
	})
	socket.on(`error`, () => {})
	cleanup.push(() => {
		socket.terminate()
	})
	return socket
}

async function closed(socket: WebSocket) {
	const [code, reason] = (await once(socket, `close`)) as [number, Buffer]
	return { code, reason: reason.toString() }
}

it(`reads, records, and controls a page's store through the relay`, async () => {
	const { origin, base, page } = await relay()
	expect(await listRelayStores(base, token)).toEqual([])
	await expect(readRemoteStore(base, token)).rejects.toThrow(
		/No browser store is connected\. Open the app/,
	)

	const { storage } = browser(origin, { title: `App` })
	const countAtom = atom<number>({ key: `count`, default: 1 })
	getState(countAtom)
	connect({ url: page })
	await vi.waitFor(async () => {
		expect(await listRelayStores(base, token)).toEqual([
			{
				id: expect.stringMatching(/^[0-9a-f]{6}$/),
				url: origin + `/app`,
				title: `App`,
				connectedAt: expect.any(Number),
			},
		])
	})
	const [{ id }] = await listRelayStores(base, token)
	expect(storage.get(`atom.io devtools bridge`)).toBe(id)

	const store = await readRemoteStore(base, token)
	expect(store).toMatchObject({
		control: false,
		states: [{ token: { key: `count` }, cache: { status: `value`, value: 1 } }],
	})
	expect(
		(await readRemoteStore(`${base}/stores/${id}`, token)).states,
	).toHaveLength(1)
	await expect(readRemoteStore(`${base}/stores/missing`, token)).rejects.toThrow(
		/No browser store has that id/,
	)
	await vi.waitFor(() => {
		expect(IMPLICIT.STORE.observation).toBeUndefined()
	})

	const recording = await recordRemoteStore(base, token, 5_000, (stop) => {
		setState(countAtom, 2)
		setTimeout(stop, 100)
	})
	expect(recording).toMatchObject({ updates: 1, ended: `stopped` })
	expect(recording.after.states).toMatchObject([
		{ cache: { status: `value`, value: 2 } },
	])
})

it(`lets a client with control edit and rewind the page's store`, async () => {
	const { origin, base, page } = await relay(`/debug/relay`)
	browser(origin)
	const silo = new Silo({
		name: `Page`,
		lifespan: `ephemeral`,
		isProduction: false,
	})
	const countAtom = silo.atom<number>({ key: `count`, default: 1 })
	silo.timeline({ key: `history`, scope: [countAtom] })
	silo.getState(countAtom)
	silo.atom<number>({ key: `unread`, default: 7 })
	connect({ url: page, store: silo.store, access: `control` })
	await vi.waitFor(async () => {
		expect(await listRelayStores(base, token)).toMatchObject([
			{ url: ``, title: `` },
		])
	})

	const socket = client(base)
	const frames: ReturnType<typeof decodeStandaloneFrame>[] = []
	socket.on(`message`, (data: Buffer) => {
		frames.push(decodeStandaloneFrame(data.toString()))
	})
	await vi.waitFor(() => {
		expect(frames).toMatchObject([
			{ type: `store`, snapshot: { control: true } },
		])
	})
	socket.send(JSON.stringify({ type: `generate`, key: `unread` }))
	await vi.waitFor(() => {
		expect(silo.store.valueMap.get(`unread`)).toBe(7)
		expect(frames).toHaveLength(2)
	})
	// An edit or a rewind names the revision it was made against.
	const revision = () => {
		const frame = frames.at(-1)!
		if (frame.type === `store`) return frame.snapshot.timelines[0].revision
		if (frame.type === `store-update`) return frame.update.timelines[0].revision
		throw new Error(`Expected a store frame`)
	}
	socket.send(
		JSON.stringify({ type: `edit`, key: `count`, revision: 0, value: 5 }),
	)
	await vi.waitFor(() => {
		expect(silo.getState(countAtom)).toBe(5)
		expect(frames).toHaveLength(3)
	})
	for (const [action, value] of [
		[`undo`, 1],
		[`redo`, 5],
	] as const) {
		const sent = frames.length
		socket.send(
			JSON.stringify({
				type: `timeline`,
				key: `history`,
				revision: revision(),
				action,
			}),
		)
		await vi.waitFor(() => {
			expect(silo.getState(countAtom)).toBe(value)
			expect(frames.length).toBeGreaterThan(sent)
		})
	}
	expect(silo.store.observation).toBeDefined()

	// The page ends a channel when its client says it is done.
	socket.send(JSON.stringify({ type: `close` }))
	expect(await closed(socket)).toMatchObject({ code: 1005 })
	expect(silo.store.observation).toBeUndefined()

	const invalid = client(base)
	await once(invalid, `message`)
	invalid.send(JSON.stringify({ type: `unknown` }))
	expect(await closed(invalid)).toMatchObject({ code: 1008 })
	const binary = client(base)
	await once(binary, `message`)
	binary.send(Buffer.from(`{}`), { binary: true })
	expect(await closed(binary)).toMatchObject({ code: 1008 })
	const oversized = client(base)
	await once(oversized, `message`)
	oversized.send(`x`.repeat(MAX_COMMAND_BYTES + 1))
	expect(await closed(oversized)).toMatchObject({ code: 1009 })
	await vi.waitFor(() => {
		expect(silo.store.observation).toBeUndefined()
	})
})

it(`asks which store to use when several pages are connected`, async () => {
	const { origin, base, page } = await relay()
	const { sockets } = browser(origin, { id: `tab1`, title: `` })
	const first = new Silo({
		name: `First`,
		lifespan: `ephemeral`,
		isProduction: false,
	})
	first.getState(first.atom<string>({ key: `first`, default: `a` }))
	const second = new Silo({
		name: `Second`,
		lifespan: `ephemeral`,
		isProduction: false,
	})
	second.getState(second.atom<string>({ key: `second`, default: `b` }))
	connect({ url: page, store: first.store })
	// A duplicated tab starts with its original's id, and is given one of its own.
	const leave = connect({ url: page, store: second.store })
	await vi.waitFor(async () => {
		expect(await listRelayStores(base, token)).toHaveLength(2)
	})
	const stores = await listRelayStores(base, token)
	expect(stores[0].id).toBe(`tab1`)
	expect(stores[1].id).toMatch(/^[0-9a-f]{6}$/)
	await expect(readRemoteStore(base, token)).rejects.toThrow(
		/2 browser stores are connected.*--store/,
	)
	expect(await closed(client(base))).toMatchObject({ code: 4409 })
	expect(
		await readRemoteStore(`${base}/stores/${stores[1].id}`, token),
	).toMatchObject({ states: [{ token: { key: `second` } }] })

	// A client loses its store when the page leaves, and the relay forgets the page.
	const watching = client(`${base}/stores/${stores[1].id}`)
	await once(watching, `message`)
	leave()
	expect(await closed(watching)).toMatchObject({ code: 1006 })
	await vi.waitFor(async () => {
		expect(await listRelayStores(base, token)).toHaveLength(1)
	})
	expect(await readRemoteStore(base, token)).toMatchObject({
		states: [{ token: { key: `first` } }],
	})
	expect(sockets).toHaveLength(2)
})

it(`reconnects a page that loses the relay, until it is disconnected`, async () => {
	const { origin, base, page } = await relay()
	const { sockets } = browser(origin, { id: null })
	const silo = new Silo({
		name: `Page`,
		lifespan: `ephemeral`,
		isProduction: false,
	})
	const disconnect = connect({ url: page, store: silo.store })
	await vi.waitFor(async () => {
		expect(await listRelayStores(base, token)).toHaveLength(1)
	})
	const watching = client(base)
	await once(watching, `message`)
	expect(silo.store.observation).toBeDefined()
	sockets[0].terminate()
	await vi.waitFor(() => {
		expect(silo.store.observation).toBeUndefined()
	})
	await vi.waitFor(
		() => {
			expect(sockets).toHaveLength(2)
		},
		{ timeout: 3_000 },
	)
	await vi.waitFor(async () => {
		expect(await listRelayStores(base, token)).toHaveLength(1)
	})

	// A page that is told to stop while it waits to reconnect does not try again.
	sockets[1].terminate()
	await once(sockets[1], `close`)
	disconnect()
	await new Promise((resolve) => setTimeout(resolve, 1_100))
	expect(sockets).toHaveLength(2)

	// Nor does one that is told to stop while it is connected.
	const stop = connect({ url: page, store: silo.store })
	await vi.waitFor(async () => {
		expect(await listRelayStores(base, token)).toHaveLength(1)
	})
	stop()
	await once(sockets[2], `close`)
	await new Promise((resolve) => setTimeout(resolve, 1_100))
	expect(sockets).toHaveLength(3)
})

it(`refuses a production store and a page whose store cannot be exposed`, async () => {
	const { origin, base, page } = await relay()
	browser(origin)
	const production = new Silo({
		name: `Production`,
		lifespan: `ephemeral`,
		isProduction: true,
	})
	expect(() =>
		connectDevtoolsBridge({ url: page, store: production.store }),
	).toThrow(/production store/)

	const silo = new Silo({
		name: `Page`,
		lifespan: `ephemeral`,
		isProduction: false,
	})
	connect({ url: page, store: silo.store })
	await vi.waitFor(async () => {
		expect(await listRelayStores(base, token)).toHaveLength(1)
	})
	vi.spyOn(remoteStore, `exposeWholeStore`).mockImplementationOnce(() => {
		throw new Error(`The store cannot be exposed`)
	})
	expect(await closed(client(base))).toMatchObject({ code: 1005 })
})

it(`admits only its own pages and authorized clients`, async () => {
	const { origin, base, page, server, detach } = await relay()
	const dial = (
		url: string,
		options: WebSocket.ClientOptions,
		protocol = DEVTOOLS_BRIDGE_PROTOCOL,
	) => {
		const socket = new WebSocket(url, protocol, options)
		cleanup.push(() => {
			socket.terminate()
		})
		return socket
	}
	for (const [url, options, protocol] of [
		[page, {}],
		[page, { origin: `https://unrelated.test` }],
		[page.replace(pageToken, `wrong`), { origin }],
		[page.replace(`?token=${pageToken}`, ``), { origin }],
		[page, { origin }, DEVTOOLS_SOCKET_PROTOCOL],
	] as const)
		await expect(once(dial(url, options, protocol), `open`)).rejects.toThrow(
			/403/,
		)
	await expect(once(client(base, `wrong-token`), `open`)).rejects.toThrow(/403/)
	await expect(
		once(client(base, token, DEVTOOLS_BRIDGE_PROTOCOL), `open`),
	).rejects.toThrow(/403/)
	expect(await closed(client(base + `/elsewhere`))).toMatchObject({
		code: 4404,
		reason: `The relay has no such route.`,
	})
	expect(() =>
		attachDevtoolsRelay(server, { token, pageToken, path: `relative` }),
	).toThrow(/absolute/)

	// Another upgrade listener may own paths outside the relay's.
	const other = client(base + `-other`)
	await expect(once(other, `open`)).rejects.toThrow(/socket hang up/)
	const upgrades = vi.fn((_, socket: { destroy(): void }) => {
		socket.destroy()
	})
	server.on(`upgrade`, upgrades)
	await expect(once(client(origin + `/other`), `open`)).rejects.toThrow()
	expect(upgrades).toHaveBeenCalledTimes(1)
	server.off(`upgrade`, upgrades)

	// A page must introduce itself before anything else, and in text.
	for (const first of [
		encodeBridgeFrame(`data`, 1, `{}`),
		encodeBridgeFrame(`hello`, ``, JSON.stringify({ url: 1, title: `` })),
		encodeBridgeFrame(`hello`, ``, `not json`),
		`hello`,
		Buffer.from(`hello`),
	]) {
		const socket = dial(page, { origin })
		await once(socket, `open`)
		socket.send(first)
		expect(await closed(socket)).toMatchObject({ code: 1006 })
	}
	expect(await listRelayStores(base, token)).toEqual([])
	detach()
	expect(server.listenerCount(`upgrade`)).toBe(0)
})

it(`drops a page or client that cannot take its frames`, async () => {
	const { origin, base, page } = await relay()
	const socket = new WebSocket(page, DEVTOOLS_BRIDGE_PROTOCOL, { origin })
	cleanup.push(() => {
		socket.terminate()
	})
	const frames: ReturnType<typeof decodeBridgeFrame>[] = []
	socket.on(`message`, (data: Buffer) => {
		frames.push(decodeBridgeFrame(data.toString()))
	})
	await once(socket, `open`)
	socket.send(
		encodeBridgeFrame(`hello`, ``, JSON.stringify({ url: ``, title: `` })),
	)
	await vi.waitFor(() => {
		expect(frames).toMatchObject([{ kind: `welcome` }])
	})
	const watching = client(base)
	await vi.waitFor(() => {
		expect(frames).toMatchObject([{}, { kind: `open`, subject: `1` }])
	})
	// A frame for a channel that is gone is ignored, as is a kind the relay does not know.
	socket.send(encodeBridgeFrame(`data`, 7, `late`))
	socket.send(encodeBridgeFrame(`close`, 7))
	socket.send(`unknown 1`)
	socket.send(encodeBridgeFrame(`data`, 1, `first`))
	expect((await once(watching, `message`))[0].toString()).toBe(`first`)
	socket.send(encodeBridgeFrame(`data`, 1, `second`))
	expect((await once(watching, `message`))[0].toString()).toBe(`second`)

	// A client that cannot take a frame is dropped, and the page is told.
	const { send } = WebSocket.prototype
	vi.spyOn(WebSocket.prototype, `send`).mockImplementation(function (
		this: WebSocket,
		...args: Parameters<WebSocket[`send`]>
	) {
		const [frame] = args
		if (
			frame === `refused` ||
			(typeof frame === `string` && frame.startsWith(`data 2\n`))
		)
			throw new Error(`The socket cannot take this frame`)
		send.apply(this, args)
	} as WebSocket[`send`])
	socket.send(encodeBridgeFrame(`data`, 1, `refused`))
	expect(await closed(watching)).toMatchObject({ code: 1006 })
	await vi.waitFor(() => {
		expect(frames).toMatchObject([{}, {}, { kind: `close`, subject: `1` }])
	})

	// A page that cannot take a frame is dropped, along with its clients.
	const sender = client(base)
	await vi.waitFor(() => {
		expect(frames).toMatchObject([{}, {}, {}, { kind: `open`, subject: `2` }])
	})
	sender.send(JSON.stringify({ type: `close` }))
	expect(await closed(sender)).toMatchObject({ code: 1006 })
	expect(await closed(socket)).toMatchObject({ code: 1006 })
})

it(`reports a target that does not list stores`, async () => {
	const server = createServer()
	const replies: ((socket: WebSocket) => void)[] = [
		(socket) => {
			socket.close()
		},
		(socket) => {
			socket.send(`{}`)
		},
		(socket) => {
			socket.send(`[`)
		},
		() => {},
	]
	const { WebSocketServer } = await import(`ws`)
	const sockets = new WebSocketServer({ server })
	sockets.on(`connection`, (socket) => {
		replies.shift()!(socket)
	})
	server.listen(0, `127.0.0.1`)
	await once(server, `listening`)
	cleanup.push(() => {
		for (const socket of sockets.clients) socket.terminate()
		server.close()
	})
	const { port } = server.address() as { port: number }
	const address = `http://127.0.0.1:${port}/`
	await expect(listRelayStores(address, token)).rejects.toThrow(
		/Could not list stores.*closed the connection/,
	)
	await expect(listRelayStores(address, token)).rejects.toThrow(
		/Expected a list/,
	)
	await expect(listRelayStores(address, token)).rejects.toThrow(
		/Could not list stores/,
	)
	await expect(listRelayStores(address, token, 20)).rejects.toThrow(/Timed out/)
	await expect(listRelayStores(`http://127.0.0.1:1`, token)).rejects.toThrow(
		/ECONNREFUSED/,
	)
})
