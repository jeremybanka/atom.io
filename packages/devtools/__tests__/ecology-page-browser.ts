import assert from "node:assert/strict"
import { mkdir } from "node:fs/promises"
import { resolve } from "node:path"

import { build } from "esbuild"

import { launchBrowser, loadDevtoolsAssets } from "./browser-runtime.ts"

const fixture = resolve(import.meta.dirname, `fixtures/ecology-page`)
const bundle = await build({
	entryPoints: [resolve(fixture, `main.ts`)],
	bundle: true,
	write: false,
	tsconfigRaw: {},
	format: `iife`,
	platform: `browser`,
	conditions: [`development`],
	define: { "import.meta.env.DEV": `true` },
})
const browser = await launchBrowser({ softwareWebGL: true })
try {
	const page = await browser.newPage({
		viewport: { width: 1160, height: 950 },
		colorScheme: `dark`,
		reducedMotion: `reduce`,
	})
	const errors: string[] = []
	page.on(`pageerror`, (error) => {
		errors.push(error.message)
	})
	const url = `http://ecology.test`
	const assets = await loadDevtoolsAssets()
	await page.route(url + `/**`, (route) => {
		const asset = assets.get(new URL(route.request().url()).pathname)
		return route.fulfill(
			asset
				? { contentType: asset.type, body: asset.body }
				: {
						contentType: `text/html`,
						body: `<link rel="stylesheet" href="/devtools.css"><section id="shop"></section><section id="inspector"></section>`,
					},
		)
	})
	await page.goto(url)
	await page.addStyleTag({ path: resolve(fixture, `shop.css`) })
	await page.addScriptTag({ content: bundle.outputFiles[0].text })
	await page.getByRole(`button`, { name: `Page`, exact: true }).click()
	const inspector = page.locator(`ecology-page`)
	const states = inspector.locator(`[data-states] button`)
	const clickWord = async (word: string) => {
		await inspector
			.locator(`[data-plane] > span`)
			.filter({ hasText: new RegExp(`^` + word + `$`) })
			.click()
	}
	const name = (key: string) => states.filter({ hasText: key })
	await inspector.getByRole(`slider`).fill(`85`)
	await clickWord(`Stoneware`)
	await name(`stoneware`).waitFor()
	assert.equal(await name(`linen`).count(), 0)
	const wires = inspector.locator(`[data-field] > svg > path`)
	assert.equal(await wires.count(), 2)
	const output = process.env[`ECOLOGY_PAGE_SCREENSHOTS`]
	async function picture(filename: string) {
		if (!output) return
		await mkdir(output, { recursive: true })
		await page
			.locator(`#inspector`)
			.screenshot({ path: resolve(output, filename) })
	}
	await picture(`page-component.png`)
	await page.evaluate(() => {
		;(window as unknown as { pageFixture: { gift(): void } }).pageFixture.gift()
	})
	await name(`giftQuantity`).waitFor()
	assert.equal(await name(`stoneware`).count(), 0)
	await clickWord(`Subtotal`)
	await name(`subtotal`).click()
	await name(`linen`).waitFor()
	await name(`linen`).click()
	await inspector.getByText(/Consumers of quantity/).waitFor()
	assert.equal(
		await inspector.locator(`svg path[data-relation="dependency"]`).count(),
		1,
	)
	assert.equal(await wires.count(), 3)
	await picture(`page-state.png`)
	const spacing = inspector.getByRole(`slider`)
	await spacing.fill(`0`)
	await page.waitForFunction(
		() =>
			document
				.querySelector<HTMLElement>(`[data-surface]`)
				?.style.getPropertyValue(`--step`) === `0px`,
	)
	assert.equal(await spacing.inputValue(), `0`)
	await picture(`page-flat.png`)
	await clickWord(`Stoneware`)
	await name(`giftQuantity`).waitFor()
	assert.equal(await name(`linen`).count(), 0)
	// Property-only edits do not trigger a MutationObserver.
	await page
		.locator(`#shop article`)
		.first()
		.evaluate((row) => {
			const range = document.createElement(`input`)
			range.type = `range`
			row.append(range)
		})
	const sourceRange = page.locator(`#shop input[type=range]`)
	const projectedRange = inspector.locator(`[data-plane] input[type=range]`)
	await projectedRange.waitFor()
	assert.equal(await inspector.getByRole(`slider`).count(), 1)
	await sourceRange.fill(`72`)
	await page.waitForFunction(() =>
		[...document.querySelectorAll(`[data-plane] > span`)].some(
			(mark) => mark.shadowRoot?.querySelector(`input`)?.value === `72`,
		),
	)
	await page.locator(`#shop input[type=range]`).evaluate((input) => {
		input.remove()
	})
	await projectedRange.waitFor({ state: `detached` })
	// A deep z-index stays inside its ancestor's stacking context.
	await page
		.locator(`#shop article b`)
		.first()
		.evaluate((element) => {
			Object.assign(element.style, { position: `relative`, zIndex: `999999` })
		})
	await page.waitForFunction(() => {
		const planes = [...document.querySelectorAll(`ecology-page [data-plane]`)]
		const rank = (word: string) =>
			planes.findIndex((plane) =>
				[...plane.children].some((mark) => mark.textContent === word),
			)
		return rank(`Linen`) > rank(`$18`) && rank(`Linen`) < rank(`Subtotal`)
	})
	await page.evaluate(() => {
		;(
			window as unknown as { pageFixture: { dispose(): void } }
		).pageFixture.dispose()
	})
	await inspector.waitFor({ state: `detached` })
	assert.equal(
		await page.getByRole(`group`, { name: `Ecology view` }).count(),
		0,
	)
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
}
