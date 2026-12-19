import { createSpaBunPlugin } from "@atom.io/spa/bun"

await Bun.build({
	entrypoints: [`server.ts`],
	target: `bun`,
	compile: { outfile: `dist/server` },
	plugins: [createSpaBunPlugin()],
})
