import { createSpaBunPlugin } from "@atom.io/spa/bun"

const result = await Bun.build({
	entrypoints: ["src/server.ts"],
	target: "bun",
	minify: true,
	compile: { aot: true, outfile: "dist/switchback" },
	plugins: [createSpaBunPlugin()],
})
if (!result.success) throw new Error("Switchback build failed")
