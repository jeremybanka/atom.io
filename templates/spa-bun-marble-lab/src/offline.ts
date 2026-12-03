import { resolve } from "node:path"

import { createSpaBunPlugin } from "@atom.io/spa/bun"

import type { Track } from "./track.ts"

const ROOT = resolve(import.meta.dirname, `..`)

export async function buildReplay(track: Track): Promise<string> {
	const payload = JSON.stringify(track).replaceAll(`<`, `\\u003c`)
	const result = await Bun.build({
		entrypoints: [resolve(ROOT, `replay.html`)],
		target: `browser`,
		compile: true,
		minify: true,
		plugins: [createSpaBunPlugin()],
	})
	const output = result.outputs.find((file) => file.path.endsWith(`.html`))
	if (!result.success || !output)
		throw new Error(`Could not build the offline replay`)
	const html = await output.text()
	return html.replace(
		`</head>`,
		() =>
			`<script type="application/json" id="track-data">${payload}</script></head>`,
	)
}
