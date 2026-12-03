import assert from "node:assert/strict"
import type { AddressInfo } from "node:net"
import { resolve } from "node:path"

import { chromium } from "playwright"
import { preview } from "vite"

const server = await preview({
	configFile: false,
	root: resolve(import.meta.dirname, `../exhibits/storybook`),
	preview: { host: `127.0.0.1`, port: 0 },
})
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined
try {
	const executablePath = process.env[`PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH`]
	browser = await chromium.launch(executablePath ? { executablePath } : {})
	const page = await browser.newPage()
	const base = `http://127.0.0.1:${(server.httpServer.address() as AddressInfo).port}`
	await page.goto(`${base}/?path=/story/components-welcome--default`)
	const previewFrame = page.frameLocator(`#storybook-preview-iframe`)
	const story = previewFrame.getByRole(`button`, { name: `Welcome` })
	await story.evaluate((button) => {
		button.setAttribute(`data-original-node`, ``)
	})

	await page.locator(`#control-label`).fill(`Updated from Controls`)
	const updated = previewFrame.getByRole(`button`, {
		name: `Updated from Controls`,
	})
	await updated.waitFor()
	assert.equal(await updated.getAttribute(`data-original-node`), ``)

	await page.getByRole(`button`, { name: `Reload story` }).click()
	await updated
		.and(previewFrame.locator(`button:not([data-original-node])`))
		.waitFor()
	await page.goto(`${base}/?path=/docs/components-welcome--docs`)
	await previewFrame.getByText(`Label shown on the button`).waitFor()

	console.info(
		`Storybook Controls preserved the decorated SPA story. Storybook reload and Autodocs passed.`,
	)
} finally {
	await browser?.close()
	await server.close()
}
