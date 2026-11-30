import type { RootStore } from "atom.io/internal"
import { IMPLICIT } from "atom.io/internal"
import type { Context, FlowComponent, FlowProps } from "solid-js"
import { createContext, useContext } from "solid-js"

declare global {
	var ATOM_IO_SOLID_STORE_CONTEXTS:
		| WeakMap<typeof createContext, Context<RootStore>>
		| undefined
}

// The factory identifies the Solid instance that owns the context's provider.
const storeContexts = (globalThis.ATOM_IO_SOLID_STORE_CONTEXTS ??= new WeakMap())
export const StoreContext: Context<RootStore> =
	storeContexts.get(createContext) ?? createContext(IMPLICIT.STORE)
storeContexts.set(createContext, StoreContext)

export function useStore(): RootStore {
	return useContext(StoreContext)
}

export function StoreProvider(
	props: FlowProps<{ store?: RootStore }>,
): ReturnType<FlowComponent> {
	// Solid 2 contexts are themselves provider components.
	const provide: FlowComponent<{ value: RootStore }> =
		typeof StoreContext === `function`
			? StoreContext
			: (StoreContext as { Provider: FlowComponent<{ value: RootStore }> })
					.Provider
	return provide({
		value: props.store ?? IMPLICIT.STORE,
		get children() {
			return props.children
		},
	})
}
