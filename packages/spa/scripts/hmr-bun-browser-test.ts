import assert from "node:assert/strict"
import {
	copyFile,
	cp,
	mkdir,
	mkdtemp,
	readFile,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { type Browser, chromium } from "playwright"

const packageRoot = join(import.meta.dirname, `..`)
const fixture = await mkdtemp(join(tmpdir(), `spa-hmr-bun-`))
let server: ReturnType<typeof Bun.spawn> | undefined
let browser: Browser | undefined
try {
	await cp(join(packageRoot, `__tests__/hmr-bun`), fixture, { recursive: true })
	await copyFile(
		join(packageRoot, `exhibits/bunfig.toml`),
		join(fixture, `bunfig.toml`),
	)
	const modules = join(fixture, `node_modules`)
	await mkdir(join(modules, `@atom.io`), { recursive: true })
	await Promise.all([
		symlink(packageRoot, join(modules, `@atom.io/spa`), `junction`),
		symlink(
			join(packageRoot, `node_modules/atom.io`),
			join(modules, `atom.io`),
			`junction`,
		),
	])
	const listening = Promise.withResolvers<string>()
	server = Bun.spawn([process.execPath, `server.ts`], {
		cwd: fixture,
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
			throw new Error(`Bun dev server exited during startup with code ${code}`)
		}),
	])
	const executablePath = process.env[`PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH`]
	browser = await chromium.launch(executablePath ? { executablePath } : {})
	const page = await browser.newPage()
	page.setDefaultTimeout(15_000)
	const errors: string[] = []
	page.on(`pageerror`, (error) => errors.push(error.message))
	const connected = page.waitForEvent(`websocket`)
	await page.goto(url)
	await connected
	const button = page.getByRole(`button`)
	await page.getByRole(`button`, { name: `Count: 0`, exact: true }).click()
	await page.getByRole(`button`, { name: `Count: 1`, exact: true }).waitFor()
	const documentTime = await page.evaluate(() => performance.timeOrigin)

	const viewFile = join(fixture, `Counter.tsx`)
	const view = await readFile(viewFile, `utf8`)
	const updated = view
		.replace(`Count:`, `Updated:`)
		.replace(`count + 1`, `count + 2`)
	await writeFile(viewFile, updated)
	await page.getByRole(`button`, { name: `Updated: 1`, exact: true }).click()
	await page.getByRole(`button`, { name: `Updated: 3`, exact: true }).waitFor()
	assert.equal(await page.evaluate(() => performance.timeOrigin), documentTime)

	const stateFile = join(fixture, `state.ts`)
	const state = await readFile(stateFile, `utf8`)
	const reconnected = page.waitForEvent(`websocket`)
	await writeFile(stateFile, state.replace(`default: 0`, `default: 7`))
	await page.getByRole(`button`, { name: `Updated: 7`, exact: true }).waitFor()
	await reconnected
	const reloadedDocument = await page.evaluate(() => performance.timeOrigin)
	assert.notEqual(reloadedDocument, documentTime)

	await button.click()
	await page.getByRole(`button`, { name: `Updated: 9`, exact: true }).waitFor()
	const reconnectedAfterExport = page.waitForEvent(`websocket`)
	await writeFile(
		viewFile,
		updated + `\nexport function AnotherView() { return <div /> }\n`,
	)
	await page.getByRole(`button`, { name: `Updated: 7`, exact: true }).waitFor()
	await reconnectedAfterExport
	const documentAfterExport = await page.evaluate(() => performance.timeOrigin)
	assert.notEqual(documentAfterExport, reloadedDocument)

	await button.click()
	await page.getByRole(`button`, { name: `Updated: 9`, exact: true }).waitFor()
	await writeFile(join(fixture, `setup.ts`), `export {}\n`)
	await page.getByRole(`button`, { name: `Updated: 7`, exact: true }).waitFor()
	assert.notEqual(
		await page.evaluate(() => performance.timeOrigin),
		documentAfterExport,
	)
	assert.deepEqual(errors, [])
	console.log(
		`Bun HMR preserves atom state during component edits and reloads on state and export changes.`,
	)
} finally {
	await browser?.close()
	server?.kill()
	await server?.exited
	await rm(fixture, { recursive: true, force: true })
}
