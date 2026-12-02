import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"

import type { BunPlugin } from "bun"

import { compile } from "./compiler.ts"
import { hotModule, requiresModuleReload } from "./compiler-hmr.ts"

function sourceSignature(source: string): string {
	return createHash(`sha256`).update(source).digest(`hex`)
}

function withHotSignature(
	code: string,
	signature: string | null,
	selfAccept: boolean,
): string {
	const value = JSON.stringify(signature)
	const accept = selfAccept ? `\n\timport.meta.hot.accept();` : ``
	// Bun may accept a dependency edit through its importing component. Persist
	// the signature so the edited module can request its own reload when needed.
	return `${code}
;if (import.meta.hot) {
	const data = import.meta.hot.data;
	const previous = data.atomIoSpaSignature;
	data.atomIoSpaSignature = ${value};
	if (previous !== undefined && previous !== ${value}) {
		globalThis.location.reload();
	}${accept}
}
`
}

const spa: BunPlugin = {
	name: `@atom.io/spa`,
	setup(build) {
		if (!build.config || (build.config.target ?? `browser`) !== `browser`) return
		build.onLoad(
			{ filter: /\.(?:[cm]?[jt]s|[jt]sx)$/, namespace: `file` },
			async ({ path, loader }) => {
				if (/[/\\]node_modules[/\\]/.test(path)) return
				const source = await readFile(path, `utf8`)
				if (loader !== `tsx` && loader !== `jsx`) {
					// Track plain modules that gain or lose their runtime definitions.
					const reload = requiresModuleReload(source, path)
					return {
						contents: withHotSignature(
							source,
							reload ? sourceSignature(source) : null,
							reload,
						),
						loader,
					}
				}
				const compiled = compile(source, path)
				const hot = hotModule(compiled.code, path, compiled.map)
				const signature = hot
					? JSON.stringify(hot.exports)
					: sourceSignature(source)
				const map = hot?.map ?? compiled.map.toString()
				const contents = withHotSignature(
					hot?.code ?? compiled.code,
					signature,
					!hot,
				)
				return {
					contents: `${contents}//# sourceMappingURL=data:application/json;base64,${Buffer.from(map).toString(`base64`)}\n`,
					loader: loader === `tsx` ? `ts` : `js`,
				}
			},
		)
	},
}

export default spa
