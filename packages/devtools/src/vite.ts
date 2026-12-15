import { randomBytes } from "node:crypto"
import type { Server } from "node:http"
import type { AddressInfo } from "node:net"

import { attachDevtoolsRelay } from "./devtools-relay.ts"
import { DEVTOOLS_ENDPOINT } from "./devtools-websocket.ts"
import { writeDiscovery } from "./discovery.ts"

export interface DevtoolsBridgeOptions {
	/** Defaults to inspect, which lets the CLI and viewer read the page's store but not change it. */
	access?: `control` | `inspect`
}

/** The parts of Vite's dev server that the bridge uses. */
interface DevServer {
	httpServer: object | null
	config: { root: string; base: string; server: { https?: object | undefined } }
}

/** A Vite plugin. Declared structurally so that Vite is not a dependency of Devtools. */
export interface DevtoolsBridgePlugin {
	name: string
	apply: `serve`
	configureServer(server: DevServer): void
	resolveId(id: string): string | undefined
	load(id: string): string | undefined
	transformIndexHtml(): {
		tag: string
		attrs: Record<string, string>
		injectTo: `head`
	}[]
}

const CLIENT = `virtual:atom-io-devtools-bridge`
const RESOLVED_CLIENT = `\0` + CLIENT

/** The address a CLI on this machine can use to reach a listening dev server. */
function localOrigin({ address, family, port }: AddressInfo, https: boolean) {
	const host =
		address === `::` || address === `0.0.0.0`
			? `localhost`
			: family === `IPv6`
				? `[${address}]`
				: address
	return `${https ? `https` : `http`}://${host}:${port}`
}

/**
 * Let the atom.io CLI and viewer reach the store in a page served by Vite's dev
 * server. The plugin hosts a relay on the dev server, connects each page to it,
 * and tells CLIs started in the project where the relay is.
 */
export default function devtoolsBridge(
	options: DevtoolsBridgeOptions = {},
): DevtoolsBridgePlugin {
	const pageToken = randomBytes(24).toString(`base64url`)
	let base = `/`
	return {
		name: `atom-io-devtools-bridge`,
		apply: `serve`,
		configureServer({ httpServer, config }) {
			// Middleware mode has no server to attach to.
			if (!httpServer) return
			base = config.base
			const server = httpServer as Server
			const token = randomBytes(24).toString(`base64url`)
			const detach = attachDevtoolsRelay(server, { token, pageToken })
			let withdraw: (() => void) | undefined
			server.once(`listening`, () => {
				const origin = localOrigin(
					server.address() as AddressInfo,
					Boolean(config.server.https),
				)
				withdraw = writeDiscovery(config.root, {
					url: origin + DEVTOOLS_ENDPOINT,
					token,
				})
			})
			server.once(`close`, () => {
				withdraw?.()
				detach()
			})
		},
		resolveId(id) {
			if (id === CLIENT) return RESOLVED_CLIENT
		},
		load(id) {
			if (id !== RESOLVED_CLIENT) return
			const page = `${DEVTOOLS_ENDPOINT}/page?token=${pageToken}`
			return [
				`import { connectDevtoolsBridge } from "@atom.io/devtools/bridge"`,
				`const url = new URL(${JSON.stringify(page)}, location.href)`,
				`url.protocol = url.protocol === "https:" ? "wss:" : "ws:"`,
				`connectDevtoolsBridge({ url, access: ${JSON.stringify(options.access ?? `inspect`)} })`,
			].join(`\n`)
		},
		transformIndexHtml() {
			return [
				{
					tag: `script`,
					attrs: { type: `module`, src: `${base}@id/__x00__${CLIENT}` },
					injectTo: `head`,
				},
			]
		},
	}
}
