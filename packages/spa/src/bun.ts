import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"

import type { BunPlugin, OnLoadArgs } from "bun"

import { compile } from "./compiler.ts"
import {
	canReplaceHotState,
	describeHotState,
	type HotStateBoundary,
	prepareHotModule,
	requiresModuleReload,
} from "./compiler-hmr.ts"

function sourceSignature(source: string): string {
	return createHash(`sha256`).update(source).digest(`hex`)
}

function withHotSignature(
	code: string,
	signature: string | null,
	selfAccept: boolean,
	flush?: string,
): string {
	const value = JSON.stringify(signature)
	const accept = selfAccept ? `\n\timport.meta.hot.accept();` : ``
	const update = flush
		? `\n\timport.meta.hot.on("bun:afterUpdate", ${flush});`
		: ``
	// Bun may accept a dependency edit through its importing component. Persist
	// the signature so the edited module can request its own reload when needed.
	return `${code}
;if (import.meta.hot) {
	const data = import.meta.hot.data;
	const previous = data.atomIoSpaSignature;
	data.atomIoSpaSignature = ${value};
	if (previous !== undefined && previous !== ${value}) {
		globalThis.location.reload();
	}${accept}${update}
}
`
}

// Bun passes this at runtime, but bun-types 1.5.0 does not declare it.
type BuildSide = { side?: `client` | `server` }

export interface SpaBunPluginOptions {
	experimentalStateHmr?: boolean
}

export function createSpaBunPlugin(
	options: SpaBunPluginOptions = {},
): BunPlugin {
	return {
		name: `@atom.io/spa`,
		setup(build) {
			if (!build.config) return
			const states = new Map<
				string,
				{ boundary: HotStateBoundary; signature: string }
			>()
			let revision = 0
			build.onLoad(
				{ filter: /\.(?:[cm]?[jt]s|[jt]sx)$/, namespace: `file` },
				async ({ path, loader, side }: OnLoadArgs & BuildSide) => {
					// A server build also loads the browser modules of its HTML imports.
					if (side === `server` || /[/\\]node_modules[/\\]/.test(path)) return
					const source = await readFile(path, `utf8`)
					const jsx = loader === `tsx` || loader === `jsx`
					const compiled = jsx ? compile(source, path) : undefined
					const previous = states.get(path)
					const { component, state } = prepareHotModule(
						source,
						path,
						compiled,
						options.experimentalStateHmr ? previous !== undefined : undefined,
						options.experimentalStateHmr,
					)
					const result = component ?? state ?? compiled
					let signature: string | null
					if (state) {
						const boundary = describeHotState(state, component?.exports)
						signature =
							previous && canReplaceHotState(previous.boundary, boundary)
								? previous.signature
								: `state:${++revision}`
						states.set(path, { boundary, signature })
					} else if (component) {
						signature = JSON.stringify(component.exports)
					} else {
						signature =
							jsx || requiresModuleReload(source, path)
								? sourceSignature(source)
								: null
					}
					let contents = withHotSignature(
						result?.code ?? source,
						signature,
						!component && signature !== null,
						state?.flush,
					)
					if (result) {
						const map = Buffer.from(result.map.toString()).toString(`base64`)
						contents += `//# sourceMappingURL=data:application/json;base64,${map}\n`
					}
					return {
						contents,
						loader: loader === `tsx` ? `ts` : loader === `jsx` ? `js` : loader,
					}
				},
			)
		},
	}
}

export default createSpaBunPlugin()
