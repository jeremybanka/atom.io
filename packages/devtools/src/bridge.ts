import type { Silo } from "atom.io"
import type { RootStore } from "atom.io/internal"
import {
	getFromStore,
	IMPLICIT,
	setIntoStore,
	timeTravel,
} from "atom.io/internal"

import {
	decodeBridgeFrame,
	DEVTOOLS_BRIDGE_PROTOCOL,
	encodeBridgeFrame,
} from "./bridge-protocol.ts"
import type { PanelMessage } from "./remote-protocol.ts"
import { exposeWholeStore } from "./remote-store.ts"
import {
	encodeStandaloneFrame,
	prepareStandaloneValue,
} from "./standalone-wire.ts"
import type { DevtoolsStoreTransport } from "./transport.ts"

export interface DevtoolsBridgeOptions {
	/** The relay's page endpoint, including the page token it issued. */
	url: URL | string
	/** The store to expose. Defaults to atom.io's implicit store. */
	store?: RootStore
	/** Defaults to inspect, which lets the relay's clients read the store but not change it. */
	access?: `control` | `inspect`
}

const STORAGE_KEY = `atom.io devtools bridge`
const RETRY_MS = 1000

/**
 * Connect this page's store to a Devtools relay and keep it connected, so a CLI
 * or viewer outside the browser can reach it. Returns a function that disconnects.
 */
export function connectDevtoolsBridge(
	options: DevtoolsBridgeOptions,
): () => void {
	const store = options.store ?? IMPLICIT.STORE
	if (store.config.isProduction)
		throw new Error(`The devtools bridge does not expose a production store`)
	const control = options.access === `control`
	const silo: Parameters<typeof exposeWholeStore>[1] = {
		store,
		getState: ((...params: [any]) =>
			getFromStore(store, ...params)) as Silo[`getState`],
		setState: ((...params: [any, any]) => {
			setIntoStore(store, ...params)
		}) as Silo[`setState`],
		undo: ((token: any) => {
			timeTravel(store, `undo`, token)
		}) as Silo[`undo`],
		redo: ((token: any) => {
			timeTravel(store, `redo`, token)
		}) as Silo[`redo`],
	}
	let disposed = false
	let socket: WebSocket | undefined
	let retry: ReturnType<typeof setTimeout> | undefined

	function open(): void {
		const ws = new WebSocket(options.url, DEVTOOLS_BRIDGE_PROTOCOL)
		socket = ws
		const channels = new Map<
			string,
			{ receive(message: PanelMessage): void; disconnected(): void }
		>()
		const send = (frame: string) => {
			if (ws.readyState === ws.OPEN) ws.send(frame)
		}
		const transport = (channel: string): DevtoolsStoreTransport => ({
			send(frame) {
				send(encodeBridgeFrame(`data`, channel, encodeStandaloneFrame(frame)))
			},
			listen(receive, disconnected) {
				channels.set(channel, { receive, disconnected })
			},
			close() {
				if (channels.delete(channel)) send(encodeBridgeFrame(`close`, channel))
			},
		})
		ws.onopen = () => {
			const id = globalThis.sessionStorage?.getItem(STORAGE_KEY)
			send(
				encodeBridgeFrame(
					`hello`,
					``,
					JSON.stringify({
						...(id && { id }),
						url: globalThis.location?.href ?? ``,
						title: globalThis.document?.title ?? ``,
					}),
				),
			)
		}
		ws.onmessage = ({ data }: MessageEvent<string>) => {
			const { kind, subject, payload } = decodeBridgeFrame(data)
			if (kind === `welcome`)
				globalThis.sessionStorage?.setItem(STORAGE_KEY, subject)
			if (kind === `open`) {
				try {
					exposeWholeStore(
						transport(subject),
						silo,
						control,
						prepareStandaloneValue,
					)
				} catch {
					send(encodeBridgeFrame(`close`, subject))
				}
			}
			if (kind === `data`) channels.get(subject)?.receive(JSON.parse(payload))
			if (kind === `close`) {
				const channel = channels.get(subject)
				// The relay already knows this channel is closed.
				channels.delete(subject)
				channel?.disconnected()
			}
		}
		ws.onclose = () => {
			for (const channel of [...channels.values()]) channel.disconnected()
			channels.clear()
			if (!disposed) retry = setTimeout(open, RETRY_MS)
		}
	}
	open()
	return () => {
		disposed = true
		clearTimeout(retry)
		socket?.close()
	}
}
