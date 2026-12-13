import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, expect, it } from "vitest"

import {
	findDiscovery,
	resolveConnection,
	writeDiscovery,
} from "../src/discovery.ts"

const DISCOVERY_FILE = `node_modules/.atom.io/devtools.json`
const folders: string[] = []
function project() {
	const folder = mkdtempSync(join(tmpdir(), `atom-io-discovery-`))
	folders.push(folder)
	return folder
}

afterEach(() => {
	for (const folder of folders.splice(0))
		rmSync(folder, { recursive: true, force: true })
})

const relay = { url: `http://[::1]:5173/atom-io-devtools`, token: `relay-token` }

it(`publishes a relay to commands run anywhere in its project, until it is withdrawn`, () => {
	const root = project()
	const nested = join(root, `src`, `app`)
	mkdirSync(nested, { recursive: true })
	expect(findDiscovery(nested)).toBeUndefined()

	const withdraw = writeDiscovery(root, relay)
	expect(statSync(join(root, DISCOVERY_FILE)).mode & 0o777).toBe(0o600)
	expect(findDiscovery(nested)).toEqual(relay)
	expect(findDiscovery(root)).toEqual(relay)

	withdraw()
	expect(findDiscovery(nested)).toBeUndefined()
	withdraw()
})

it(`ignores a file it cannot use, including one a stopped server left behind`, () => {
	const root = project()
	const file = join(root, DISCOVERY_FILE)
	writeDiscovery(root, relay)
	expect(findDiscovery(root)).toEqual(relay)
	const { pid } = spawnSync(process.execPath, [`--version`])
	for (const [owner, found] of [
		[pid, undefined],
		// The first process outlives every other, and may belong to another user.
		[1, relay],
	] as const) {
		writeFileSync(file, JSON.stringify({ ...relay, pid: owner }))
		expect(findDiscovery(root)).toEqual(found)
	}
	for (const contents of [
		`not json`,
		`null`,
		`"text"`,
		`{}`,
		`{"url":"http://127.0.0.1:1"}`,
		`{"url":1,"token":"a","pid":1}`,
		`{"url":"http://127.0.0.1:1","token":1,"pid":1}`,
		`{"url":"http://127.0.0.1:1","token":"a"}`,
		`{"url":"http://127.0.0.1:1","token":"a","pid":"1"}`,
	]) {
		writeFileSync(file, contents)
		expect(findDiscovery(root)).toBeUndefined()
	}
})

it(`chooses the target and the token that belongs to it`, () => {
	const root = project()
	const env = {
		ATOM_IO_DEVTOOLS_TARGET: `https://app.example.test`,
		ATOM_IO_DEVTOOLS_TOKEN: `env-token`,
	}
	expect(() => resolveConnection(undefined, {}, root)).toThrow(
		/No Devtools target\. Pass one with --target/,
	)
	expect(resolveConnection(undefined, env, root)).toEqual({
		address: env.ATOM_IO_DEVTOOLS_TARGET,
		token: `env-token`,
	})
	expect(resolveConnection(`http://127.0.0.1:4319`, {}, root)).toEqual({
		address: `http://127.0.0.1:4319`,
		token: undefined,
	})

	writeDiscovery(root, relay)
	expect(resolveConnection(undefined, {}, root)).toEqual({
		address: relay.url,
		token: relay.token,
	})
	// The environment names a different server, so the relay's token is not sent to it.
	expect(resolveConnection(undefined, env, root)).toEqual({
		address: env.ATOM_IO_DEVTOOLS_TARGET,
		token: `env-token`,
	})
	// The same local server under another name still takes the relay's token.
	for (const address of [
		`http://localhost:5173`,
		`ws://127.0.0.1:5173/atom-io-devtools/stores/a`,
	])
		expect(resolveConnection(address, env, root).token).toBe(relay.token)
	for (const address of [
		`http://localhost:5174`,
		`https://app.example.test:5173`,
		`not a url`,
	])
		expect(resolveConnection(address, env, root).token).toBe(`env-token`)
})
