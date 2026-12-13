// @vitest-environment node

import { writeSync } from "node:fs"

import { afterEach, beforeEach, expect, it, vi } from "vitest"

import type { RemoteStoreSnapshot } from "../src/remote-protocol.ts"
import type { StoreRecording } from "../src/remote-read.ts"
import { readRemoteStore, recordRemoteStore } from "../src/remote-read.ts"
import { serveRemoteViewer } from "../src/remote-viewer.ts"
import {
	reportRecording,
	reportSnapshot,
	reportState,
	reportTrace,
} from "../src/store-report.ts"

vi.mock(`node:fs`, { spy: true })
vi.mock(`../src/remote-read.ts`, () => ({
	readRemoteStore: vi.fn(),
	recordRemoteStore: vi.fn(),
}))
vi.mock(`../src/remote-viewer.ts`, () => ({ serveRemoteViewer: vi.fn() }))
vi.mock(`../src/store-report.ts`, () => ({
	reportRecording: vi.fn(),
	reportSnapshot: vi.fn(),
	reportState: vi.fn(),
	reportTrace: vi.fn(),
}))

const target = `https://example.test`
const exit = new Error(`CLI exited`)
const url = new URL(`http://127.0.0.1:12345/viewer/`)
const store = { control: true } as RemoteStoreSnapshot
const recording = { updates: 0 } as StoreRecording

beforeEach(() => {
	vi.resetModules()
	vi.spyOn(process.stdout, `write`).mockReturnValue(true)
	vi.spyOn(process, `exit`).mockImplementation(() => {
		throw exit
	})
	vi.mocked(writeSync).mockReturnValue(0)
	vi.mocked(serveRemoteViewer).mockResolvedValue({
		url,
		close: vi.fn(async () => {}),
	})
	vi.mocked(readRemoteStore).mockResolvedValue(store)
	vi.mocked(recordRemoteStore).mockResolvedValue(recording)
	for (const report of [
		reportRecording,
		reportSnapshot,
		reportState,
		reportTrace,
	])
		vi.mocked(report).mockReturnValue(`report`)
})

afterEach(() => {
	vi.restoreAllMocks()
	vi.clearAllMocks()
	vi.unstubAllGlobals()
	vi.unstubAllEnvs()
})

function launch(...args: string[]) {
	vi.stubGlobal(
		`process`,
		Object.assign(Object.create(process), {
			argv: [process.execPath, `atom-io-devtools`, ...args],
		}),
	)
	return import(`../src/cli.ts`)
}

it(`prints generated help without connecting to a target`, async () => {
	await launch(`-h`)
	expect(process.stdout.write).toHaveBeenCalledWith(
		expect.stringContaining(`atom-io-devtools <target>`),
	)
	expect(serveRemoteViewer).not.toHaveBeenCalled()
	expect(process.exit).not.toHaveBeenCalled()
})

it.each([
	[[], 0],
	[[`--port`, `8123`], 8123],
] as const)(
	`connects to the target server with options %j`,
	async (args, port) => {
		vi.stubEnv(`ATOM_IO_DEVTOOLS_TOKEN`, `test-token`)
		await launch(target, ...args)
		expect(serveRemoteViewer).toHaveBeenCalledWith(target, `test-token`, port)
		expect(process.stdout.write).toHaveBeenCalledWith(url.href + `\n`)
	},
)

it.each([
	[[], /Provide a Devtools target URL/],
	[[target, `--allow-production`], /Unknown option/],
	[[target, `--port=654oops`], /port/],
	[[target, `--port=65536`], /port/],
] as const)(
	`rejects invocation %j without starting a listener`,
	async (args, diagnostic) => {
		await expect(launch(...args)).rejects.toBe(exit)
		expect(writeSync).toHaveBeenCalledWith(
			process.stderr.fd,
			expect.stringMatching(diagnostic),
		)
		expect(process.exit).toHaveBeenCalledWith(1)
		expect(serveRemoteViewer).not.toHaveBeenCalled()
	},
)

it(`reports a startup rejection before exiting`, async () => {
	vi.mocked(serveRemoteViewer).mockRejectedValueOnce(`Address unavailable`)
	await expect(launch(target)).rejects.toBe(exit)
	expect(writeSync).toHaveBeenCalledWith(
		process.stderr.fd,
		`Address unavailable\n`,
	)
	expect(process.exit).toHaveBeenCalledWith(1)
})

it.each([
	[[`snapshot`, target], reportSnapshot, [{}]],
	[
		[`snapshot`, target, `--json`, `--filter`, `todo`, `--limit`, `5`],
		reportSnapshot,
		[{ json: true, filter: `todo`, limit: 5 }],
	],
	[[`get`, target, `count`], reportState, [`count`, {}]],
	[
		[`get`, target, `count`, `--json`, `--max-chars=20`],
		reportState,
		[`count`, { json: true, maxChars: 20 }],
	],
	[[`trace`, target, `sum`, `--limit=3`], reportTrace, [`sum`, { limit: 3 }]],
] as const)(
	`reads the target's store for %j`,
	async (args, report, expected) => {
		vi.stubEnv(`ATOM_IO_DEVTOOLS_TOKEN`, `test-token`)
		await launch(...args)
		expect(readRemoteStore).toHaveBeenCalledWith(target, `test-token`)
		expect(report).toHaveBeenCalledExactlyOnceWith(store, ...expected)
		expect(process.stdout.write).toHaveBeenCalledWith(`report\n`)
		expect(serveRemoteViewer).not.toHaveBeenCalled()
		expect(process.exit).not.toHaveBeenCalled()
	},
)

it(`records the target's store until its time is up or a signal arrives`, async () => {
	vi.stubEnv(`ATOM_IO_DEVTOOLS_TOKEN`, `test-token`)
	const once = vi.spyOn(process, `once`).mockReturnThis()
	const stop = vi.fn()
	vi.mocked(recordRemoteStore).mockImplementationOnce((...args) => {
		args[3]?.(stop)
		return Promise.resolve(recording)
	})
	await launch(`record`, target)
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

	vi.resetModules()
	await launch(`record`, target, `--for`, `2.5`, `--json`, `--filter=todo`)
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
	[[`record`, target, `--for=0`], /for/],
	[[`get`, target], /\$key/],
	[[`snapshot`, target, `--limit`, `many`], /limit/],
	[[`trace`, target, `sum`, `--max-chars=5`], /not valid for command/],
] as const)(
	`rejects read invocation %j without connecting`,
	async (args, diagnostic) => {
		await expect(launch(...args)).rejects.toBe(exit)
		expect(writeSync).toHaveBeenCalledWith(
			process.stderr.fd,
			expect.stringMatching(diagnostic),
		)
		expect(readRemoteStore).not.toHaveBeenCalled()
	},
)

it(`reports a state that is not in the store before exiting`, async () => {
	vi.mocked(reportState).mockImplementationOnce(() => {
		throw new Error(`No state with key "missing".`)
	})
	await expect(launch(`get`, target, `missing`)).rejects.toBe(exit)
	expect(writeSync).toHaveBeenCalledWith(
		process.stderr.fd,
		`No state with key "missing".\n`,
	)
	expect(process.exit).toHaveBeenCalledWith(1)
})
