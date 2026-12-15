// @vitest-environment node

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, expect, it } from "vitest"

import { launch } from "../../src/cli/launch.ts"

const folders: string[] = []

/** A project folder, with whatever Devtools package it has installed. */
function project(devtools?: { version: string; cli?: string }) {
	const root = mkdtempSync(join(tmpdir(), `atom-io-launch-`))
	folders.push(root)
	if (devtools) {
		const installed = join(root, `node_modules/@atom.io/devtools`)
		mkdirSync(installed, { recursive: true })
		writeFileSync(
			join(installed, `package.json`),
			JSON.stringify({
				name: `@atom.io/devtools`,
				version: devtools.version,
				type: `module`,
				exports: {
					".": `./index.js`,
					...(devtools.cli === undefined ? {} : { "./cli": `./cli.js` }),
				},
			}),
		)
		writeFileSync(join(installed, `index.js`), ``)
		if (devtools.cli !== undefined)
			writeFileSync(join(installed, `cli.js`), devtools.cli)
	}
	const nested = join(root, `src/app`)
	mkdirSync(nested, { recursive: true })
	return nested
}

afterEach(() => {
	for (const folder of folders.splice(0))
		rmSync(folder, { recursive: true, force: true })
	delete (globalThis as { launched?: unknown }).launched
})

it(`runs a command with the Devtools installed in the project`, async () => {
	const cwd = project({
		version: `0.5.0`,
		cli: `export async function main(args) { globalThis.launched = args }`,
	})
	await launch([`get`, `count`, `--json`], cwd)
	expect((globalThis as { launched?: unknown }).launched).toEqual([
		`get`,
		`count`,
		`--json`,
	])
})

it(`says what to install when the project has no Devtools`, async () => {
	await expect(launch([`snapshot`], project())).rejects.toThrow(
		/come from @atom\.io\/devtools, which this project has not installed\. Add it/,
	)
})

it(`says what to update when the project's Devtools has no commands`, async () => {
	await expect(
		launch([`snapshot`], project({ version: `0.4.0` })),
	).rejects.toThrow(/@atom\.io\/devtools 0\.4\.0 has no commands.*Update it/)
})

it(`passes on a failure from the command`, async () => {
	const cwd = project({
		version: `0.5.0`,
		cli: `export async function main() { throw new Error("The command failed") }`,
	})
	await expect(launch([], cwd)).rejects.toThrow(`The command failed`)
})
