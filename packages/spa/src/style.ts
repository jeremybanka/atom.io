import type { Capability } from "./capabilities.ts"

interface StyleAttributes<Kind extends string> {
	[property: `style:${string}`]: Kind extends `dom`
		? string | number | null | undefined
		: never
}

function declarationName(binding: string): string {
	return binding.startsWith(`var-`) ? `--${binding.slice(4)}` : binding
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
		attach(target) {
			if (target.kind !== `dom` || !(`style` in (target.node as Element)))
				throw new Error(`spa/style: expected a styleable DOM element`)
			const { style } = target.node as HTMLElement | SVGElement
			let previous = new Map<string, unknown>()
			return {
				update(props, previousStyle) {
					const next = new Map(
						Object.entries(props).map(([name, value]) => [
							declarationName(name),
							value,
						]),
					)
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
