import { createSpaBunPlugin } from "@atom.io/spa/bun"

const result = await Bun.build({
	entrypoints: ["index.html"],
	outdir: "dist/client",
	target: "browser",
	minify: true,
	plugins: [createSpaBunPlugin()],
})
if (!result.success) throw new Error("Switchback client build failed")
