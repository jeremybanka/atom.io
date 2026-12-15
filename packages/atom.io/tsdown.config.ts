import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

import type { UserConfig } from "tsdown"
import { defineConfig } from "tsdown"

import discoverSubmodules from "./__scripts__/discover-submodules.ts"
import { fromEntries } from "./src/foundations/entries/index.ts"

const SUBMODULE_NAMES = discoverSubmodules()

const NEVER_BUNDLE = [
	/^node:/,
	`atom.io`,
	...SUBMODULE_NAMES.map((submodule) => `atom.io/${submodule}`),
]

const ALL_ENTRIES = {
	"main/index": `src/main/index.ts`,
	...fromEntries(
		SUBMODULE_NAMES.map(
			(name) => [`${name}/index`, `src/${name}/index.ts`] as const,
		),
	),
}

console.log({ SUBMODULE_NAMES, ALL_ENTRIES })

const sharedConfig = {
	deps: {
		neverBundle: NEVER_BUNDLE,
	},

	dts: { sourcemap: true },
	fixedExtension: false,
	format: `esm`,
	outDir: `dist`,
	platform: `neutral`,
	sourcemap: false,
	treeshake: true,
	tsconfig: `tsconfig.json`,
} satisfies UserConfig

const libraryConfig: UserConfig = defineConfig({
	...sharedConfig,
	clean: true,
	entry: ALL_ENTRIES,
})

type Plugin = Extract<NonNullable<UserConfig[`plugins`]>, { name: string }>

/** Ship the license of each package bundled into the command beside it. */
const thirdPartyNotices: Plugin = {
	name: `third-party-notices`,
	generateBundle(_, bundle) {
		const roots = new Set<string>()
		for (const chunk of Object.values(bundle)) {
			if (chunk.type !== `chunk`) continue
			for (const id of Object.keys(chunk.modules)) {
				const root = /^(.*\/node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(id)?.[1]
				if (root) roots.add(root)
			}
		}
		const notices = Array.from(roots, (root) => {
			const { name, version } = JSON.parse(
				readFileSync(join(root, `package.json`), `utf8`),
			) as { name: string; version: string }
			const license = [`LICENSE`, `LICENSE.md`, `LICENCE`]
				.map((file) => join(root, file))
				.find((file) => existsSync(file))
			if (!license) throw new Error(`${name} ships no license to include`)
			return `## ${name} ${version}\n\n${readFileSync(license, `utf8`).trim()}\n`
		}).sort()
		this.emitFile({
			type: `asset`,
			fileName: `THIRD-PARTY-NOTICES.md`,
			source: [
				`# Third-party notices\n`,
				`The \`atom.io\` command includes these packages.\n`,
				...notices,
			].join(`\n`),
		})
	},
}

/**
 * The `atom.io` command. It bundles local-pkg, a development dependency, so that
 * installing atom.io still installs nothing else.
 */
const commandConfig: UserConfig = defineConfig({
	...sharedConfig,
	clean: false,
	deps: { alwaysBundle: [/^(?!node:)/] },
	dts: false,
	entry: { "atom.x": `src/cli/atom.x.ts` },
	minify: true,
	plugins: [thirdPartyNotices],
	outDir: `dist/cli`,
	platform: `node`,
})

const config: UserConfig[] = [libraryConfig, commandConfig]

export default config
