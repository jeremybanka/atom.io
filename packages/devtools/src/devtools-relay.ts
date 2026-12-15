import { randomBytes } from "node:crypto"
import type { IncomingMessage, Server } from "node:http"
import type { Server as HttpsServer } from "node:https"
import type { Duplex } from "node:stream"

import { type } from "arktype"
import { type WebSocket, WebSocketServer } from "ws"

import {
	decodeBridgeFrame,
	DEVTOOLS_BRIDGE_PROTOCOL,
	encodeBridgeFrame,
	type RelayStore,
} from "./bridge-protocol.ts"
import {
	bearerCheck,
	endpointPath,
	MAX_COMMAND_BYTES,
	MAX_STORE_FRAME_BYTES,
	panelFrame,
	secretCheck,
	sendWebSocketFrames,
} from "./devtools-websocket.ts"
import { DEVTOOLS_SOCKET_PROTOCOL } from "./standalone-wire.ts"

/** Room for a bridge frame's header line around its payload. */
const HEADER_BYTES = 64
/** WebSocket close codes in the range reserved for applications. */
const RELAY_NO_STORE = 4404
const RELAY_AMBIGUOUS_STORE = 4409

const hello = type({
	"id?": /^[a-z0-9]{1,16}$/,
	url: `string <= 2048`,
	title: `string <= 512`,
})

type Page = RelayStore & {
	socket: WebSocket
	send(frame: string): void
	clients: Map<number, { socket: WebSocket; deliver(frame: string): void }>
	nextChannel: number
}

export interface DevtoolsRelayOptions {
	/** Bearer token that Devtools clients present. It grants access to every connected store. */
	token: string
	/** Secret that a page presents. Give it only to pages this server serves. */
	pageToken: string
	/** Upgrade path prefix on the supplied HTTP server. */
	path?: string
}

/**
 * Relay Devtools clients to stores that live in browser pages. A page cannot
 * accept connections, so its bridge dials this relay and holds the connection
 * open. Each client that connects is given a channel to one page's store.
 *
 * Clients connect at the path itself for the only connected store, at
 * `/stores/<id>` beneath it for a particular one, and at `/stores` to list them.
 * Pages connect at `/page`.
 */
