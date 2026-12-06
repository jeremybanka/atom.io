/** Inline declarations a style object changed, mapped to what they held just before the write. */
export type StyleChanges = ReadonlyMap<
	string,
	{ readonly value: string; readonly priority: string }
>

/** Dashed CSSOM names only: custom properties keep their case, standard names are lowercase. */
export function styleName(name: string): boolean {
	return /^(?:--[-\w\u0080-￿]+|-?[a-z][a-z0-9-]*)$/.test(name)
}

function styleRecord(
	style: unknown,
): Record<string, number | string | null | undefined> {
	if (
		import.meta.env.DEV &&
		style != null &&
		(typeof style !== `object` || Array.isArray(style))
	)
		throw new TypeError(`spa: style object required`)
	return (style ?? {}) as Record<string, number | string | null | undefined>
}

/**
 * Write the declarations a style object owns. A key is written only when its value differs from
 * the previous object's value, and removed only when a key the previous object had becomes absent,
 * null or undefined. Declarations the object has never owned are left alone.
 */
export function applyStyle(
	element: Element,
	next: unknown,
	previous: unknown,
	hydrating: boolean,
): StyleChanges | undefined {
	const after = styleRecord(next)
	const before = styleRecord(previous)
	const style = (element as Element & ElementCSSInlineStyle).style
	let changes: Map<string, { value: string; priority: string }> | undefined
	for (const name in { ...before, ...after }) {
		const value = after[name]
		if (Object.is(value ?? null, before[name] ?? null)) continue
		// Browsers ignore names that are not dashed CSS names; development explains why.
		if (import.meta.env.DEV && !styleName(name)) {
			// eslint-disable-next-line no-console -- Surface a development diagnostic for the ignored key.
			console.warn(`spa: invalid style property "${name}"; use dashed names`)
			continue
		}
		const css = value == null ? `` : String(value)
		// Hydration adopts matching server declarations without rewriting the attribute.
		if (hydrating && style.getPropertyValue(name) === css) continue
		;(changes ??= new Map()).set(name, {
			value: style.getPropertyValue(name),
			priority: style.getPropertyPriority(name),
		})
		style.setProperty(name, css)
		if (import.meta.env.DEV && css && !style.getPropertyValue(name))
			// eslint-disable-next-line no-console -- Surface a development diagnostic for the rejected value.
			console.warn(`spa: invalid value for style property "${name}"`)
	}
	return changes
}
