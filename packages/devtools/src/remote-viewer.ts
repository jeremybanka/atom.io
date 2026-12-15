import { once } from "node:events"

import type { WebSocket } from "ws"

import {
	bindDevtoolsSockets,
	MAX_COMMAND_BYTES,
	MAX_STORE_FRAME_BYTES,
	sendWebSocketFrames,
} from "./devtools-websocket.ts"
import { targetConnector } from "./remote-target.ts"
import { serveViewer, type StandaloneDevtools } from "./viewer-server.ts"

function relay(upstream: WebSocket, browser: WebSocket): void {
	const stop = () => {
		upstream.terminate()
		browser.terminate()
	}
	const sendToTarget = sendWebSocketFrames(upstream, MAX_COMMAND_BYTES)
	const sendToBrowser = sendWebSocketFrames(browser, MAX_STORE_FRAME_BYTES)
	let initial = true
	upstream.on(`error`, stop)
	upstream.once(`close`, stop)
	browser.once(`close`, stop)
	upstream.on(`message`, (data, binary) => {
		try {
			if (binary) throw new Error(`Expected a text frame`)
			sendToBrowser((data as Buffer).toString(), initial)
			initial = false
		} catch {
			stop()
		}
	})
	browser.on(`message`, (data, binary) => {
		try {
			if (binary) throw new Error(`Expected a text frame`)
			sendToTarget((data as Buffer).toString())
		} catch {
			stop()
		}
	})
}

export async function serveRemoteViewer(
	address: string,
	token: string | undefined,
	port: number,
): Promise<StandaloneDevtools> {
	const connect = targetConnector(address, token)

	// Verify the target before printing a local viewer URL. Each tab gets its own stream.
	const probe = connect()
	try {
		await once(probe, `open`)
	} catch (error) {
		throw new Error(
			`Could not connect to the Devtools target: ` + String(error),
			{ cause: error },
		)
	} finally {
		probe.terminate()
	}
	return serveViewer(port, (server, url) =>
		bindDevtoolsSockets(
			server,
			url.pathname + `socket`,
			({ headers }) =>
				headers.host === url.host && headers.origin === url.origin,
			(browser) => {
				relay(connect(), browser)
			},
		),
	)
}
