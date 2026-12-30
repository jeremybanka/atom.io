declare global {
	interface Window {
		testNavigation: HTMLElement
		testLogo: HTMLElement
	}
}
import assert from "node:assert/strict"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { extname, join, resolve } from "node:path"

import { dev } from "astro"
import {
	type Browser,
	chromium,
	type FrameLocator,
	type Locator,
} from "playwright"

async function assertTabAbovePane(tab: Locator, pane: Locator): Promise<void> {
	const tabBox = await tab.boundingBox()
	const paneBox = await pane.boundingBox()
	assert.ok(tabBox && paneBox)
	assert.ok(tabBox.y < paneBox.y)
	assert.ok(tabBox.x >= paneBox.x)
	assert.ok(tabBox.x + tabBox.width <= paneBox.x + paneBox.width)
}

async function finishExhibitEntrance(exhibit: Locator): Promise<void> {
	await exhibit
		.locator(`iframe[data-exhibit-loaded]`)
		.evaluate(async (frame) => {
			await Promise.all(
				frame.getAnimations().map((animation) => animation.finished),
			)
		})
}

async function assertFrameworkLockup(
	preview: FrameLocator,
	name: string,
	asset = name.toLowerCase(),
): Promise<void> {
	const mark = preview.getByRole(`img`, { name, exact: true })
	await mark.evaluate((node) => (node as HTMLImageElement).decode())
	assert.equal(
		await mark.getAttribute(`src`),
		`/exhibit-frameworks/${asset}.svg`,
	)
	const markBox = await mark.boundingBox()
	const desktop = await preview.locator(`#preview`).boundingBox()
	assert.ok(markBox && desktop)
	assert.ok(
		Math.abs(desktop.x + desktop.width - markBox.x - markBox.width - 12) < 2,
	)
	assert.ok(
		Math.abs(desktop.y + desktop.height - markBox.y - markBox.height - 12) < 2,
	)
	if (asset === `react` || asset === `solid`) {
		for (const [colorScheme, blendMode, expectedFilter] of [
			[`light`, `multiply`, `none`],
			[`dark`, `screen`, `none`],
		] as const) {
			await mark.page().emulateMedia({ colorScheme })
			const styles = await mark.evaluate((node) => {
				const { mixBlendMode, filter } = getComputedStyle(node)
				return [mixBlendMode, filter]
			})
			assert.deepEqual(styles, [blendMode, expectedFilter])
		}
		await mark.page().emulateMedia({ colorScheme: null })
	}
}

