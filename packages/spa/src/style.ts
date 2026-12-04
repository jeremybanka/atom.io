import type { Capability } from "./capabilities.ts"
import { styleDeclarationName, type StyleValue } from "./style-declarations.ts"

interface StyleAttributes<Kind extends string> {
	[property: `style:${string}`]: Kind extends `dom` ? StyleValue : never
}

function readBindings(props: Record<string, unknown>): Map<string, StyleValue> {
	const declarations = new Map<string, StyleValue>()
	for (const [binding, value] of Object.entries(props)) {
		if (value != null && typeof value !== `string` && typeof value !== `number`)
			throw new TypeError(`spa/style: expected a CSS value for style:${binding}`)
		const name = styleDeclarationName(
			binding.startsWith(`var-`) ? `--${binding.slice(4)}` : binding,
		)
		if (name !== undefined) declarations.set(name, value)
	}
	return declarations
}

// eslint-disable-next-line quotes -- TypeScript module augmentation requires a string literal.
declare module "@atom.io/spa/jsx-runtime" {
	// oxlint-disable-next-line typescript/no-empty-interface -- Declaration merging supplies optional style attributes.
	interface CapabilityAttributes<
		Kind extends string,
	> extends StyleAttributes<Kind> {}
}

/** Bind individual inline CSS declarations on DOM elements. */
export function styleCapability(): Capability {
	return {
		namespace: `style`,
		serverStyle: readBindings,
		attach(target) {
			const style = (target.node as ElementCSSInlineStyle | null | undefined)
				?.style
			if (
				target.kind !== `dom` ||
				typeof style?.setProperty !== `function` ||
				typeof style.removeProperty !== `function`
			)
				throw new Error(`spa/style: expected a styleable DOM element`)
			let previous = new Map<string, StyleValue>()
			return {
				update(props, previousStyle) {
					const next = readBindings(props)
					for (const name of previous.keys())
						if (!next.has(name)) style.removeProperty(name)
					for (const [name, value] of next) {
						if (
							previousStyle === undefined &&
							previous.has(name) &&
							Object.is(previous.get(name), value)
						)
							continue
						if (value == null) style.removeProperty(name)
						else style.setProperty(name, String(value))
					}
					previous = next
				},
				dispose() {
					for (const name of previous.keys()) style.removeProperty(name)
				},
			}
		},
	}
}
