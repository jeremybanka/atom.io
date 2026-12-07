/**
 * An intrinsic element descriptor that any SPA runtime renders.
 *
 * Devtools depends on its own SPA, which may differ from the application's.
 * Its components therefore return this plain descriptor instead of the
 * descriptor type of either SPA copy, and never call SPA lifecycle hooks.
 */
export interface HostElement {
	type: string
	props: Record<string, unknown>
}

/**
 * Render a host element in the application's SPA and mount a separately
 * rendered view in it once attached. The view owns its own root, so the
 * application and devtools can run different SPA versions over one store.
 */
export function hostElement(
	tag: string,
	className: string | undefined,
	mount: (host: HTMLElement) => { dispose(): void },
): HostElement {
	let mounted: { dispose(): void } | undefined
	const ref = (node: HTMLElement | null): void => {
		mounted?.dispose()
		mounted = node ? mount(node) : undefined
	}
	return {
		type: tag,
		props: className === undefined ? { ref } : { class: className, ref },
	}
}