const directory = resolve(
	import.meta.dirname,
	`../.cloudflare/output/v1/workers/default/assets`,
)
const server = createServer(async (request, response) => {
	const pathname = decodeURIComponent(
		new URL(request.url ?? `/`, `http://localhost`).pathname,
	)
	const file = resolve(
		directory,
		`.${pathname}${extname(pathname) ? `` : `${pathname.endsWith(`/`) ? `` : `/`}index.html`}`,
	)
	if (!file.startsWith(`${directory}/`)) {
		response.writeHead(403).end()
		return
	}
	try {
		const data = await readFile(file)
		if (
			pathname.startsWith(`/_astro/`) ||
			pathname.startsWith(`/exhibit-data/trails/`)
		) {
			response.setHeader(`access-control-allow-origin`, `*`)
		}
		response.setHeader(
			`content-type`,
			{
				".html": `text/html`,
				".js": `application/javascript`,
				".json": `application/json`,
				".css": `text/css`,
				".svg": `image/svg+xml`,
			}[extname(file)] ?? `application/octet-stream`,
		)
		response.end(data)
	} catch {
		response.writeHead(404).end()
	}
})
let browser: Browser | undefined
let devServer: Awaited<ReturnType<typeof dev>> | undefined
let cacheDir: string | undefined
try {
	if (process.argv.includes(`--dev`)) {
		cacheDir = await mkdtemp(join(tmpdir(), `spa-site-dev-`))
		devServer = await dev({
			root: resolve(import.meta.dirname, `..`),
			server: { host: `127.0.0.1`, port: 0 },
			vite: { cacheDir },
			logLevel: `error`,
		})
	} else {
		assert.match(
			await readFile(join(directory, `_headers`), `utf8`),
			/^\/exhibit-data\/trails\/\*\n\s+Access-Control-Allow-Origin: \*$/m,
		)
		await new Promise<void>((ready) => server.listen(0, `127.0.0.1`, ready))
	}
	browser = await chromium.launch({
		args: [`--enable-unsafe-swiftshader`],
		executablePath: process.env[`PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH`],
	})
	const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
	const errors: string[] = []
	const iframeRequests: string[] = []
	page.on(`request`, (request) => {
		if (request.isNavigationRequest() && request.frame().parentFrame()) {
			iframeRequests.push(request.url())
		}
	})
	page.on(`pageerror`, (error) => {
		errors.push(error.message)
		console.error(error)
	})
	page.on(`console`, (message) => {
		if (message.type() === `error`) {
			errors.push(message.text())
			console.error(message.text())
		}
	})
	const base = `http://127.0.0.1:${devServer?.address.port ?? (server.address() as AddressInfo).port}`
	await page.context().grantPermissions([`clipboard-read`, `clipboard-write`])
	await page.goto(`${base}/docs/typesafe-router`)
	const nginx = page.locator(`#nginx-static-hosting-conf`)
	const nginxCopy = nginx
		.locator(`exhibit-header`)
		.getByRole(`button`, { name: `Copy code` })
	const nginxWidths = await nginx.evaluate((node) => [
		node.clientWidth,
		node.querySelector(`exhibit-source-pane pre`)!.clientWidth,
	])
	assert.ok(nginxWidths[0] > 580)
	assert.equal(nginxWidths[1], nginxWidths[0])
	await nginxCopy.click()
	await page.waitForFunction(
		async (expected) => (await navigator.clipboard.readText()) === expected,
		await nginx.locator(`pre code`).textContent(),
	)

	await page.goto(`${base}/docs/atom-io`)
	const exhibit = page.locator(`#use-a-selector-ts`)
	const code = exhibit.getByRole(`tab`, { name: `Code` })
	const ecology = exhibit.getByRole(`tab`, { name: `Ecology` })
	const frame = exhibit.frameLocator(`iframe`)
	const codePane = exhibit.locator(`pre`)
	const copy = exhibit.getByRole(`button`, { name: `Copy code` })
	const codeWidth = (await codePane.boundingBox())!.width
	assert.ok(codeWidth > 580)
	assert.equal(codeWidth, await exhibit.evaluate((node) => node.clientWidth))
	assert.equal(
		await exhibit.locator(`exhibit-header > [data-copy-code]`).count(),
		1,
	)
	const codeHeight = await codePane.evaluate((node) => {
		const style = getComputedStyle(node)
		const height = node.getBoundingClientRect().height
		const lineHeight = parseFloat(style.lineHeight)
		const minimum =
			19 * lineHeight +
			parseFloat(style.paddingTop) +
			parseFloat(style.paddingBottom)
		return { height, lineHeight, minimum }
	})
	assert.equal(codeHeight.lineHeight, 18)
	assert.ok(codeHeight.height >= codeHeight.minimum)
	assert.equal(await exhibit.locator(`iframe`).count(), 0)
	assert.equal(await code.getAttribute(`aria-selected`), `true`)
	await copy.click()
	await page.waitForFunction(
		async (expected) => (await navigator.clipboard.readText()) === expected,
		await codePane.locator(`code`).textContent(),
	)
	await code.focus()
	await code.press(`ArrowRight`)
	assert.equal(await ecology.getAttribute(`aria-selected`), `true`)
	assert.equal(await codePane.isVisible(), false)
	assert.equal(await copy.isVisible(), false)
	assert.equal(
		(await exhibit.locator(`iframe`).boundingBox())?.height,
		codeHeight.height,
	)
	const quotient = frame.locator(`ecology-editor input[aria-label="quotient"]`)
	await quotient.waitFor()
	assert.equal(await quotient.inputValue(), `2`)
	assert.equal(
		await frame
			.locator(`ecology-panel`)
			.evaluate(
				(panel) => panel.getBoundingClientRect().height <= window.innerHeight,
			),
		true,
	)
	assert.equal(
		await frame.locator(`html`).evaluate(() => window.origin),
		devServer ? base : `null`,
	)
	const trail = page.locator(`#loadable-selector-ts`)
	await trail.getByRole(`tab`, { name: `Ecology` }).click()
	const trailFrame = trail.frameLocator(`iframe`)
	const generateDistance = trailFrame.getByRole(`button`, {
		name: `Observe trailDistanceKm`,
		exact: true,
	})
	await generateDistance.waitFor()
	if (!devServer) {
		const policy = `meta[http-equiv="Content-Security-Policy"]`
		assert.equal(
			await trailFrame.locator(policy).getAttribute(`content`),
			`connect-src ${base}/exhibit-data/trails/`,
		)
		assert.equal(
			await frame.locator(policy).getAttribute(`content`),
			`connect-src 'none'`,
		)
	}
	const trailDocument = (await (
		await trail.locator(`iframe`).elementHandle()
	).contentFrame())!
	const expectTrail = async (
		id: string,
		distance: string,
		action: () => Promise<void>,
	) => {
		const [response] = await Promise.all([
			page.waitForResponse(`${base}/exhibit-data/trails/${id}.json`),
			action(),
		])
		assert.ok(response.ok())
		await trailDocument.waitForFunction(
			(expected) =>
				document.querySelector<HTMLInputElement>(
					`ecology-editor input[aria-label="trailDistanceKm"]`,
				)?.value === expected,
			distance,
		)
	}
	await expectTrail(`lake-loop`, `4.2`, () => generateDistance.click())
	await expectTrail(`ridge-trail`, `7.8`, () =>
		trailFrame
			.getByRole(`textbox`, { name: `trailId`, exact: true })
			.fill(`ridge-trail`),
	)
	console.log(`Loadable selector fetched both trail records.`)
	const declaration = page.locator(`#declare-a-selector-ts`)
	const declarationHeight = (await declaration.locator(`pre`).boundingBox())!
		.height
	assert.ok(declarationHeight > codeHeight.height)
	await declaration.getByRole(`tab`, { name: `Ecology` }).click()
	assert.equal(
		(await declaration.locator(`iframe`).boundingBox())?.height,
		declarationHeight,
	)
	await declaration
		.frameLocator(`iframe`)
		.getByRole(`button`, { name: `Observe quotient`, exact: true })
		.waitFor()
	const namedSilo = page.locator(`#use-a-timeline-family-in-a-silo-ts`)
	await namedSilo.getByRole(`tab`, { name: `Ecology` }).click()
	await namedSilo
		.frameLocator(`iframe`)
		.locator(`ecology-editor button[data-graph-id="family:glyphName"]`)
		.waitFor()
	await ecology.focus()
	await ecology.press(`Home`)
	assert.equal(await exhibit.locator(`iframe`).count(), 1)
	assert.equal(await exhibit.locator(`iframe`).isVisible(), false)
	assert.equal(await code.getAttribute(`aria-selected`), `true`)
	assert.equal((await codePane.boundingBox())?.height, codeHeight.height)
	await page.setViewportSize({ width: 390, height: 844 })
	assert.equal(await ecology.locator(`span`).isVisible(), false)
	const mobileCode = await page
		.locator(`#edit-a-selector-tsx`)
		.evaluate((node) => {
			const pre = node.querySelector(`exhibit-source-pane pre`)!
			const header = node.querySelector(`exhibit-header`)!
			const copyButton = header.querySelector(`[data-copy-code]`)!
			const position = () => {
				const button = copyButton.getBoundingClientRect()
				const bounds = header.getBoundingClientRect()
				return {
					top: button.top - bounds.top,
					right: bounds.right - button.right,
				}
			}
			const initialPosition = position()
			pre.scrollLeft = pre.scrollWidth
			return {
				before: initialPosition,
				after: position(),
				scrollOffset: pre.scrollLeft,
				codeWidth: pre.clientWidth,
				frameWidth: node.clientWidth,
			}
		})
	assert.equal(mobileCode.codeWidth, mobileCode.frameWidth)
	assert.ok(mobileCode.before.top >= 0 && mobileCode.before.top < 5)
	assert.ok(mobileCode.before.right > 0 && mobileCode.before.right < 10)
	assert.ok(mobileCode.scrollOffset > 0)
	assert.deepEqual(mobileCode.after, mobileCode.before)
	await page.setViewportSize({ width: 1440, height: 1000 })

	await page.goto(`${base}/docs/spa/motion`)
	const motionSetup = page.locator(`#motion-basic-main-tsx`)
	await motionSetup.getByRole(`tab`, { name: `Ecology` }).click()
	const motionFrame = motionSetup.frameLocator(`iframe`)
	await motionFrame
		.locator(`ecology-editor`)
		.getByRole(`button`, { name: `targetX`, exact: true })
		.waitFor()
	assert.equal(
		await motionFrame.locator(`#app p`).textContent(),
		`An animated paragraph.`,
	)
	assert.equal(await motionFrame.locator(`#app`).isVisible(), false)

	const sharedIdentity = page.locator(`#layout-tsx`)
	await sharedIdentity.getByRole(`tab`, { name: `Preview` }).click()
	const readiness = sharedIdentity.frameLocator(`iframe`)
	const waiting = readiness.getByRole(`group`, { name: `Waiting`, exact: true })
	const ready = readiness.getByRole(`group`, { name: `Ready`, exact: true })
	await waiting.waitFor()
	const groupSizes = () =>
		readiness
			.locator(`preview-mount fieldset`)
			.evaluateAll((groups: HTMLFieldSetElement[]) =>
				groups.map((group) => [group.offsetWidth, group.offsetHeight]),
			)
	const initialSizes = await groupSizes()
	await waiting.getByRole(`button`, { name: `Ada`, exact: true }).click()
	await ready.getByRole(`button`, { name: `Ada`, exact: true }).waitFor()
	assert.deepEqual(await groupSizes(), initialSizes)
	await ready.getByRole(`button`, { name: `Ada`, exact: true }).click()
	await waiting.getByRole(`button`, { name: `Ada`, exact: true }).waitFor()
	assert.deepEqual(await groupSizes(), initialSizes)
	console.log(`Shared identity preview group sizes stayed fixed.`)

	await page.goto(`${base}/docs/web`)
	const storage = page.locator(`#sync-with-local-storage-ts`)
	const storageEcology = storage.getByRole(`tab`, { name: `Ecology` })
	await storageEcology.click()
	const storageFrame = storage.frameLocator(`iframe`)
	const sidebar = storageFrame
		.locator(`ecology-editor`)
		.getByRole(`button`, { name: `sidebarOpen`, exact: true })
	await sidebar.waitFor()
	assert.equal(
		await storageFrame.locator(`html`).evaluate(() => {
			localStorage.setItem(`exhibit-test`, `local`)
			return sessionStorage.getItem(`exhibit-test`)
		}),
		null,
	)
	assert.equal(
		await page.evaluate(() => localStorage.getItem(`exhibit-test`)),
		null,
	)
	await storage.getByRole(`tab`, { name: `Code` }).click()
	await storageEcology.click()
	await sidebar.waitFor()
	assert.equal(
		await storageFrame
			.locator(`html`)
			.evaluate(() => localStorage.getItem(`exhibit-test`)),
		`local`,
	)

	assert.deepEqual(errors, [])
	console.log(`Exhibit ecology browser checks passed.`)

	await page.setViewportSize({ width: 1700, height: 1100 })
	await page.goto(`${base}/docs/atom-io`)
	const division = page.locator(`#edit-a-selector-tsx`)
	const divisionCode = division.getByRole(`tab`, { name: `Code` })
	const divisionEcology = division.getByRole(`tab`, { name: `Ecology` })
	const divisionPreview = division.getByRole(`tab`, { name: `Preview` })
	const divisionSource = division.locator(`exhibit-source-pane`)
	const divisionFrame = division.frameLocator(`iframe`)
	const ecologyPane = divisionFrame.locator(`#ecology`)
	const previewPane = divisionFrame.locator(`#preview`)
	await page.locator(`#edit-a-selector-tsx[data-exhibit-layout="two"]`).waitFor()
	assert.equal(await division.locator(`iframe`).count(), 0)
	await division.scrollIntoViewIfNeeded()
	await ecologyPane.waitFor()
	assert.equal(await division.getAttribute(`data-exhibit-layout`), `two`)
	assert.equal(await previewPane.isVisible(), false)
	await assertTabAbovePane(divisionCode, divisionSource)
	await assertTabAbovePane(divisionEcology, ecologyPane)
	await assertTabAbovePane(divisionPreview, ecologyPane)
	const divisionCopy = division.getByRole(`button`, { name: `Copy code` })
	const splitCopy = (await divisionCopy.boundingBox())!
	const splitSource = (await divisionSource.boundingBox())!
	assert.equal(splitCopy.y - splitSource.y, 5)
	assert.equal(
		splitSource.x + splitSource.width - splitCopy.x - splitCopy.width,
		5,
	)
	await divisionCopy.click()
	await page.waitForFunction(
		async (expected) => (await navigator.clipboard.readText()) === expected,
		await divisionSource.locator(`pre code`).textContent(),
	)

	await page.setViewportSize({ width: 2200, height: 1100 })
	await page.goto(`${base}/docs/atom-io`)
	await division.scrollIntoViewIfNeeded()
	const divisor = divisionFrame.locator(
		`ecology-editor input[aria-label="divisor"]`,
	)
	const previewDivisor = divisionFrame.getByText(`Divisor: 3`, { exact: true })
	const increaseDivisor = divisionFrame.getByRole(`button`, {
		name: `Increase divisor`,
	})
	await divisor.waitFor()
	await increaseDivisor.waitFor()
	assert.equal(await division.getAttribute(`data-exhibit-layout`), `three`)
	assert.equal(
		await page.locator(`#use-a-selector-ts`).getAttribute(`data-exhibit-layout`),
		`two`,
	)
	const cappedCode = (await codePane.boundingBox())!
	const adjacentPane = (await exhibit
		.locator(`exhibit-live-pane`)
		.boundingBox())!
	assert.equal(cappedCode.width, 580)
	assert.equal(cappedCode.x + cappedCode.width, adjacentPane.x)
	assert.equal(await divisor.inputValue(), `2`)
	await assertTabAbovePane(divisionCode, divisionSource)
	await assertTabAbovePane(divisionEcology, ecologyPane)
	await assertTabAbovePane(divisionPreview, previewPane)
	const sandbox = await division.locator(`iframe`).elementHandle()
	assert.ok(
		await sandbox.evaluate((iframe) => {
			const { right, bottom } = iframe
				.closest(`exhibit-frame`)!
				.getBoundingClientRect()
			return (
				document.elementFromPoint(right - 8, bottom - 8) === iframe &&
				document.elementFromPoint(right - 1.25, bottom - 1.25) !== iframe
			)
		}),
		`The exhibit frame must clip the iframe at its rounded corner`,
	)
	const liveDocument = (await sandbox.contentFrame())!
	await increaseDivisor.click()
	await previewDivisor.waitFor()
	await liveDocument.waitForFunction(
		() =>
			document.querySelector<HTMLInputElement>(
				`ecology-editor input[aria-label="divisor"]`,
			)?.value === `3`,
	)
	assert.equal(
		await divisionFrame.getByText(`Quotient: 4`, { exact: true }).isVisible(),
		true,
	)
	await divisionPreview.click()
	const previewBackgrounds = new Set<string>()
	for (const colorScheme of [`light`, `dark`] as const) {
		await page.emulateMedia({ colorScheme })
		const border = await division.evaluate(
			(node) => getComputedStyle(node).borderInlineStart,
		)
		assert.equal(border, `1px solid rgba(85, 85, 85, 0.333)`)
		for (const pane of [division.locator(`exhibit-live-pane`), previewPane]) {
			assert.equal(
				await pane.evaluate((node) => getComputedStyle(node).borderInlineStart),
				border,
			)
		}
		const label = await divisionPreview
			.locator(`span`)
			.evaluate((node) => getComputedStyle(node).color)
		assert.equal(
			label,
			await divisionCode.evaluate((node) => getComputedStyle(node).color),
		)
		const strokes = await divisionPreview
			.locator(`svg > *`)
			.evaluateAll((shapes) =>
				shapes.map((node) => getComputedStyle(node).stroke),
			)
		assert.deepEqual(strokes, [label, label])
		const desktopColor = await previewPane.evaluate(
			(node) => getComputedStyle(node).backgroundColor,
		)
		const tabColors = await divisionPreview.evaluate((tab) => {
			const { backgroundColor, borderBottomColor } = getComputedStyle(tab)
			return [backgroundColor, borderBottomColor]
		})
		assert.deepEqual(tabColors, [desktopColor, desktopColor])
		previewBackgrounds.add(desktopColor)
	}
	assert.equal(previewBackgrounds.size, 2)
	await page.emulateMedia({ colorScheme: null })
	await divisionCode.click()
	assert.equal(await division.getAttribute(`data-exhibit-layout`), `three`)
	assert.ok(await previewPane.isVisible())
	assert.ok(await ecologyPane.isVisible())

	await page.setViewportSize({ width: 1700, height: 1000 })
	await divisionFrame.locator(`#ecology`).waitFor({ state: `hidden` })
	assert.equal(await division.getAttribute(`data-exhibit-layout`), `two`)
	assert.ok(await division.locator(`pre`).isVisible())
	await divisionEcology.click()
	await divisor.waitFor()
	assert.equal(await divisor.inputValue(), `3`)
	assert.equal(await previewPane.isVisible(), false)
	await divisionCode.click()
	assert.equal(await division.getAttribute(`data-exhibit-layout`), `two`)
	assert.equal(await divisor.inputValue(), `3`)
	await divisionEcology.click()

	await page.setViewportSize({ width: 1440, height: 1000 })
	await divisionSource.waitFor({ state: `hidden` })
	assert.equal(await division.getAttribute(`data-exhibit-layout`), `one`)
	await divisionCode.click()
	assert.equal(await division.locator(`iframe`).isVisible(), false)
	await divisionPreview.click()
	await previewDivisor.waitFor()
	assert.equal(await division.locator(`iframe`).count(), 1)
	assert.equal(await sandbox.evaluate((node) => node.isConnected), true)
	console.log(`Shared exhibit store and responsive layout checks passed.`)

	await page.goto(`${base}/docs/you-dont-need-use-effect`)
	const draftExamples = [
		[`02-identity-before-reset-identity-after-rendering-tsx`, ``],
		[`02-identity-after-give-each-document-its-own-state-tsx`, `First draft`],
	] as const
	for (const [id, restoredDraft] of draftExamples) {
		const editor = page.locator(`exhibit-frame[id="${id}"]`)
		await editor.getByRole(`tab`, { name: `Preview` }).click()
		const draftFrame = editor.frameLocator(`iframe`)
		const picker = draftFrame.getByRole(`combobox`, { name: `Document` })
		const firstDraft = draftFrame.getByRole(`textbox`, { name: `Document A` })
		const secondDraft = draftFrame.getByRole(`textbox`, { name: `Document B` })
		await firstDraft.fill(`First draft`)
		await picker.selectOption(`Document B`)
		assert.equal(await secondDraft.inputValue(), ``)
		await secondDraft.fill(`Second draft`)
		await picker.selectOption(`Document A`)
		assert.equal(await firstDraft.inputValue(), restoredDraft)
	}
	assert.deepEqual(errors, [])
	console.log(`Document identity preview checks passed.`)

	await page.goto(`${base}/docs/react`)
	const counter = page.locator(`#counter-preview-tsx`)
	assert.deepEqual(
		await counter
			.getByRole(`tab`)
			.evaluateAll((tabs) => tabs.map((tab) => tab.getAttribute(`aria-label`))),
		[`Code`, `Ecology`, `Preview`],
	)
	assert.equal(await counter.locator(`iframe`).count(), 0)
	const counterHeight = (await counter.boundingBox())!.height
	await counter.getByRole(`tab`, { name: `Code` }).press(`End`)
	const preview = counter.frameLocator(`iframe`)
	await assertFrameworkLockup(preview, `React`)
	const count = preview.getByRole(`spinbutton`, { name: `Count` })
	assert.equal(await count.inputValue(), `0`)
	await preview.getByRole(`button`, { name: `Add`, exact: true }).click()
	assert.equal(await count.inputValue(), `1`)
	assert.equal(
		await count.evaluate((input) => getComputedStyle(input).backgroundColor),
		`rgb(255, 255, 255)`,
	)
	assert.equal((await counter.boundingBox())?.height, counterHeight)
	await counter.getByRole(`tab`, { name: `Code` }).click()
	assert.equal(await counter.locator(`iframe`).count(), 1)
	assert.equal(await counter.locator(`iframe`).isVisible(), false)
	await counter.getByRole(`tab`, { name: `Preview` }).click()
	assert.equal(await count.inputValue(), `1`)

	const workspace = page.locator(`#silo-store-providers-tsx`)
	await workspace.getByRole(`tab`, { name: `Ecology` }).click()
	await workspace
		.frameLocator(`iframe`)
		.locator(`ecology-editor`)
		.getByRole(`button`, { name: `title`, exact: true })
		.waitFor()
	await workspace.getByRole(`tab`, { name: `Preview` }).click()
	const documentPreview = workspace.frameLocator(`iframe`)
	const leftTitle = documentPreview.getByRole(`textbox`, {
		name: `Left document title`,
	})
	const rightTitle = documentPreview.getByRole(`textbox`, {
		name: `Right document title`,
	})
	await leftTitle.fill(`Edited title`)
	assert.equal(await leftTitle.inputValue(), `Edited title`)
	assert.equal(await rightTitle.inputValue(), `Untitled`)
	await workspace.getByRole(`tab`, { name: `Ecology` }).click()
	const graphTitle = documentPreview.locator(
		`ecology-editor input[aria-label="title"]`,
	)
	await graphTitle.waitFor()
	assert.equal(await graphTitle.inputValue(), `Edited title`)
	assert.deepEqual(errors, [])
	console.log(`Exhibit React preview browser checks passed.`)

	await page.addInitScript(() => {
		const animate = Element.prototype.animate
		Element.prototype.animate = function (this: Element, keyframes, options) {
			const animation = animate.call(this, keyframes, options)
			if (this instanceof HTMLIFrameElement) {
				const effect = animation.effect as KeyframeEffect
				this.setAttribute(
					`data-test-entrance`,
					JSON.stringify({
						duration: effect.getTiming().duration,
						opacity: effect
							.getKeyframes()
							.map((keyframe) => Number(keyframe[`opacity`])),
					}),
				)
			}
			return animation
		}
	})
	await page.goto(`${base}/docs/spa/`)
	const onMount = page.locator(`#on-mount-tsx`)
	const mountTab = onMount.getByRole(`tab`, { name: `Preview` })
	const mountFrame = onMount.locator(`iframe`)
	const continuePreview = Promise.withResolvers<void>()
	await page.emulateMedia({ reducedMotion: `no-preference` })
	await page.route(
		(url) =>
			url.pathname === `/exhibit-sandbox` &&
			url.searchParams.get(`view`) === `preview`,
		async (route) => {
			await continuePreview.promise
			await route.continue()
		},
		{ times: 1 },
	)
	const loadingColors = new Set<string>()
	try {
		await mountTab.click()
		for (const colorScheme of [`light`, `dark`] as const) {
			await page.emulateMedia({ colorScheme })
			const background = await onMount
				.locator(`exhibit-live-pane`)
				.evaluate((pane) => getComputedStyle(pane).backgroundColor)
			assert.equal(
				background,
				await mountTab.evaluate((tab) => getComputedStyle(tab).backgroundColor),
			)
			loadingColors.add(background)
		}
		assert.equal(loadingColors.size, 2)
		assert.equal(
			await mountFrame.evaluate((iframe) => getComputedStyle(iframe).opacity),
			`0`,
		)
	} finally {
		continuePreview.resolve()
		await page.emulateMedia({ colorScheme: null })
	}
	await finishExhibitEntrance(onMount)
	assert.equal(
		await mountFrame.getAttribute(`data-test-entrance`),
		`{"duration":250,"opacity":[0,1]}`,
	)
	const searchPreview = onMount.frameLocator(`iframe`)
	await searchPreview.getByRole(`button`, { name: `Open search` }).click()
	const searchExample = searchPreview.getByRole(`textbox`, {
		name: `Search products`,
	})
	assert.ok(await searchExample.evaluate((input) => input.matches(`:focus`)))
	assert.match(
		await searchExample.evaluate((input) => getComputedStyle(input).fontFamily),
		/^Verdana\b/,
	)
	assert.match(
		await onMount
			.locator(`pre code span`)
			.first()
			.evaluate((token) => getComputedStyle(token).fontFamily),
		/^Theia\b/,
	)
	await onMount.getByRole(`tab`, { name: `Code` }).click()
	await mountTab.click()
	assert.equal(
		await mountFrame.evaluate((iframe) => iframe.getAnimations().length),
		0,
	)

	const loadable = page.locator(`#use-loadable-tsx`)
	const loadableFrame = loadable.frameLocator(`iframe`)
	const accountNamePreview = loadableFrame.getByRole(`region`, {
		name: `Component preview`,
	})
	await loadable.getByRole(`tab`, { name: `Preview` }).click()
	await accountNamePreview.getByText(`Loading your account…`).waitFor()
	await accountNamePreview.getByText(`Ada Lovelace`, { exact: true }).waitFor()

	await page.reload()
	await loadable.getByRole(`tab`, { name: `Ecology` }).click()
	await loadableFrame
		.getByRole(`button`, { name: `Observe accountName` })
		.click()
	const accountName = loadableFrame.getByRole(`textbox`, { name: `accountName` })
	await accountName.waitFor()
	assert.equal(await accountName.inputValue(), `Ada Lovelace`)
	assert.deepEqual(errors, [])

	await page.emulateMedia({ reducedMotion: `reduce` })
	await page.goto(`${base}/docs/spa/vite`)
	const spaCounter = page.locator(`#counter-tsx`)
	await spaCounter.getByRole(`tab`, { name: `Preview` }).click()
	const spaPreview = spaCounter.frameLocator(`iframe`)
	await spaCounter.locator(`iframe[data-exhibit-loaded]`).waitFor()
	assert.equal(
		await spaCounter.locator(`iframe`).getAttribute(`data-test-entrance`),
		null,
	)
	await page.emulateMedia({ reducedMotion: null })
	await assertFrameworkLockup(spaPreview, `@atom.io/spa`, `spa`)
	await spaPreview.getByRole(`button`, { name: `Count: 0` }).click()
	await spaPreview.getByRole(`button`, { name: `Count: 1` }).waitFor()
	await spaCounter.getByRole(`tab`, { name: `Code` }).click()
	assert.equal(await spaCounter.locator(`iframe`).count(), 1)
	assert.equal(await spaCounter.locator(`iframe`).isVisible(), false)

	await page.goto(`${base}/docs/solid`)
	const solidCounter = page.locator(`#counter-preview-tsx`)
	await solidCounter.getByRole(`tab`, { name: `Preview` }).click()
	const solidPreview = solidCounter.frameLocator(`iframe`)
	await assertFrameworkLockup(solidPreview, `Solid`)
	await solidPreview.getByText(`Count: 0`, { exact: true }).waitFor()
	await solidPreview.getByRole(`button`, { name: `Add` }).click()
	await solidPreview.getByText(`Count: 1`, { exact: true }).waitFor()
	await solidPreview.getByRole(`button`, { name: `Reset` }).click()
	await solidPreview.getByText(`Count: 0`, { exact: true }).waitFor()
	assert.deepEqual(errors, [])
	console.log(`Exhibit SPA and Solid preview browser checks passed.`)

	iframeRequests.length = 0
	await page.goto(`${base}/docs/getting-started`)
	assert.equal(await page.locator(`#install-sh [role="tab"]`).count(), 0)
	await page.waitForFunction(
		() =>
			document.querySelectorAll<HTMLElement>(`astro-island:not([ssr])`)
				.length === 3,
	)
	await page.waitForFunction(
		() => document.querySelectorAll<HTMLElement>(`on-this-page a`).length > 0,
	)
	assert.equal(
		await page.locator(`docs-navigation`).getAttribute(`data-pathname`),
		`/docs/getting-started`,
	)
	assert.equal(
		await page
			.locator(`exhibit-frame pre code`)
			.first()
			.textContent()
			.then((value) => Boolean(value?.length)),
		true,
	)
	const copiedCode = await page
		.locator(`exhibit-frame pre code`)
		.first()
		.textContent()
	await page.getByRole(`button`, { name: `Copy code` }).first().click()
	await page.waitForFunction(
		async (expected) => (await navigator.clipboard.readText()) === expected,
		copiedCode,
	)
	await page.locator(`brand-mark[data-variant="mark"] canvas`).waitFor()
	await page.evaluate(() => {
		window.testNavigation =
			document.querySelector<HTMLElement>(`docs-navigation`)!
		window.testLogo = document.querySelector<HTMLElement>(
			`brand-mark[data-variant="mark"] canvas`,
		)!
	})
	await page.keyboard.press(`Control+Shift+A`)
	await page
		.locator(`[data-testid="atom-io-devtools"]`)
		.waitFor({ state: `visible` })
	const toggle = page.locator(`input[aria-label="menuToggle"]`)
	await toggle.check()
	await page.waitForFunction(
		() =>
			document
				.querySelector<HTMLElement>(`site-directory`)
				?.getAttribute(`data-user-has-toggled`) === `true`,
	)
	const panel = page.locator(`[data-testid="atom-io-devtools"]`)
	const debuggerContent = panel.locator(`debugger-content`)
	const readTypography = (element: Element) => {
		const { font, color } = getComputedStyle(element)
		return { font, color }
	}
	assert.deepEqual(
		await debuggerContent.evaluate(readTypography),
		await panel.evaluate(readTypography),
		`Debugger content must inherit the panel's font and color`,
	)
	await panel.getByRole(`tab`, { name: `atoms`, exact: true }).click()
	await page.locator(`button[aria-label="Expand headings"]`).click()
	await page.locator(`button[aria-label="Expand 0"]`).click()
	const rowHeights = await panel
		.locator(`state-leaf > json-editor > editor-row`)
		.evaluateAll((rows) => rows.map((row) => row.getBoundingClientRect().height))
	assert.ok(rowHeights.length >= 4)
	assert.ok(
		rowHeights.every((height) => height === 22),
		`State rows must retain the original 22px density: ${rowHeights.join(`, `)}`,
	)
	const nestedHeights = await panel
		.locator(`json-property > json-editor > editor-row`)
		.evaluateAll((rows) => rows.map((row) => row.getBoundingClientRect().height))
	assert.ok(nestedHeights.length > 20)
	assert.ok(
		nestedHeights.every((height) => height === 21),
		`Nested JSON rows must be 21px: ${nestedHeights.join(`, `)}`,
	)
	assert.equal(
		await panel
			.locator(`debugger-toolbar`)
			.evaluate(
				(element: HTMLElement) => element.getBoundingClientRect().height,
			),
		6 + 36 + 4 + 32,
		`The toolbar must fit its top padding, title row, gap, and tabs`,
	)
	await page.emulateMedia({ colorScheme: `dark` })
	assert.equal(
		await debuggerContent.evaluate(
			(element: HTMLElement) => getComputedStyle(element).backgroundColor,
		),
		`color(srgb 0.0666667 0.0666667 0.0666667 / 0.92)`,
	)
	await panel.screenshot({ path: `/tmp/devtools-dense-dark.png` })
	await page.emulateMedia({ colorScheme: `light` })
	assert.equal(
		await debuggerContent.evaluate(
			(element: HTMLElement) => getComputedStyle(element).backgroundColor,
		),
		`color(srgb 0.976471 0.976471 0.976471 / 0.92)`,
	)
	await panel.screenshot({ path: `/tmp/devtools-dense-light.png` })
	const initialPanel = await panel.boundingBox()
	assert.ok(initialPanel)
	const waitForOffset = (dx: number, dy: number) =>
		page.waitForFunction(
			([x, y]) => {
				const rect = document
					.querySelector<HTMLElement>(`[data-testid="atom-io-devtools"]`)!
					.getBoundingClientRect()
				return Math.abs(rect.x - x) < 1 && Math.abs(rect.y - y) < 1
			},
			[initialPanel.x + dx, initialPanel.y + dy],
		)
	const handle = page.locator(`button[aria-label="Move debugger"]`)
	const bounds = await handle.boundingBox()
	if (!bounds) throw new Error(`Missing bounds`)
	await page.mouse.move(
		bounds.x + bounds.width / 2,
		bounds.y + bounds.height / 2,
	)
	await page.mouse.down()
	await page.mouse.move(
		bounds.x + bounds.width / 2 - 40,
		bounds.y + bounds.height / 2 - 30,
		{ steps: 4 },
	)
	await page.mouse.up()
	await waitForOffset(-40, -30)
	await handle.focus()
	await page.keyboard.press(`ArrowLeft`)
	await waitForOffset(-50, -30)

	await page.screenshot({
		path: `/tmp/spa-site-desktop.png`,
		fullPage: false,
	})
	await page.keyboard.press(`Control+Shift+A`)
	await page.locator(`site-directory a[href="/docs/concepts"]`).click()
	await page.waitForURL(`**/docs/concepts`)
	await page.waitForFunction(
		() =>
			document
				.querySelector<HTMLElement>(`docs-navigation`)
				?.getAttribute(`data-pathname`) === `/docs/concepts`,
	)
	assert.equal(
		await page.evaluate(
			() =>
				window.testNavigation ===
				document.querySelector<HTMLElement>(`docs-navigation`)!,
		),
		true,
	)
	assert.equal(
		await page.evaluate(
			() =>
				window.testLogo ===
				document.querySelector<HTMLElement>(
					`brand-mark[data-variant="mark"] canvas`,
				)!,
		),
		true,
	)
	await page.waitForFunction(
		() =>
			document.querySelector<HTMLElement>(`on-this-page a`)?.textContent !== ``,
	)
	await page.keyboard.press(`Control+Shift+A`)
	await toggle.uncheck()
	await page.keyboard.press(`Control+Shift+A`)
	await page.setViewportSize({ width: 390, height: 844 })
	await page.locator(`menu-toggle button`).click()
	await page.waitForFunction(
		() =>
			document
				.querySelector<HTMLElement>(`site-directory`)
				?.getAttribute(`data-user-has-toggled`) === `true`,
	)
	await page.screenshot({
		path: `/tmp/spa-site-mobile.png`,
		fullPage: false,
	})
	await page.locator(`app-shell > header a[href="/"]`).click()
	await page.waitForURL(`${base}/`)
	await page.waitForFunction(
		() => document.querySelectorAll(`brand-mark canvas`).length === 2,
	)
	await page.locator(`app-shell > header a[href="/docs"]`).click()
	await page.waitForURL(`${base}/docs`)
	await page.waitForFunction(
		() =>
			document
				.querySelector<HTMLElement>(`docs-navigation`)
				?.getAttribute(`data-pathname`) === `/docs`,
	)
	assert.equal(
		await page.evaluate(
			() =>
				window.testNavigation ===
				document.querySelector<HTMLElement>(`docs-navigation`)!,
		),
		false,
	)
	assert.equal(
		await page.evaluate(
			() =>
				window.testLogo ===
				document.querySelector<HTMLElement>(
					`brand-mark[data-variant="mark"] canvas`,
				)!,
		),
		true,
	)
	await page.reload()
	await page.waitForFunction(
		() =>
			document.querySelectorAll<HTMLElement>(`astro-island:not([ssr])`)
				.length === 3,
	)
	assert.deepEqual(errors, [])
	assert.deepEqual(
		iframeRequests,
		[],
		`Navigation must not mount hidden copies of the page`,
	)
	console.log(
		`Site browser checks passed: compact rows and themes, hydration, code copying, shared-store editing, pointer dragging, persisted navigation, mobile menu, Three.js lifecycle, fresh navigation, reload.`,
	)
} finally {
	await browser?.close()
	if (devServer) await devServer.stop()
	if (server.listening)
		await new Promise<void>((done) =>
			server.close(() => {
				done()
			}),
		)
	if (cacheDir) await rm(cacheDir, { recursive: true, force: true })
}
