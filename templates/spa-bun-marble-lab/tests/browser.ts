import assert from "node:assert/strict"
import {
	cp,
	mkdtemp,
	readFile,
	rename,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"

import { chromium } from "playwright"

import { STARTER, summarizeRun } from "../src/track.ts"

const source = resolve(import.meta.dirname, "..")
const directory = await mkdtemp(join(tmpdir(), "marble-lab-"))
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH

async function edit(
	file: string,
	previous: string,
	next: string,
): Promise<void> {
	const path = join(directory, "src", file)
	const code = await readFile(path, "utf8")
	assert.ok(code.includes(previous), `Edit target is missing from ${file}`)
	await writeFile(path + ".next", code.replace(previous, next))
	await rename(path + ".next", path)
}

try {
	await Promise.all([
		...["src", "index.html", "replay.html", "bunfig.toml"].map((file) =>
			cp(join(source, file), join(directory, file), { recursive: true }),
		),
		symlink(
			join(source, "node_modules"),
			join(directory, "node_modules"),
			"dir",
		),
	])

	const { promise: listening, resolve: serve } = Promise.withResolvers<string>()
	const server = Bun.spawn([process.execPath, "src/server.ts"], {
		cwd: directory,
		env: {
			...process.env,
			NODE_ENV: "development",
			PORT: "0",
			MARBLE_LAB_DB: ":memory:",
		},
		stdout: "inherit",
		stderr: "inherit",
		ipc(message) {
			if (typeof message === "string") serve(message)
		},
	})
	try {
		const url = await Promise.race([
			listening,
			server.exited.then((code) => {
				throw new Error(`Marble Lab server exited (${code})`)
			}),
			Bun.sleep(10_000).then(() => {
				throw new Error("Marble Lab server did not start")
			}),
		])
		const browser = await chromium.launch({
			...(executablePath ? { executablePath } : {}),
			args: ["--enable-unsafe-swiftshader"],
		})
		try {
			const context = await browser.newContext({
				viewport: { width: 1200, height: 800 },
			})
			const page = await context.newPage()
			const errors: string[] = []
			context.on("page", (tab) => {
				tab.on("pageerror", (error) => errors.push(error.message))
			})
			page.on("pageerror", (error) => errors.push(error.message))
			await page.goto(url)
			const canvas = page.locator("canvas[data-renderer=webgl]")
			await canvas.waitFor()
			const pieceCount = page.locator("[aria-label='Piece count']")
			const draftName = "Weekend </script> $& run"
			const title = page.getByRole("textbox", { name: "Track name" })
			await title.fill(draftName)
			await title.press("Tab")
			await page.getByRole("button", { name: "Add Drop" }).click()
			await page.getByRole("button", { name: "Orbit right" }).click()
			assert.equal(await pieceCount.innerText(), "10 / 24")
			const history = page.locator("[data-history]")
			const cursor = await history.getAttribute("data-history")
			assert.ok(Number(cursor) > 0)
			const viewport = page.getByLabel("3D track viewport")
			assert.equal(await viewport.getAttribute("data-azimuth"), "65")
			const origin = await page.evaluate(() => performance.timeOrigin)

			async function checkDraft(azimuth: string) {
				assert.equal(await page.evaluate(() => performance.timeOrigin), origin)
				assert.equal(await pieceCount.innerText(), "10 / 24")
				assert.equal(await title.inputValue(), draftName)
				assert.equal(await viewport.getAttribute("data-azimuth"), azimuth)
				assert.equal(await history.getAttribute("data-history"), cursor)
			}

			const seek = "[aria-label='Replay controls'] input[type=range]"
			await page.getByRole("button", { name: "Play run" }).click()
			await page.waitForFunction(
				(selector) =>
					Number(document.querySelector<HTMLInputElement>(selector)?.value) >=
					25,
				seek,
			)
			const tickBefore = Number(await page.locator(seek).inputValue())
			await edit("state.ts", "#d79547", "#e462b5")
			await page.waitForFunction(() =>
				document
					.querySelector("[aria-label='Add Straight']")
					?.getAttribute("style")
					?.includes("#e462b5"),
			)
			await checkDraft("65")
			assert.ok(Number(await page.locator(seek).inputValue()) >= tickBefore)
			assert.equal(
				await page.locator(".run-state").getAttribute("data-playing"),
				"true",
			)
			await page.getByRole("button", { name: "Pause" }).click()
			const pausedTick = await page.locator(seek).inputValue()

			await edit(
				"state.ts",
				"default: { azimuth: 40, zoom: 1 }",
				"default: { azimuth: 125, zoom: 1 }",
			)
			await page.waitForFunction(
				() =>
					document
						.querySelector("[data-azimuth]")
						?.getAttribute("data-azimuth") === "125",
			)
			await checkDraft("125")
			assert.equal(await page.locator(seek).inputValue(), pausedTick)

			// Change a Three component while playback is paused so the screenshot only changes on update.
			const before = await canvas.screenshot()
			await edit("rails.tsx", "#485467", "#b03a83")
			await canvas.waitFor()
			let changed = false
			for (let attempt = 0; attempt < 25; attempt++) {
				if (!before.equals(await canvas.screenshot())) {
					changed = true
					break
				}
				await Bun.sleep(100)
			}
			assert.ok(changed, "The updated Three material never reached the canvas")
			await checkDraft("125")
			assert.equal(await page.locator(seek).inputValue(), pausedTick)
			await page.getByRole("button", { name: "Undo" }).click()
			assert.equal(await pieceCount.innerText(), "9 / 24")
			await page.getByRole("button", { name: "Redo" }).click()
			assert.equal(await pieceCount.innerText(), "10 / 24")
			console.log(
				"Bun HMR passed for a selector family, a regular atom, and a Three component. The document, draft, playback, and undo history survived.",
			)

			const notice = page.locator(".notice")
			await page.getByRole("button", { name: "Verify replay" }).click()
			await notice.getByText("Replay verified").waitFor()
			const checksum = summarizeRun({
				name: draftName,
				pieces: [...STARTER.pieces, "drop"],
			}).checksum
			await page.getByText(checksum, { exact: true }).waitFor()
			await page.getByRole("button", { name: "Save track" }).click()
			await notice.getByText("Track saved").waitFor()
			const saved = await context.newPage()
			await saved.goto(page.url())
			await saved.getByText("Saved track opened", { exact: true }).waitFor()
			assert.equal(
				await saved.locator("[aria-label='Piece count']").innerText(),
				"10 / 24",
			)
			assert.equal(
				await saved.getByRole("textbox", { name: "Track name" }).inputValue(),
				draftName,
			)
			await saved.close()

			const download = page.waitForEvent("download")
			await page.getByRole("button", { name: "Download replay" }).click()
			const output = join(directory, "export.html")
			await (await download).saveAs(output)
			const offline = await browser.newContext({ offline: true })
			const replay = await offline.newPage()
			replay.on("pageerror", (error) => errors.push(error.message))
			await replay.goto(pathToFileURL(output).href)
			await replay.getByRole("heading", { name: draftName }).waitFor()
			await replay.locator("canvas[data-renderer=webgl]").waitFor()
			await replay.getByRole("button", { name: "Play run" }).click()
			await replay.waitForFunction(
				(selector) =>
					Number(document.querySelector<HTMLInputElement>(selector)?.value) > 0,
				seek,
			)
			assert.equal(await replay.locator(seek).getAttribute("max"), "460")
			await page.getByRole("button", { name: "Add Straight" }).click()
			await page
				.getByText(checksum, { exact: true })
				.waitFor({ state: "hidden" })
			assert.deepEqual(errors, [])
			console.log(
				"Elysia verification, SQLite track loading, and the network-disabled HTML replay passed.",
			)
		} finally {
			await browser.close()
		}
	} finally {
		server.kill()
		await server.exited
	}
} finally {
	await rm(directory, { recursive: true, force: true })
}
