import assert from "node:assert/strict"
import { cp, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { resolve } from "node:path"

import { type Browser, chromium } from "playwright"
import { createServer } from "vite"

import spa from "../src/vite.ts"
import { startBunHmrServer } from "./bun-hmr-test-server.ts"

const packageRoot = resolve(import.meta.dirname, `..`)
const bun = process.argv.includes(`--bun`)
const directory = await mkdtemp(
	resolve(
		bun ? tmpdir() : resolve(packageRoot, `__tests__`),
		`.hmr-state-browser-`,
	),
)
let closeServer: (() => Promise<void>) | undefined
let browser: Browser | undefined
try {
	await cp(resolve(packageRoot, `__tests__/hmr-state`), directory, {
		recursive: true,
	})
	const stateFile = resolve(directory, `state.ts`)
	const viewFile = resolve(directory, `PointDetail.tsx`)
	const [initial, view] = await Promise.all([
		readFile(stateFile, `utf8`),
		readFile(viewFile, `utf8`),
	])
	let url: string
	if (bun) {
		const entry = resolve(directory, `main.tsx`)
		const code = await readFile(entry, `utf8`)
		await writeFile(entry, code.replace(`vite:afterUpdate`, `bun:afterUpdate`))
		const server = await startBunHmrServer(directory, true)
		closeServer = server.close
		url = server.url
	} else {
		const server = await createServer({
			root: directory,
			configFile: false,
			logLevel: `error`,
			plugins: [spa({ experimentalStateHmr: true })],
			server: { host: `127.0.0.1`, port: 0 },
		})
		closeServer = async () => {
			await server.close()
		}
		await server.listen()
		url = `http://127.0.0.1:${(server.httpServer!.address() as AddressInfo).port}`
	}
	const executablePath = process.env[`PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH`]
	browser = await chromium.launch(executablePath ? { executablePath } : {})
	const page = await browser.newPage()
	page.setDefaultTimeout(12_000)
	const errors: string[] = []
	page.on(`pageerror`, (error) => errors.push(error.message))
	const connected = page.waitForEvent(`websocket`)
	await page.goto(url)
	await connected
	await page.waitForFunction(() => Boolean(window.stateHmrTest))
	const documentTime = await page.evaluate(() => performance.timeOrigin)
	await page.evaluate(() => {
		window.stateHmrTest.setPoint({ x: 10 })
		window.stateHmrTest.setPoint({ x: 11 })
		window.stateHmrTest.undoPoint()
		window.stateHmrTest.setOtherValues()
	})
	const before = await page.evaluate(() => window.stateHmrTest.snapshot())
	assert.deepEqual(before.points, [{ x: 10 }, { x: 2 }])
	assert.ok(before.pointsTimeline.at > 0)
	assert.equal(before.pointsTimeline.at + 1, before.pointsTimeline.length)
	assert.equal(before.zoom, 3)

	const next = initial
		.replace(`family<{ x: number }, string>`, `family<[number, number], string>`)
		.replace(`({ x: key === \`a\` ? 1 : 2 })`, `[key === \`a\` ? 7 : 8, 9]`)
		.replaceAll(`-v1:`, `-v2:`)
		.replace(
			`atom<number>({ key: \`shape\`, default: 0 })`,
			`atom({ key: \`shape\`, default: { x: 5 } })`,
		)
		.replace(`get(zoomAtom) * 2`, `get(zoomAtom) * 3`)
	const save = async (source: string | undefined, component?: string) => {
		// Separate successive edits so each bundler completes the prior update.
		await new Promise((ready) => setTimeout(ready, 120))
		const files: [string, string][] = []
		if (source !== undefined) files.push([stateFile, source])
		if (component !== undefined) files.push([viewFile, component])
		await Promise.all(
			files.map(([file, code]) => writeFile(`${file}.next`, code)),
		)
		await Promise.all(files.map(([file]) => rename(`${file}.next`, file)))
	}
	const edit = async (source: string | undefined, component?: string) => {
		const updates = await page.evaluate(() => window.stateHmrUpdates)
		await save(source, component)
		await page.waitForFunction(
			(previous) => window.stateHmrUpdates > previous,
			updates,
		)
		assert.equal(await page.evaluate(() => performance.timeOrigin), documentTime)
	}

	const content = (id: string) => page.locator(`#${id}`).textContent()
	const waitForContent = async (id: string, value: string) => {
		await page.locator(`#${id}`).filter({ hasText: value }).waitFor()
		assert.equal(await content(id), value)
	}
	const nextView = view.replace(`point().x.toFixed(1)`, `point()[0].toFixed(1)`)
	await edit(next, nextView)
	await page.getByText(`7.0`, { exact: true }).waitFor()
	assert.equal(await content(`point-a`), `[7,9]`)
	assert.equal(await content(`point-b`), `[8,9]`)
	assert.equal(await content(`zoom`), `3`)
	assert.equal(await content(`shape`), `{"x":5}`)
	assert.equal(await content(`derived`), `[[7,9],9]`)
	const updated = await page.evaluate(() => window.stateHmrTest.snapshot())
	assert.equal(updated.pointsTimeline.length, 0)
	assert.deepEqual(updated.zoomTimeline, before.zoomTimeline)
	assert.deepEqual(
		updated.effects.slice(before.effects.length, before.effects.length + 4),
		[`cleanup-v1:a`, `cleanup-v1:b`, `setup-v2:a`, `setup-v2:b`],
	)
	await page.evaluate(() => {
		window.stateHmrTest.undoPoint()
		window.stateHmrTest.redoPoint()
	})
	assert.equal(await content(`point-a`), `[7,9]`)
	await page.evaluate(() => {
		window.stateHmrTest.setPoint([12, 13])
	})
	assert.equal(await content(`point-a`), `[12,13]`)
	assert.equal(await content(`derived`), `[[12,13],9]`)
	const continued = await page.evaluate(() => window.stateHmrTest.snapshot())
	assert.equal(continued.effects.at(-1), `set-v2:a`)
	assert.equal(continued.pointsTimeline.length, 1)
	await page.evaluate(() => {
		window.stateHmrTest.undoPoint()
	})
	assert.equal(await content(`point-a`), `[7,9]`)
	await page.evaluate(() => {
		window.stateHmrTest.redoPoint()
	})
	assert.equal(await content(`point-a`), `[12,13]`)

	await edit(
		`// A comment leaves all definition fingerprints unchanged.\n${next}`,
	)
	assert.equal(await content(`point-a`), `[12,13]`)
	assert.equal(
		(await page.evaluate(() => window.stateHmrTest.snapshot())).pointsTimeline
			.length,
		1,
	)
	const withoutRemoved = next.replace(/^atom<number>.*key: `removed`.*\n/m, ``)
	assert.notEqual(withoutRemoved, next)
	await edit(withoutRemoved)
	assert.equal(await page.evaluate(() => window.stateHmrTest.removedValue()), 9)
	assert.equal(await content(`point-a`), `[12,13]`)
	await edit(withoutRemoved.replace(`get(zoomAtom) * 3`, `get(zoomAtom) * 4`))
	await waitForContent(`derived`, `[[12,13],12]`)
	assert.equal(await content(`other-scale`), `24`)
	await edit(
		withoutRemoved
			.replace(`get(zoomAtom) * 3`, `get(zoomAtom) * 4`)
			.replace(
				`get(scaleSelector) * scales[key]`,
				`get(scaleSelector) * scales[key] + 1`,
			),
	)
	await waitForContent(`derived`, `[[12,13],13]`)
	assert.equal(await content(`other-scale`), `25`)
	await edit(undefined, nextView.replace(`default: 1`, `default: 2`))
	await waitForContent(`detail-default`, `2`)
	assert.equal(await content(`point-a`), `[12,13]`)
	assert.deepEqual(
		(await page.evaluate(() => window.stateHmrTest.snapshot())).zoomTimeline,
		before.zoomTimeline,
	)
	await save(next.replace(`scales = [1, 2]`, `scales = [1, 4]`))
	await page.waitForFunction(
		(origin) => performance.timeOrigin !== origin,
		documentTime,
	)
	await waitForContent(`zoom`, `1`)
	await waitForContent(`other-scale`, `12`)
	if (bun) {
		const { createSpaBunPlugin } = await import(`../src/bun.ts`)
		const production = await Bun.build({
			entrypoints: [resolve(directory, `main.tsx`)],
			target: `browser`,
			plugins: [createSpaBunPlugin({ experimentalStateHmr: true })],
		})
		assert.ok(production.success)
		const assets = production.outputs.filter((asset) =>
			asset.path.endsWith(`.js`),
		)
		assert.ok(assets.length > 0)
		for (const asset of assets)
			assert.doesNotMatch(
				await asset.text(),
				/atomIoSpaSignature|atomIoRetained|flushHotState|queueBunRefresh/,
			)
	}
	assert.deepEqual(errors, [])
	console.log(
		`${bun ? `Bun` : `Vite`} state definition HMR preserved the document, unchanged definitions and unrelated history. Family effects, selectors, live updates, timeline boundaries, and reload fallback passed.`,
	)
} finally {
	await browser?.close()
	await closeServer?.()
	await rm(directory, { recursive: true, force: true })
}
