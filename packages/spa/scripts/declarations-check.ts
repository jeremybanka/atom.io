import assert from "node:assert/strict"
import { mkdtemp, readdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

import { build } from "tsdown"

// Rolldown can load an import before it resolves the same file as an entry.
// The declaration plugin then used to skip that entry's .d.ts file, and the
// build still passed. Force that order here, because it is rare otherwise.
const cwd = resolve(import.meta.dirname, `..`)
const lateEntry = resolve(cwd, `src/jsx-runtime.ts`)
const imported = Promise.withResolvers<void>()
const outDir = await mkdtemp(join(tmpdir(), `spa-declarations-`))
try {
	await build({
		config: false,
		cwd,
		entry: [`src/children.ts`, `src/jsx-runtime.ts`],
		outDir,
		tsconfig: `tsconfig.build.json`,
		dts: true,
		fixedExtension: false,
		format: `esm`,
		platform: `neutral`,
		logLevel: `error`,
		deps: { neverBundle: [/^@atom\.io\/spa/, /^atom\.io/] },
		plugins: [
			{
				name: `resolve-entry-late`,
				resolveId: {
					order: `pre`,
					async handler(id, importer, { isEntry }) {
						if (!importer && isEntry && resolve(cwd, id) === lateEntry)
							await imported.promise
						return null
					},
				},
				transform: {
					order: `post`,
					handler(_, id) {
						if (id === lateEntry) imported.resolve()
						return null
					},
				},
			},
		],
	})
	const files = await readdir(outDir)
	for (const file of [`children`, `jsx-runtime`]) {
		assert(files.includes(`${file}.js`), `${file}.js was not built`)
		assert(files.includes(`${file}.d.ts`), `${file}.d.ts was not built`)
	}
} finally {
	await rm(outDir, { recursive: true, force: true })
}
