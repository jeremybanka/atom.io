import type { ModuleNode, Plugin } from "vite"

import { compile } from "./compiler.ts"
import {
	canReplaceHotState,
	describeHotState,
	type HotStateBoundary,
	prepareHotModule,
	requiresModuleReload,
} from "./compiler-hmr.ts"

export interface SpaPluginOptions {
	include?: RegExp
	experimentalStateHmr?: boolean
}
export default function spa(options: SpaPluginOptions = {}): Plugin {
	const include = options.include ?? /\.[jt]sx$/
	let development = false
	const signatures = new Map<string, string>()
	const stateModules = new Map<string, HotStateBoundary>()
	const canReplaceState = (id: string): boolean =>
		development &&
		options.experimentalStateHmr === true &&
		!id.includes(`/node_modules/`) &&
		/\.[cm]?[jt]sx?$/.test(id)
	let pendingUpdate:
		| {
				modules: Set<ModuleNode>
				timer: ReturnType<typeof setTimeout>
				resolve(modules: ModuleNode[]): void
		  }
		| undefined
	function batchHotUpdate(modules: ModuleNode[]): Promise<ModuleNode[]> {
		// Vite reports one event per changed file. Send a multi-file save in one
		// update so its new state and component code reach the browser together.
		const affected = pendingUpdate?.modules ?? new Set<ModuleNode>()
		for (const mod of modules) affected.add(mod)
		if (pendingUpdate) {
			clearTimeout(pendingUpdate.timer)
			pendingUpdate.resolve([])
		}
		return new Promise((resolve) => {
			pendingUpdate = {
				modules: affected,
				resolve,
				timer: setTimeout(() => {
					pendingUpdate = undefined
					resolve([...affected])
				}, 30),
			}
		})
	}
	const matches = (id: string): boolean => {
		include.lastIndex = 0
		return !id.includes(`/node_modules/`) && include.test(id.split(`?`)[0])
	}
	function prepare(source: string, id: string) {
		const compiled = matches(id) ? compile(source, id) : undefined
		const hot = prepareHotModule(
			source,
			id,
			development ? compiled : undefined,
			canReplaceState(id) ? stateModules.has(id) : undefined,
		)
		return { compiled, ...hot }
	}

	function transform(
		code: string,
		id: string,
		environment?: { ssr?: boolean | undefined },
	) {
		if (!development || environment?.ssr)
			return matches(id) ? compile(code, id) : undefined
		const { compiled, component, state } = prepare(code, id)
		const key = id.split(`?`)[0]
		if (component) signatures.set(key, component.exports.join(`\0`))
		else if (id === key) signatures.delete(key)
		if (!state)
			return component ? { code: component.code, map: component.map } : compiled

		stateModules.set(key, describeHotState(state, component?.exports))
		const result = component ?? state
		return {
			code: `${result.code}
if (import.meta.hot) {
${component ? `` : `import.meta.hot.accept();`}
import.meta.hot.on("vite:afterUpdate", ${state.flush});
}
`,
			map: result.map,
		}
	}

	return {
		name: `spa`,
		enforce: `pre`,
		configResolved(config) {
			development = config.command === `serve` && config.mode !== `test`
		},
		config() {
			return {
				resolve: { dedupe: [`@atom.io/spa`, `atom.io`] },
				optimizeDeps: { exclude: [`@atom.io/spa`, `atom.io`] },
			}
		},
		configEnvironment: {
			order: `post`,
			handler(_name, config) {
				// Astro and its adapters force renderer entries into the optimizer.
				// Vite processes explicit includes even when their package is excluded.
				// Keep the renderer, hooks, and store in one unbundled module graph.
				if (config.optimizeDeps?.include) {
					config.optimizeDeps.include = config.optimizeDeps.include.filter(
						(id) => !/^(@atom\.io\/spa|atom\.io)(\/|$)/.test(id),
					)
				}
			},
		},
		transform: options.experimentalStateHmr
			? { order: `pre`, handler: transform }
			: transform,
		async handleHotUpdate({ server, file, read, modules }) {
			const jsx = matches(file)
			if (
				!jsx &&
				(file.includes(`/node_modules/`) || !/\.[cm]?[jt]sx?$/.test(file))
			)
				return
			let source: string
			let next: ReturnType<typeof prepare>
			try {
				source = await read()
				next = prepare(source, file)
			} catch (error) {
				server.ws.send({
					type: `error`,
					err: {
						message: String(error),
						stack: error instanceof Error ? (error.stack ?? ``) : ``,
						id: file,
					},
				})
				return []
			}
			const { component, state } = next
			// Let Vite show a syntax error without navigating away.
			if (state === null) return
			const previous = stateModules.get(file)
			const sameComponents =
				component && signatures.get(file) === component.exports.join(`\0`)
			if (
				state &&
				previous &&
				canReplaceHotState(previous, describeHotState(state, component?.exports))
			)
				return batchHotUpdate(modules)
			if (!state && !previous && sameComponents)
				return options.experimentalStateHmr ? batchHotUpdate(modules) : undefined
			if (jsx || state || previous || requiresModuleReload(source, file)) {
				server.ws.send({ type: `full-reload` })
				return []
			}
		},
	}
}
