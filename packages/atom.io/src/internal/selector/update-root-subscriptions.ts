import type { Selector } from "../state-types.ts"
import type { Store } from "../store/index.ts"
import { subscribeToRootDependency } from "../subscribe/subscribe-to-root-atoms.ts"
import { traceRootSelectorAtoms } from "./trace-selector-atoms.ts"

// Low-level store listeners also track root changes, e.g. to pull remote atoms.
export const ROOTS_CHANGED: unique symbol = Symbol(`ROOTS_CHANGED`)

export function updateRootSubscriptions(
	store: Store,
	selector: Selector<any, any>,
): boolean {
	const roots = selector.rootSubscriptions
	if (!roots) return false
	let changed = false
	const dependencies = traceRootSelectorAtoms(store, selector.key)
	for (const [atomKey, unsubscribe] of roots) {
		if (dependencies.has(atomKey)) dependencies.delete(atomKey)
		else {
			changed = true
			unsubscribe()
			roots.delete(atomKey)
		}
	}
	for (const [atomKey, atom] of dependencies)
		roots.set(atomKey, subscribeToRootDependency(store, selector, atom))
	return changed || dependencies.size > 0
}
