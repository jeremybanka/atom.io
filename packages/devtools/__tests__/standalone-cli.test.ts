// @vitest-environment node

import { writeSync } from "node:fs"

import { afterEach, beforeEach, expect, it, vi } from "vitest"

import { main, run } from "../src/cli.ts"
import { resolveConnection } from "../src/discovery.ts"
import type { RemoteStoreSnapshot } from "../src/remote-protocol.ts"
import type { StoreRecording } from "../src/remote-read.ts"
import {
	listRelayStores,
	readRemoteStore,
	recordRemoteStore,
} from "../src/remote-read.ts"
import { serveRemoteViewer } from "../src/remote-viewer.ts"
import {
	reportRecording,
	reportSnapshot,
	reportState,
	reportStores,
	reportTrace,
} from "../src/store-report.ts"

vi.mock(`node:fs`, { spy: true })
vi.mock(`../src/discovery.ts`, () => ({ resolveConnection: vi.fn() }))
vi.mock(`../src/remote-read.ts`, () => ({
	listRelayStores: vi.fn(),
	readRemoteStore: vi.fn(),
	recordRemoteStore: vi.fn(),
}))
vi.mock(`../src/remote-viewer.ts`, () => ({ serveRemoteViewer: vi.fn() }))
vi.mock(`../src/store-report.ts`, () => ({
	reportRecording: vi.fn(),
	reportSnapshot: vi.fn(),
	reportState: vi.fn(),
	reportStores: vi.fn(),
	reportTrace: vi.fn(),
}))

const target = `https://example.test`
const exit = new Error(`CLI exited`)
const url = new URL(`http://127.0.0.1:12345/viewer/`)
const store = { control: true } as RemoteStoreSnapshot
const recording = { updates: 0 } as StoreRecording
const stores = [{ id: `a`, url: target, title: `App`, connectedAt: 0 }]

beforeEach(() => {
	vi.spyOn(process.stdout, `write`).mockReturnValue(true)
	vi.spyOn(process, `exit`).mockImplementation(() => {
		throw exit
	})
	vi.mocked(writeSync).mockReturnValue(0)
	vi.mocked(resolveConnection).mockImplementation((address = target) => ({
		address,
		token: `test-token`,
	}))
	vi.mocked(serveRemoteViewer).mockResolvedValue({
		url,
		close: vi.fn(async () => {}),
	})
	vi.mocked(readRemoteStore).mockResolvedValue(store)
	vi.mocked(recordRemoteStore).mockResolvedValue(recording)
	vi.mocked(listRelayStores).mockResolvedValue(stores)
	for (const report of [
		reportRecording,
		reportSnapshot,
		reportState,
		reportStores,
		reportTrace,
	])
		vi.mocked(report).mockReturnValue(`report`)
})

afterEach(() => {
	vi.restoreAllMocks()
	vi.clearAllMocks()
})

it.each([[[]], [[`-h`]], [[`snapshot`, `--help`]]] as const)(
	`prints generated help for %j without connecting to a target`,
	async (args) => {
		await main(args)
		expect(process.stdout.write).toHaveBeenCalledWith(
			expect.stringContaining(`atom.io get <key>`),
		)
		expect(resolveConnection).not.toHaveBeenCalled()
		expect(process.exit).not.toHaveBeenCalled()
	},
)

it.each([
	[[`gui`], target, 0],
	[
		[`gui`, `-t`, `http://127.0.0.1:1`, `--port`, `8123`],
		`http://127.0.0.1:1`,
		8123,
	],
	[
		[`gui`, `--store`, `a b`],
		`wss://example.test/atom-io-devtools/stores/a%20b`,
		0,
	],
] as const)(`opens the viewer for %j`, async (args, address, port) => {
	await main(args)
	expect(resolveConnection).toHaveBeenCalledWith(
		args[1] === `-t` ? args[2] : undefined,
		process.env,
		process.cwd(),
	)
	expect(serveRemoteViewer).toHaveBeenCalledWith(address, `test-token`, port)
	expect(process.stdout.write).toHaveBeenCalledWith(url.href + `\n`)
})

