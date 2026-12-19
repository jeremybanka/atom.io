import { createSpaBunPlugin } from "@atom.io/spa/bun"

const compile = { aot: true, outfile: "dist/switchback" }
const result = await Bun.build({
	entrypoints: ["src/server.ts"],
	target: "bun",
	minify: true,
	compile,
	plugins: [createSpaBunPlugin()],
})
if (!result.success) throw new Error("Switchback build failed")
