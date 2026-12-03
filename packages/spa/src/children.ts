import type { Canonical } from "atom.io/foundations/canonical"

import type { Accessor, Children, SpaElement } from "./core.ts"
import { Fragment } from "./jsx-runtime.ts"

type Child = SpaElement | string | number | bigint

/** Map renderable child descriptors without mounting their components. */
export function mapChildren(
	read: Accessor<Children>,
	map: (child: Child, index: number, key: Canonical | undefined) => Children,
): Accessor<Children[]> {
	return () => {
		const mapped: Children[] = []
		let index = 0
		function append(value: Children): void {
			if (value == null || typeof value === `boolean`) {
				// Keep the renderer's positional slot without advancing the item index.
				mapped.push(value)
				return
			}
			if (typeof value === `function`) {
				append(value())
				return
			}
			if (Array.isArray(value)) {
				for (const child of value) append(child)
				return
			}
			const child = value as Child
			const element = typeof child === `object` ? child : undefined
			const key: Canonical | undefined = element?.props[`key`]
			if (
				element &&
				key === undefined &&
				(!element.type || element.type === Fragment)
			)
				append(element.props[`children`])
			else mapped.push(map(child, index++, key))
		}
		append(read())
		return mapped
	}
}
