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

import { chromium, type Page } from "playwright"

import { hudLayout, type HudButton } from "../src/hud.ts"

const source = resolve(import.meta.dirname, "..")
const directory = await mkdtemp(join(tmpdir(), "switchback-"))
const compiled = process.argv.includes("--compiled")
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH

// The UI is drawn inside the WebGL scene, so the game root exposes its state as data attributes.
const state = (page: Page) => page.locator(".game")
const read = async (page: Page, name: string) =>
	(await state(page).getAttribute(`data-${name}`)) ?? ""
const tick = async (page: Page) => Number(await read(page, "tick"))
const lane = async (page: Page) => Number(await read(page, "own-lane"))
const list = async (page: Page, name: string) =>
	(await read(page, name)).split(",").filter(Boolean)
const until = (page: Page, name: string, value: string) =>
	page.locator(`.game[data-${name}="${value}"]`).waitFor({ state: "attached" })
const phase = (page: Page, name: string) => until(page, "phase", name)
const connected = (page: Page) => until(page, "status", "Connected")
const order = (page: Page) => list(page, "order")
const laneBeyond = (page: Page, limit: number, direction: 1 | -1) =>
	page.waitForFunction(
		([limit, direction]) =>
			(Number(document.querySelector(".game")?.getAttribute("data-own-lane")) -
				limit) *
				direction >
			0,
		[limit, direction] as const,
	)
// Slow CI runners differ from laptops, so each stage reports how long it took.
let stageName = "start"
let stageStart = performance.now()
const stage = (name: string) => {
	const now = performance.now()
	console.log(`${stageName}: ${((now - stageStart) / 1000).toFixed(1)}s`)
	stageName = name
	stageStart = now
}
class Fell extends Error {}
// When a wait fails, report what the game showed so a CI failure explains itself.
const explain = async <T>(page: Page, waiting: Promise<T>): Promise<T> => {
	try {
		return await waiting
	} catch (error) {
		if (error instanceof Fell) throw error
		const shown = await page
			.locator(".game")
			.evaluate((game) =>
				JSON.stringify(Object.assign({}, (game as HTMLElement).dataset)),
			)
			.catch(() => "unavailable")
		throw new Error(`${String(error)}\nGame state: ${shown}`, { cause: error })
	}
}
// Karts can fall off open edges, which pauses a driver for four seconds. A
// wait that sees its kart fall rejects with Fell, so the gesture can retry.
const onRoad = async <T>(page: Page, waiting: Promise<T>): Promise<T> => {
	let settled = false
	const fell = until(page, "recovering", "true").then(
		() => !settled,
		() => false,
	)
	try {
		const result = await Promise.race([
			waiting,
			fell.then((dropped) =>
				dropped
					? Promise.reject(new Fell("The kart fell"))
					: new Promise<T>(() => {}),
			),
		])
		return result
	} finally {
		settled = true
	}
}
// Run an input gesture again after a fall, up to five times.
const retrying = async (
	page: Page,
	gesture: () => Promise<void>,
	release: () => Promise<void>,
) => {
	for (let attempt = 1; ; attempt++) {
		await until(page, "recovering", "false")
		try {
			await gesture()
			return
		} catch (error) {
			await release()
			if (!(error instanceof Fell) || attempt >= 5) throw error
		}
	}
}
// Click a button drawn by the HUD at the position its layout reports.
const press = async (page: Page, button: HudButton) => {
	const viewport = page.viewportSize()
	assert.ok(viewport)
	const rect = hudLayout({
		...viewport,
		phase: "lobby",
		canStart: true,
		fullscreen: false,
	}).buttons[button]
	assert.ok(rect)
	await page.mouse.click(rect.x + rect.width / 2, rect.y + rect.height / 2)
}

