/** WebSocket subprotocol between a page's bridge and a Devtools relay. */
export const DEVTOOLS_BRIDGE_PROTOCOL = `atom-io-devtools-bridge-v1`

/**
 * A bridge frame is a header line, then an optional payload after the first line
 * break. The header names the frame's kind and the channel or store id it is for.
 *
 * A page sends `hello`, then `data` and `close` for its channels. A relay sends
 * `welcome`, then `open`, `data`, and `close`. Each channel carries one Devtools
 * client's store frames and commands.
 */
export type BridgeFrameKind = `close` | `data` | `hello` | `open` | `welcome`

export function encodeBridgeFrame(
	kind: BridgeFrameKind,
	subject: number | string,
	payload?: string,
): string {
	const header = `${kind} ${subject}`
	return payload === undefined ? header : `${header}\n${payload}`
}

export function decodeBridgeFrame(frame: string): {
	kind: string
	subject: string
	payload: string
} {
	const cut = frame.indexOf(`\n`)
	const header = cut === -1 ? frame : frame.slice(0, cut)
	const space = header.indexOf(` `)
	return {
		kind: space === -1 ? header : header.slice(0, space),
		subject: space === -1 ? `` : header.slice(space + 1),
		payload: cut === -1 ? `` : frame.slice(cut + 1),
	}
}

/** A browser store that a relay can reach. */
export interface RelayStore {
	/** Stable for a browser tab across reloads. */
	id: string
	/** The page's address when it connected. */
	url: string
	title: string
	/** Milliseconds since the epoch. */
	connectedAt: number
}