export function attachDevtoolsRelay(
	server: HttpsServer | Server,
	options: DevtoolsRelayOptions,
): () => void {
	const path = endpointPath(options.path)
	const clientAuthorized = bearerCheck(options.token)
	const pageTokenMatches = secretCheck(options.pageToken)
	const pages = new Map<string, Page>()
	const clientSockets = new WebSocketServer({
		noServer: true,
		maxPayload: MAX_COMMAND_BYTES,
	})
	const pageSockets = new WebSocketServer({
		noServer: true,
		maxPayload: MAX_STORE_FRAME_BYTES + HEADER_BYTES,
	})

	function connectPage(socket: WebSocket): void {
		const send = sendWebSocketFrames(socket, MAX_COMMAND_BYTES + HEADER_BYTES)
		let page: Page | undefined
		socket.once(`close`, () => {
			if (!page) return
			pages.delete(page.id)
			for (const client of page.clients.values()) client.socket.terminate()
		})
		socket.on(`message`, (data, binary) => {
			try {
				if (binary) throw new Error(`Expected a text frame`)
				const frame = decodeBridgeFrame((data as Buffer).toString())
				if (!page) {
					const greeting = hello(JSON.parse(frame.payload))
					if (frame.kind !== `hello` || greeting instanceof type.errors)
						throw new Error(`Expected a hello frame`)
					// A duplicated tab copies its id; the id stays with whichever tab holds it.
					const id =
						greeting.id && !pages.has(greeting.id)
							? greeting.id
							: randomBytes(3).toString(`hex`)
					page = {
						id,
						url: greeting.url,
						title: greeting.title,
						connectedAt: Date.now(),
						socket,
						send,
						clients: new Map(),
						nextChannel: 1,
					}
					pages.set(id, page)
					send(encodeBridgeFrame(`welcome`, id))
					return
				}
				const client = page.clients.get(Number(frame.subject))
				if (frame.kind === `data`) client?.deliver(frame.payload)
				if (frame.kind === `close`) client?.socket.close()
			} catch {
				socket.terminate()
			}
		})
	}

	function choosePage(route: string): Page | { code: number; reason: string } {
		if (route.startsWith(`/stores/`)) {
			return (
				pages.get(decodeURIComponent(route.slice(`/stores/`.length))) ?? {
					code: RELAY_NO_STORE,
					reason: `No browser store has that id. List them with the stores command.`,
				}
			)
		}
		if (pages.size > 1)
			return {
				code: RELAY_AMBIGUOUS_STORE,
				reason: `${pages.size} browser stores are connected. List them with the stores command, then pass --store.`,
			}
		const [only] = pages.values()
		return (
			only ?? {
				code: RELAY_NO_STORE,
				reason: `No browser store is connected. Open the app in a browser tab.`,
			}
		)
	}

	function connectClient(socket: WebSocket, route: string): void {
		if (route === `/stores`) {
			const stores = Array.from(
				pages.values(),
				({ id, url, title, connectedAt }): RelayStore => ({
					id,
					url,
					title,
					connectedAt,
				}),
			)
			socket.send(JSON.stringify(stores))
			socket.close()
			return
		}
		const page =
			route === `` || route.startsWith(`/stores/`)
				? choosePage(route)
				: {
						code: RELAY_NO_STORE,
						reason: `The relay has no such route.`,
					}
		if (`code` in page) {
			socket.close(page.code, page.reason)
			return
		}
		const channel = page.nextChannel++
		const toClient = sendWebSocketFrames(socket, MAX_STORE_FRAME_BYTES)
		let initial = true
		const toPage = (frame: string) => {
			try {
				page.send(frame)
			} catch {
				page.socket.terminate()
			}
		}
		page.clients.set(channel, {
			socket,
			deliver(frame) {
				try {
					toClient(frame, initial)
					initial = false
				} catch {
					socket.terminate()
				}
			},
		})
		socket.once(`close`, () => {
			page.clients.delete(channel)
			toPage(encodeBridgeFrame(`close`, channel))
		})
		socket.on(`message`, (data, binary) => {
			try {
				if (binary) throw new Error(`Devtools requires text frames`)
				const text = (data as Buffer).toString()
				if (panelFrame(JSON.parse(text)) instanceof type.errors)
					throw new Error(`Invalid Devtools command frame`)
				toPage(encodeBridgeFrame(`data`, channel, text))
			} catch {
				socket.close(1008)
			}
		})
		toPage(encodeBridgeFrame(`open`, channel))
	}

	const upgrade = (request: IncomingMessage, socket: Duplex, head: Buffer) => {
		const { pathname, searchParams } = new URL(
			String(request.url),
			`http://relay.invalid`,
		)
		if (pathname !== path && !pathname.startsWith(path + `/`)) {
			if (server.listenerCount(`upgrade`) === 1) socket.destroy()
			return
		}
		const route = pathname.slice(path.length)
		const { headers } = request
		const protocol = headers[`sec-websocket-protocol`]
		const accept = (
			sockets: WebSocketServer,
			connect: (ws: WebSocket) => void,
		) => {
			sockets.handleUpgrade(request, socket, head, (ws) => {
				ws.on(`error`, () => {
					ws.terminate()
				})
				connect(ws)
			})
		}
		if (route === `/page`) {
			// A browser sets Origin itself, so another site's page cannot pose as this one.
			const origin = URL.parse(headers.origin ?? ``)
			if (
				origin?.host === headers.host &&
				pageTokenMatches(searchParams.get(`token`) ?? ``) &&
				protocol === DEVTOOLS_BRIDGE_PROTOCOL
			) {
				accept(pageSockets, connectPage)
				return
			}
		} else if (
			clientAuthorized(request) &&
			protocol === DEVTOOLS_SOCKET_PROTOCOL
		) {
			accept(clientSockets, (ws) => {
				connectClient(ws, route)
			})
			return
		}
		socket.end(
			`HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
		)
	}
	server.on(`upgrade`, upgrade)
	return () => {
		server.off(`upgrade`, upgrade)
		for (const sockets of [clientSockets, pageSockets]) {
			for (const socket of sockets.clients) socket.terminate()
			sockets.close()
		}
	}
}