it.each([
	[[`snapshot`], reportSnapshot, [{}]],
	[
		[`snapshot`, `--json`, `--filter`, `todo`, `--limit`, `5`],
		reportSnapshot,
		[{ json: true, filter: `todo`, limit: 5 }],
	],
	[[`get`, `count`], reportState, [`count`, {}]],
	[
		[`get`, `count`, `--json`, `--max-chars=20`],
		reportState,
		[`count`, { json: true, maxChars: 20 }],
	],
	[[`trace`, `sum`, `--limit=3`], reportTrace, [`sum`, { limit: 3 }]],
] as const)(
	`reads the target's store for %j`,
	async (args, report, expected) => {
		await main(args)
		expect(readRemoteStore).toHaveBeenCalledWith(target, `test-token`)
		expect(report).toHaveBeenCalledExactlyOnceWith(store, ...expected)
		expect(process.stdout.write).toHaveBeenCalledWith(`report\n`)
		expect(serveRemoteViewer).not.toHaveBeenCalled()
		expect(process.exit).not.toHaveBeenCalled()
	},
)

it(`reads one browser store behind a relay`, async () => {
	await main([
		`get`,
		`count`,
		`-s`,
		`3fa9c1`,
		`-t`,
		`http://127.0.0.1:5173/relay/`,
	])
	expect(readRemoteStore).toHaveBeenCalledWith(
		`ws://127.0.0.1:5173/relay/stores/3fa9c1`,
		`test-token`,
	)
})

it(`lists the browser stores behind a relay`, async () => {
	await main([`stores`, `--json`])
	expect(listRelayStores).toHaveBeenCalledWith(target, `test-token`)
	expect(reportStores).toHaveBeenCalledExactlyOnceWith(stores, { json: true })
	expect(process.stdout.write).toHaveBeenCalledWith(`report\n`)
	expect(readRemoteStore).not.toHaveBeenCalled()
})

it(`records the target's store until its time is up or a signal arrives`, async () => {
	const once = vi.spyOn(process, `once`).mockReturnThis()
	const stop = vi.fn()
	vi.mocked(recordRemoteStore).mockImplementationOnce((...args) => {
		args[3]?.(stop)
		return Promise.resolve(recording)
	})
	await main([`record`])
	expect(recordRemoteStore).toHaveBeenCalledWith(
		target,
		`test-token`,
		10_000,
		expect.any(Function),
	)
	expect(once.mock.calls).toEqual([
		[`SIGINT`, stop],
		[`SIGTERM`, stop],
	])
	expect(writeSync).toHaveBeenCalledWith(
		process.stderr.fd,
		`recording for 10s\n`,
	)
	expect(reportRecording).toHaveBeenCalledExactlyOnceWith(recording, {})
	expect(process.stdout.write).toHaveBeenCalledWith(`report\n`)

	await main([`record`, `--for`, `2.5`, `--json`, `--filter=todo`])
	expect(recordRemoteStore).toHaveBeenLastCalledWith(
		target,
		`test-token`,
		2500,
		expect.any(Function),
	)
	expect(reportRecording).toHaveBeenLastCalledWith(recording, {
		for: 2.5,
		json: true,
		filter: `todo`,
	})
	expect(readRemoteStore).not.toHaveBeenCalled()
	expect(process.exit).not.toHaveBeenCalled()
})

it.each([
	[[`record`, `--for=0`], /for/],
	[[`get`], /\$key/],
	[[`snapshot`, `--limit`, `many`], /limit/],
	[[`trace`, `sum`, `--max-chars=5`], /not valid for command/],
	[[`gui`, `--port=65536`], /port/],
	[[`gui`, `--allow-production`], /Unknown option/],
	[[`https://example.test`], /positional argument/],
] as const)(
	`rejects invocation %j without connecting`,
	async (args, diagnostic) => {
		await expect(main(args)).rejects.toBe(exit)
		expect(writeSync).toHaveBeenCalledWith(
			process.stderr.fd,
			expect.stringMatching(diagnostic),
		)
		expect(process.exit).toHaveBeenCalledWith(1)
		expect(resolveConnection).not.toHaveBeenCalled()
	},
)

it(`reports a failure before exiting`, async () => {
	vi.mocked(serveRemoteViewer).mockRejectedValueOnce(`Address unavailable`)
	await expect(main([`gui`])).rejects.toBe(exit)
	expect(writeSync).toHaveBeenCalledWith(
		process.stderr.fd,
		`Address unavailable\n`,
	)
	vi.mocked(reportState).mockImplementation(() => {
		throw new Error(`No state with key "missing".`)
	})
	await expect(run([`get`, `missing`])).rejects.toThrow(/No state with key/)
	await expect(main([`get`, `missing`])).rejects.toBe(exit)
	expect(process.exit).toHaveBeenCalledTimes(2)
})