try {
	await Promise.all([
		...["src", "index.html", "bunfig.toml"].map((file) =>
			cp(join(source, file), join(directory, file), { recursive: true }),
		),
		symlink(
			join(source, "node_modules"),
			join(directory, "node_modules"),
			"dir",
		),
	])
	const { promise: listening, resolve: serve } = Promise.withResolvers<string>()
	const server = Bun.spawn(
		compiled
			? [join(source, "dist/switchback")]
			: [process.execPath, "src/server.ts"],
		{
			cwd: directory,
			env: {
				...process.env,
				NODE_ENV: compiled ? "production" : "development",
				PORT: "0",
				SWITCHBACK_DB: ":memory:",
				SWITCHBACK_LAPS: "3",
			},
			stdout: "inherit",
			stderr: "inherit",
			ipc(message) {
				if (typeof message === "string") serve(message)
			},
		},
	)
	try {
		const url = await Promise.race([
			listening,
			server.exited.then((code) => {
				throw new Error(`Switchback exited (${code})`)
			}),
			Bun.sleep(10_000).then(() => {
				throw new Error("Switchback did not start")
			}),
		])
		const browser = await chromium.launch({
			...(executablePath ? { executablePath } : {}),
			args: ["--enable-unsafe-swiftshader"],
		})
		try {
			const host = await browser.newPage({
				viewport: { width: 1180, height: 820 },
			})
			const guest = await browser.newPage({
				viewport: { width: 420, height: 850 },
				hasTouch: true,
				isMobile: true,
			})
			const errors: string[] = []
			for (const page of [host, guest]) {
				page.on("pageerror", (error) => {
					errors.push(error.message)
					console.error(error)
				})
				page.setDefaultTimeout(12_000)
			}
			await host.goto(url)
			await connected(host)
			await press(host, "newRoom")
			await host.waitForURL(/\?room=[a-f0-9]{8}$/)
			await connected(host)
			await guest.goto(host.url())
			await connected(guest)
			for (const page of [host, guest]) {
				await until(page, "drivers", "2")
				await page.locator("canvas[data-renderer=webgl]").waitFor()
				assert.equal((await list(page, "bots")).length, 2)
			}
			await press(host, "start")
			await Promise.all([phase(host, "racing"), phase(guest, "racing")])

			const track = await state(host).boundingBox()
			assert.ok(track)
			stage("mouse")
			await retrying(
				host,
				async () => {
					const startLane = await lane(host)
					await host.mouse.move(
						track.x + track.width * 0.45,
						track.y + track.height * 0.55,
					)
					await host.mouse.down()
					await host.mouse.move(
						track.x + track.width * 0.51,
						track.y + track.height * 0.55,
					)
					await onRoad(host, laneBeyond(host, startLane + 0.35, 1))
					await host.mouse.up()
				},
				() => host.mouse.up(),
			)
			stage("keyboard")
			await retrying(
				host,
				async () => {
					const keyLane = await lane(host)
					await host.keyboard.down("ArrowLeft")
					await onRoad(host, laneBeyond(host, keyLane - 0.35, -1))
					await host.keyboard.up("ArrowLeft")
				},
				() => host.keyboard.up("ArrowLeft"),
			)

			stage("touch steer")
			const guestView = guest.viewportSize()
			assert.ok(guestView)
			const driftButton = hudLayout({
				...guestView,
				phase: "racing",
				canStart: false,
				fullscreen: false,
			}).buttons.drift
			assert.ok(driftButton)
			const touch = await guest.context().newCDPSession(guest)
			let touching = false
			const finger = (type: "touchStart" | "touchMove", x: number, y: number) =>
				touch.send("Input.dispatchTouchEvent", {
					type,
					touchPoints: [{ x, y }],
				})
			const lift = async () => {
				if (!touching) return
				touching = false
				await touch.send("Input.dispatchTouchEvent", {
					type: "touchEnd",
					touchPoints: [],
				})
			}
			// A short drag steers without drifting.
			await retrying(
				guest,
				async () => {
					const before = await lane(guest)
					// Steer away from the nearer edge, toward open road.
					const side = before > 0 ? -1 : 1
					const x = guestView.width * 0.5
					const y = guestView.height * 0.55
					await finger("touchStart", x, y)
					touching = true
					await finger("touchMove", x + side * 40, y)
					await explain(
						guest,
						onRoad(guest, laneBeyond(guest, before + side * 0.2, side)),
					)
					await lift()
				},
				lift,
			)
			stage("touch drift")
			// A drag that starts on Drift slides at a gentle angle. Easing back
			// toward center keeps the same one-thumb drift going until release.
			await retrying(
				guest,
				async () => {
					const side = (await lane(guest)) > 0 ? -1 : 1
					const x = driftButton.x + driftButton.width / 2
					const y = driftButton.y + driftButton.height / 2
					await finger("touchStart", x, y)
					touching = true
					await finger("touchMove", x + side * 40, y)
					await explain(
						guest,
						onRoad(
							guest,
							guest
								.locator('.game:is([data-drift="active"], [data-drift="ready"])')
								.waitFor({ state: "attached" }),
						),
					)
					await finger("touchMove", x + side * 12, y)
					await explain(guest, onRoad(guest, until(guest, "drift", "ready")))
					await lift()
					await explain(guest, onRoad(guest, until(guest, "drift", "boost")))
				},
				lift,
			)

			stage("hmr")
			if (!compiled) {
				const startTimes = await Promise.all(
					[host, guest].map((page) =>
						page.evaluate(() => performance.timeOrigin),
					),
				)
				const previousTick = await tick(host)
				const file = join(directory, "src", "state.ts")
				await writeFile(
					file + ".next",
					(await readFile(file, "utf8")).replace("#ffe08a", "#55e9ff"),
				)
				await rename(file + ".next", file)
				for (const page of [host, guest])
					await page.waitForFunction(() =>
						document
							.querySelector(".game")
							?.getAttribute("data-colors")
							?.startsWith("#55e9ff"),
					)
				assert.deepEqual(
					await Promise.all(
						[host, guest].map((page) =>
							page.evaluate(() => performance.timeOrigin),
						),
					),
					startTimes,
				)
				assert.ok((await tick(host)) >= previousTick)
				await phase(host, "racing")
				await phase(guest, "racing")
			}
			stage("reload")
			const guestTick = await tick(guest)
			await guest.reload()
			await connected(guest)
			await phase(guest, "racing")
			assert.ok((await tick(guest)) >= guestTick)
			await guest.waitForFunction(() =>
				document
					.querySelector(".game")
					?.getAttribute("data-bots")
					?.split(",")
					.every((id) => id !== "1"),
			)

			// Idle karts fall off bends, so both players step away and bots bring
			// their karts home. Each tab then returns to read the shared result.
			const room = host.url()
			const code = new URL(room).searchParams.get("room")
			stage("bots finish")
			for (const page of [host, guest]) await page.goto("about:blank")
			const results = new URL(`/api/rooms/${code}/results`, url).href
			let persisted: { id: number; finished: number }[] = []
			for (let wait = 0; wait < 480 && !persisted.length; wait++) {
				await Bun.sleep(500)
				const response = await fetch(results)
				assert.ok(response.ok)
				persisted = (await response.json()) as typeof persisted
			}
			stage("rejoin")
			for (const page of [host, guest]) {
				await page.goto(room)
				await connected(page)
				await phase(page, "finished")
			}
			assert.deepEqual(await order(host), await order(guest))
			assert.deepEqual(
				persisted.map(({ id }) => String(id)),
				await order(host),
			)
			assert.ok(persisted.every(({ finished }) => finished > 0))
			assert.deepEqual(errors, [])
			stage("done")
			console.log(
				`Two Chromium clients raced with bots on the ${compiled ? "compiled" : "development"} server. Both inputs changed server state, ${compiled ? "" : "HMR preserved both documents, "}a refreshed tab reclaimed its seat, and SQLite recorded the agreed finish order.`,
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
