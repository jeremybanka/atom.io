import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { resolve } from "node:path"

import type { Page } from "playwright"

export async function probeNativeHmr(
	page: Page,
	directory: string,
	edit: (file: string, code: string) => Promise<void>,
	kind: `three` | `konva`,
): Promise<void> {
	const file = resolve(
		directory,
		kind === `three` ? `ThreeScene.tsx` : `KonvaScene.tsx`,
	)
	const original = await readFile(file, `utf8`)
	await page.goto(new URL(`/native.html?${kind}`, page.url()).href)
	const stats = () => page.evaluate(() => window.nativeHmr.stats())
	await page.waitForFunction(() => window.nativeHmr?.stats().frames > 0)
	await page.evaluate(() => {
		window.hmrSentinel = 1
	})
	const input = page.getByRole(`textbox`, { name: `Draft` })
	const canvas = page.locator(`canvas`)
	let storeValue = 0
	let framesBeforeEdit = 0
	for (const version of [1, 2, 3, 4]) {
		if (version > 1) {
			await input.fill(`draft before v${version}`)
			await input.focus()
			framesBeforeEdit = (await stats()).frames
			const source = original
				.replace(`child-v1`, `child-v${version}`)
				.replace(`value + 1`, `value + ${version}`)
			if (version === 3) {
				await edit(
					file,
					source.replace(
						`// NATIVE_SETUP_EDIT`,
						`throw new Error("native setup failed");`,
					),
				)
				await page
					.locator(`[data-spa-hot-error]`)
					.filter({ hasText: `native setup failed` })
					.waitFor()
				const failed = await stats()
				assert.equal(failed.storeValue, storeValue)
				assert.equal(failed.sceneCleanups, failed.sceneSetups)
				console.log(`${kind} failed setup`, JSON.stringify(failed))
			}
			await edit(file, source)
		}
		const name = `child-v${version}`
		await page.waitForFunction(
			([expected, frames]) => {
				const current = window.nativeHmr.stats()
				return current.name === expected && current.frames > frames
			},
			[name, framesBeforeEdit] as const,
		)
		await page.locator(`[data-spa-hot-error]`).waitFor({ state: `detached` })
		const current = await stats()
		assert.equal(await page.evaluate(() => window.hmrSentinel), 1)
		assert.equal(current.storeValue, storeValue)
		assert.equal(current.hostsCreated - current.hostsDisposed, 1)
		assert.equal(current.sceneSetups - current.sceneCleanups, 1)
		assert.ok(current.ids.canvas && current.ids.child && current.ids.input)
		if (kind === `three`)
			assert.ok(current.ids.renderer && current.ids.context && current.ids.scene)
		else assert.ok(current.ids.stage && current.ids.surface && current.ids.layer)
		// Report identity, draft value, and focus so a later boundary can retain them.
		console.log(`${kind} ${name}`, JSON.stringify(current))
		await canvas.click()
		storeValue += version
		const clicked = await stats()
		assert.equal(clicked.events, version)
		assert.equal(clicked.storeValue, storeValue)
	}
	await page.evaluate(() => {
		window.nativeHmr.dispose()
	})
	const final = await stats()
	assert.equal(final.hostsCreated, final.hostsDisposed)
	assert.equal(final.sceneSetups, final.sceneCleanups)
	assert.equal(await canvas.count(), 0)
	assert.equal(await input.count(), 0)
	await page.evaluate(
		() =>
			new Promise<void>((done) => {
				requestAnimationFrame(() => {
					requestAnimationFrame(() => {
						done()
					})
				})
			}),
	)
	assert.equal((await stats()).frames, final.frames)
	console.log(
		`${kind} HMR: ${final.hostsDisposed} hosts disposed, ${final.sceneCleanups} scene cleanups, ${final.events} pointer events, ${final.frames} draw/frame callbacks`,
	)
}
