import node from "@astrojs/node"
import spa from "@atom.io/spa/astro"
import { defineConfig, memoryCache } from "astro/config"
import resumability from "resumability/astro"
import reylo from "reylo/vite"

export default defineConfig({
	output: `server`,
	adapter: node({ mode: `standalone` }),
	cache: { provider: memoryCache() },
	routeRules: {
		// Cache the public HTML and its resumption sidecar as one snapshot.
		[`/`]: { maxAge: 60 },
	},
	integrations: [
		resumability(),
		spa(),
		{
			name: `stockroom-ecology`,
			hooks: {
				"astro:config:setup"({ command, injectRoute, updateConfig }) {
					if (command === `dev`) {
						// Discover the inspector before the first click so Vite can keep the live store.
						updateConfig({
							vite: {
								optimizeDeps: {
									include: [
										`@atom.io/devtools`,
										`@atom.io/devtools/ecology`,
										`@atom.io/devtools > motion`,
										`@atom.io/devtools > three`,
									],
								},
							},
						})
						injectRoute({
							pattern: `/ecology`,
							entrypoint: `./src/ecology/Inspector.astro`,
						})
					}
				},
			},
		},
	],
	vite: { plugins: [reylo()] },
})
