import assert from "node:assert/strict"
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import type { AddressInfo } from "node:net"
import { resolve } from "node:path"

import { type Browser, chromium } from "playwright"
import { createServer, searchForWorkspaceRoot } from "vite"

import spa from "../src/vite.ts"

async function measure(
	browser: Browser,
	port: number,
	file: string,
	source: string,
	renderer: string,
	side: number,
): Promise<void> {
	const page = await browser.newPage()
	page.setDefaultTimeout(15000)
	try {
		await page.goto(
			`http://127.0.0.1:${port}/?renderer=${renderer}&side=${side}`,
		)
		await page.waitForFunction(() => Boolean(window.measurement?.drawn.revision))
		const timeOrigin = await page.evaluate(() => performance.timeOrigin)
		const samples = []
		for (let edit = 1; edit <= 10; edit++) {
			// Keep watcher coalescing outside the timed interval.
			await new Promise((ready) => setTimeout(ready, 120))
			const revision = `revision-${edit}`
			const start = await page.evaluate(() => performance.now())
			await writeFile(
				file,
				source
					.replace(`revision-0`, revision)
					.replaceAll(`#3178c6`, edit % 2 ? `#ca6937` : `#3178c6`),
			)
			await page.waitForFunction(
				([expected, origin]) =>
					performance.timeOrigin !== origin ||
					window.measurement?.drawn.revision === expected,
				[revision, timeOrigin] as const,
			)
			const sample = await page.evaluate(() => ({
				origin: performance.timeOrigin,
				drawn: window.measurement?.drawn,
				counts: window.measurement?.counts,
			}))
			assert.equal(sample.origin, timeOrigin, `page reloaded during ${revision}`)
			assert.equal(sample.drawn.revision, revision)
			const duration = sample.drawn.at - start
			assert.ok(duration >= 0, `draw preceded the write for ${revision}`)
			const nodes = (edit + 1) * side ** 2
			assert.equal(sample.counts.nodes, nodes)
			assert.equal(sample.counts.retiredNodes, edit * side ** 2)
			assert.equal(sample.counts.resources, renderer === `three` ? 2 * nodes : 0)
			assert.equal(sample.counts.caches, renderer === `konva` ? nodes : 0)
			if (edit > 1) samples.push(Math.round(duration))
		}
		await page.evaluate(() => {
			window.measurement.dispose()
		})
		const counts = await page.evaluate(() => window.measurement.counts)
		assert.equal(counts.hosts, counts.hostCleanups)
		assert.equal(counts.nodes, counts.retiredNodes)
		assert.equal(counts.resources, counts.disposals)
		console.log(
			JSON.stringify({
				renderer,
				side,
				chromium: browser.version(),
				samples,
				counts,
			}),
		)
	} finally {
		await page.close()
	}
}

const pkg = resolve(import.meta.dirname, `..`)
const runtime = resolve(process.argv[2] ?? resolve(pkg, `dist/development`))
const root = await mkdtemp(resolve(pkg, `__tests__/.measure-hmr-`))
try {
	await cp(resolve(pkg, `__tests__/hmr-measure`), root, { recursive: true })
	const file = resolve(root, `Grid.tsx`)
	const source = await readFile(file, `utf8`)
	const server = await createServer({
		root,
		configFile: false,
		logLevel: `error`,
		plugins: [spa()],
		resolve: {
			alias: [`jsx-runtime`, `hot`, `three`, `konva`, `index`].map((entry) => ({
				find: entry === `index` ? /^@atom\.io\/spa$/ : `@atom.io/spa/${entry}`,
				replacement: resolve(runtime, `${entry}.js`),
			})),
		},
		server: {
			host: `127.0.0.1`,
			port: 0,
			fs: { allow: [searchForWorkspaceRoot(pkg), runtime] },
		},
	})
	try {
		await server.listen()
		const browser = await chromium.launch({
			...(process.env[`PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH`]
				? { executablePath: process.env[`PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH`] }
				: {}),
			args: [`--enable-unsafe-swiftshader`],
		})
		try {
			const port = (server.httpServer!.address() as AddressInfo).port
			for (const renderer of [`three`, `konva`])
				for (const side of [8, 16]) {
					await measure(browser, port, file, source, renderer, side)
				}
		} finally {
			await browser.close()
		}
	} finally {
		await server.close()
	}
} finally {
	await rm(root, { recursive: true, force: true })
}
