import { createServer } from "node:http"

import { afterEach, expect, it, vi } from "vitest"

import { attachDevtoolsRelay } from "../src/devtools-relay.ts"
import { writeDiscovery } from "../src/discovery.ts"
import devtoolsBridge from "../src/vite.ts"

vi.mock(`../src/devtools-relay.ts`, () => ({ attachDevtoolsRelay: vi.fn() }))
vi.mock(`../src/discovery.ts`, () => ({ writeDiscovery: vi.fn() }))

afterEach(() => {
	vi.restoreAllMocks()
	vi.clearAllMocks()
})

const config = (https?: object) => ({
	root: `/project`,
	base: `/app/`,
	server: { https },
})

it(`hosts a relay on the dev server and publishes it while the server listens`, () => {
	const detach = vi.fn()
	const withdraw = vi.fn()
	vi.mocked(attachDevtoolsRelay).mockReturnValue(detach)
	vi.mocked(writeDiscovery).mockReturnValue(withdraw)
	const plugin = devtoolsBridge()
	expect(plugin).toMatchObject({
		name: `atom-io-devtools-bridge`,
		apply: `serve`,
	})

	const httpServer = createServer()
	plugin.configureServer({ httpServer, config: config() })
	const [[attached, tokens]] = vi.mocked(attachDevtoolsRelay).mock.calls
	expect(attached).toBe(httpServer)
	expect(tokens.token).toMatch(/^[\w-]{32}$/)
	expect(tokens.pageToken).toMatch(/^[\w-]{32}$/)
	expect(tokens.pageToken).not.toBe(tokens.token)
	expect(writeDiscovery).not.toHaveBeenCalled()

	const address = vi.spyOn(httpServer, `address`)
	for (const [bound, https, url] of [
		[{ address: `::`, family: `IPv6` }, undefined, `http://localhost:5173`],
		[{ address: `0.0.0.0`, family: `IPv4` }, {}, `https://localhost:5173`],
		[{ address: `::1`, family: `IPv6` }, undefined, `http://[::1]:5173`],
		[
			{ address: `127.0.0.1`, family: `IPv4` },
			undefined,
			`http://127.0.0.1:5173`,
		],
	] as const) {
		const server = createServer()
		vi.spyOn(server, `address`).mockReturnValue({ ...bound, port: 5173 })
		devtoolsBridge().configureServer({
			httpServer: server,
			config: config(https),
		})
		server.emit(`listening`)
		expect(writeDiscovery).toHaveBeenLastCalledWith(`/project`, {
			url: url + `/atom-io-devtools`,
			token: expect.any(String),
		})
	}
	expect(address).not.toHaveBeenCalled()

	// A server that closes before it listens has published nothing to withdraw.
	httpServer.emit(`close`)
	expect(detach).toHaveBeenCalledTimes(1)
	expect(withdraw).not.toHaveBeenCalled()
	const listening = createServer()
	vi.spyOn(listening, `address`).mockReturnValue({
		address: `127.0.0.1`,
		family: `IPv4`,
		port: 1,
	})
	plugin.configureServer({ httpServer: listening, config: config() })
	listening.emit(`listening`)
	listening.emit(`close`)
	expect(withdraw).toHaveBeenCalledTimes(1)
})

it(`connects each page it serves to the relay`, () => {
	const plugin = devtoolsBridge({ access: `control` })
	// Middleware mode has no server, so there is no relay to attach.
	plugin.configureServer({ httpServer: null, config: config() })
	expect(attachDevtoolsRelay).not.toHaveBeenCalled()
	expect(plugin.transformIndexHtml()).toEqual([
		{
			tag: `script`,
			attrs: {
				type: `module`,
				src: `/@id/__x00__virtual:atom-io-devtools-bridge`,
			},
			injectTo: `head`,
		},
	])
	plugin.configureServer({ httpServer: createServer(), config: config() })
	expect(plugin.transformIndexHtml()[0].attrs[`src`]).toBe(
		`/app/@id/__x00__virtual:atom-io-devtools-bridge`,
	)
	const [[, { pageToken }]] = vi.mocked(attachDevtoolsRelay).mock.calls

	expect(plugin.resolveId(`./main.ts`)).toBeUndefined()
	const id = plugin.resolveId(`virtual:atom-io-devtools-bridge`)
	expect(id).toBe(`\0virtual:atom-io-devtools-bridge`)
	expect(plugin.load(`/project/main.ts`)).toBeUndefined()
	const client = plugin.load(id!)
	expect(client).toContain(`from "@atom.io/devtools/bridge"`)
	expect(client).toContain(`"/atom-io-devtools/page?token=${pageToken}"`)
	expect(client).toContain(`access: "control"`)
	expect(devtoolsBridge().load(id!)).toContain(`access: "inspect"`)
})
