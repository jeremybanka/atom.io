import { WebSocket } from "ws"

import {
	DEVTOOLS_ENDPOINT,
	devtoolsToken,
	MAX_STORE_FRAME_BYTES,
} from "./devtools-websocket.ts"
import { DEVTOOLS_SOCKET_PROTOCOL } from "./standalone-wire.ts"

function resolveTarget(address: string): URL {
	if (!/^(?:https?|wss?):\/\//i.test(address))
		throw new Error(`Use an HTTP(S) or WebSocket URL for the Devtools target`)
	const target = new URL(address)
	if (target.protocol === `https:`) target.protocol = `wss:`
	if (target.protocol === `http:`) target.protocol = `ws:`
	if (target.username || target.password || target.search || target.hash)
		throw new Error(
			`Use a Devtools target URL without credentials, a query, or a fragment`,
		)
	if (
		target.protocol === `ws:` &&
		![`localhost`, `127.0.0.1`, `[::1]`].includes(target.hostname)
	)
		throw new Error(`Use HTTPS or WSS for a Devtools target outside loopback`)
	if (target.pathname === `/`) target.pathname = DEVTOOLS_ENDPOINT
	return target
}

/** The address of a route beneath a relay target, such as one browser store. */
export function relayAddress(address: string, route: string): string {
	const target = resolveTarget(address)
	target.pathname = target.pathname.replace(/\/$/, ``) + route
	return target.href
}

/** Validate a target once, then open an authenticated socket to it on each call. */
export function targetConnector(
	address: string,
	token: string | undefined,
): () => WebSocket {
	const target = resolveTarget(address)
	const authorization = `Bearer ` + devtoolsToken(token)
	return () =>
		new WebSocket(target, DEVTOOLS_SOCKET_PROTOCOL, {
			headers: { authorization },
			handshakeTimeout: 5_000,
			followRedirects: false,
			perMessageDeflate: false,
			maxPayload: MAX_STORE_FRAME_BYTES,
		})
}
