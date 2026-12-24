import { changesetsReleaseDelta } from "@breakage/changesets"
import type { BreakageConfig } from "breakage"
import { defineConfig, semverPolicy } from "breakage"

const config: BreakageConfig = defineConfig({
	release: {
		resolveDelta: changesetsReleaseDelta(),
		policy: semverPolicy({ beforeV1: `minor` }),
	},
	npmMatrix: {
		configs: [`packages/*/breakage.config.ts`],
		// Only package builds belong in the archive preparation graph. The site
		// build regenerates core docs and can remove files while they are packed.
		prepare: `pnpm exec turbo run pack:breakage --filter=./packages/*`,
		label: ({ packageName, representative, peers }) => {
			const sdk = peers[`atom.io`]?.version
			const react = peers[`react`]?.version.split(`.`)[0]
			const scenario = representative.slice(representative.lastIndexOf(`/`) + 1)
			const fallback = `${packageName} (${scenario})`

			switch (packageName) {
				case `@atom.io/react`:
					if (react && sdk) return `React ${react} (SDK ${sdk})`
					return fallback
				case `@atom.io/solid`: {
					const solid = peers[`solid-js`]?.version.split(`.`, 2).join(`.`)
					if (solid && sdk) return `Solid ${solid} (SDK ${sdk})`
					return fallback
				}
				case `@atom.io/eslint-plugin`: {
					const eslint = peers[`eslint`]?.version.split(`.`)[0]
					if (eslint) return `ESLint ${eslint}`
					return fallback
				}
				case `resumability`:
					if (peers[`astro`]) return `Resumability (Astro)`
					return fallback
				case `@atom.io/spa`: {
					const three = peers[`three`]?.version
					if (three) return `SPA (Graphics, Three.js ${three})`
					if (peers[`astro`] && peers[`vite`]) return `SPA (Astro and Vite)`
					return fallback
				}
				case `@atom.io/devtools`: {
					const bindings = peers[`@atom.io/react`]
					if (react) {
						const variant =
							bindings?.source === `installed`
								? `React ${react}, bindings ${bindings.version}`
								: `React ${react}`
						return `Devtools (${variant})`
					}
					const spa = peers[`@atom.io/spa`]
					if (spa?.source === `candidate`) return `Devtools (SPA candidate)`
					if (spa && sdk) return `Devtools (SPA ${spa.version}, SDK ${sdk})`
					return fallback
				}
				default:
					return fallback
			}
		},
	},
	tagPattern: `refs/tags/atom.io`,
	testPattern: `__tests__/public/**/*.test.{ts,tsx}`,
	testCommand: `bun run test:once:public`,
})

export default config
