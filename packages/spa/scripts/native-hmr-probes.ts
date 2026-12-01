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
	const surface = kind === `konva` ? page.locator(`.konvajs-content`) : canvas
	if (kind === `konva`)
		await page.evaluate(() => {
			window.nativeHmr.setViewport()
		})
	const initial = await stats()
	const assertKonvaHost = (current: typeof initial) => {
		for (const key of [`input`, `stage`, `surface`] as const)
			assert.equal(current.ids[key], initial.ids[key], key)
		assert.deepEqual(current.konva.position, { x: 5, y: 7 })
		assert.deepEqual(current.konva.scale, { x: 0.9, y: 0.85 })
		assert.equal(current.konva.retiredAttached, false)
		assert.equal(current.konva.retiredCached, false)
	}
	const assertThreeHost = (current: typeof initial) => {
		for (const key of [
			`input`,
			`canvas`,
			`renderer`,
			`context`,
			`scene`,
		] as const)
			assert.equal(current.ids[key], initial.ids[key], key)
		assert.ok(initial.three.controls && initial.three.camera)
		assert.equal(current.three.controls, initial.three.controls)
		assert.equal(current.three.camera, initial.three.camera)
		assert.equal(
			current.three.overlayAttached,
			true,
			`onCreated overlay remains attached`,
		)
		assert.equal(current.three.created, 1)
		assert.equal(current.three.cleaned, 0)
		assert.equal(current.three.borrowedDisposals, 0)
		assert.equal(current.three.duplicateFrames, 0)
	}
	let storeValue = 0
	for (const version of [1, 2, 3, 4]) {
		if (version > 1) {
			await input.fill(`draft before v${version}`)
			await input.focus()
			const source = original
				.replace(`fill="red"`, version % 2 ? `fill="red"` : `fill="blue"`)
				.replace(`color="red"`, version % 2 ? `color="red"` : `color="blue"`)
				.replace(`width={64}`, version === 4 ? `width={54}` : `width={64}`)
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
				if (kind === `three`) {
					assertThreeHost(failed)
					assert.equal(failed.three.owned, failed.three.disposed)
				}
				if (kind === `konva`) {
					assertKonvaHost(failed)
					assert.equal(failed.konva.transforming, false)
					assert.equal(await canvas.count(), 0)
					await page.mouse.up()
				}
				assert.equal(failed.focused, true)
				assert.equal(failed.draft, `draft before v3`)
				console.log(`${kind} failed setup`, JSON.stringify(failed))
			}
			await edit(file, source)
		}
		const name = `child-v${version}`
		await page.waitForFunction((expected) => {
			const current = window.nativeHmr.stats()
			return current.name === expected && current.frameRevision === expected
		}, name)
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
		if (kind === `three`) {
			assertThreeHost(current)
			assert.equal(current.three.color, version % 2 ? `ff0000` : `0000ff`)
			assert.equal(current.three.owned - current.three.disposed, 2)
			if (version === 2) {
				assert.equal(current.three.captured, false)
				await page.mouse.up()
				await canvas.hover()
				await page.mouse.wheel(0, -80)
				await page.waitForFunction(
					(distance) => window.nativeHmr.stats().three.distance !== distance,
					current.three.distance,
				)
			}
		}
		if (kind === `konva`) {
			assertKonvaHost(current)
			assert.equal(current.konva.fill, version % 2 ? `red` : `blue`)
			assert.equal(current.konva.cached, true)
			assert.equal(current.konva.attached, true)
			assert.equal(await canvas.count(), 2)
			await page.evaluate(() => {
				window.nativeHmr.checkRetiredHandler()
			})
			if (version === 4) {
				await surface.hover({ position: { x: 2, y: 2 } })
				assert.equal(await surface.evaluate((node) => node.style.cursor), ``)
			}
			if (version === 2) {
				assert.equal(current.konva.dragging, false)
				await page.mouse.up()
			}
		}
		if (version > 1) {
			assert.equal(current.focused, true)
			assert.equal(current.draft, `draft before v${version}`)
		}
		if (version === 1) {
			await surface.hover()
			await page.mouse.down()
			if (kind === `three`) assert.equal((await stats()).three.captured, true)
			else {
				const bounds = (await surface.boundingBox())!
				await page.mouse.move(bounds.x + 58, bounds.y + 56, { steps: 3 })
				assert.equal((await stats()).konva.dragging, true)
			}
		} else await surface.click()
		storeValue += version
		const clicked = await stats()
		assert.equal(clicked.events, version)
		assert.equal(clicked.storeValue, storeValue)
		if (kind === `konva` && (version === 2 || version === 3)) {
			const { x, y } = await page.evaluate(() =>
				window.nativeHmr.transformHandle(),
			)
			const bounds = (await surface.boundingBox())!
			await page.mouse.move(bounds.x + x, bounds.y + y)
			assert.equal(
				await surface.evaluate((node) => node.style.cursor),
				`nwse-resize`,
			)
			if (version === 2) {
				await page.mouse.down()
				await page.mouse.move(bounds.x + x + 4, bounds.y + y + 5)
				assert.equal((await stats()).konva.transforming, true)
			}
		}
	}
	await page.evaluate(() => {
		window.nativeHmr.dispose()
	})
	const final = await stats()
	if (kind === `three`) {
		assert.equal(final.three.created, final.three.cleaned)
		assert.equal(final.three.disposed, final.three.owned)
		assert.equal(final.three.borrowedDisposals, 0)
	}
	if (kind === `konva`) {
		assert.equal(final.konva.retiredAttached, false)
		assert.equal(final.konva.retiredCached, false)
		assert.equal(final.konva.cacheBuilds, 4)
		await page.evaluate(() => {
			window.nativeHmr.checkRetiredHandler()
		})
		assert.equal((await stats()).events, final.events)
	}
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
