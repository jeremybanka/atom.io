import assert from "node:assert/strict"
import { cp, mkdir, mkdtemp, rm, symlink } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { type Browser, chromium } from "playwright"

import spa from "../src/bun.ts"

const packageRoot = join(import.meta.dirname, `..`)
const directory = await mkdtemp(join(tmpdir(), `spa-bun-compile-`))
const outfile = join(directory, `compiled-server`)
let browser: Browser | undefined
let server: Bun.Subprocess | undefined
try {
	// The package's sideEffects field must not apply to the fixture.
	const modules = join(directory, `node_modules`)
	await Promise.all([
		cp(join(packageRoot, `__tests__/hmr-bun`), directory, { recursive: true }),
		mkdir(join(modules, `@atom.io`), { recursive: true }),
	])
	await Promise.all([
		symlink(packageRoot, join(modules, `@atom.io/spa`), `junction`),
		symlink(
			join(packageRoot, `node_modules/atom.io`),
			join(modules, `atom.io`),
			`junction`,
		),
	])
	// The server build reaches the SPA view through its HTML import.
	const result = await Bun.build({
		entrypoints: [join(directory, `server.ts`)],
		target: `bun`,
		compile: { outfile },
		plugins: [spa],
	})
	assert.ok(result.success)
	const listening = Promise.withResolvers<string>()
	server = Bun.spawn([outfile], {
		cwd: directory,
		ipc(message) {
			assert.ok(typeof message === `string`)
			listening.resolve(message)
		},
		stdout: `inherit`,
		stderr: `inherit`,
	})
	const url = await Promise.race([
		listening.promise,
		server.exited.then((code) => {
			throw new Error(`Compiled server exited during startup with code ${code}`)
		}),
	])
	const executablePath = process.env[`PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH`]
	browser = await chromium.launch(executablePath ? { executablePath } : {})
	const page = await browser.newPage()
	page.setDefaultTimeout(15_000)
	const errors: string[] = []
	page.on(`pageerror`, (error) => errors.push(error.message))
	await page.goto(url)
	await page.getByRole(`button`, { name: `Count: 0`, exact: true }).click()
	await page.getByRole(`button`, { name: `Count: 1`, exact: true }).waitFor()
	assert.deepEqual(errors, [])
	console.log(`A compiled Bun server ships an interactive SPA page.`)
} finally {
	await browser?.close()
	server?.kill()
	await server?.exited
	await rm(directory, { recursive: true, force: true })
}
