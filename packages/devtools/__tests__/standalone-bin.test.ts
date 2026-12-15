// @vitest-environment node

import { afterEach, expect, it, vi } from "vitest"

import { main } from "../src/cli.ts"

vi.mock(`../src/cli.ts`, () => ({ main: vi.fn() }))

afterEach(() => {
	vi.resetModules()
	vi.clearAllMocks()
	vi.unstubAllGlobals()
})

it.each([
	[
		[`https://example.test`, `--port`, `8123`],
		[`gui`, `--target`, `https://example.test`, `--port`, `8123`],
	],
	[[`ws://127.0.0.1:4319`], [`gui`, `--target`, `ws://127.0.0.1:4319`]],
	[
		[`get`, `count`],
		[`get`, `count`],
	],
	[[], []],
] as const)(
	`runs the earlier command line %j as %j`,
	async (earlier, current) => {
		vi.stubGlobal(
			`process`,
			Object.assign(Object.create(process), {
				argv: [process.execPath, `atom-io-devtools`, ...earlier],
			}),
		)
		await import(`../src/bin.ts`)
		expect(main).toHaveBeenCalledExactlyOnceWith(current)
	},
)
