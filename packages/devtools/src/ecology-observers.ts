import {
	arbitrary,
	deposit,
	getFromStore,
	type RootStore,
	subscribeToState,
} from "atom.io/internal"
import { observeStore, peekStateDefinition } from "atom.io/introspection"

export interface EcologyObservers {
	has(key: string): boolean
	set(key: string, observed: boolean): void
}

/** Own the experimental subscriptions independently of which editor rows are visible. */
export function createEcologyObservers(
	store: RootStore,
	countsChanged?: () => void,
): EcologyObservers & { dispose(): void } {
	const subscriber = arbitrary()
	const active = new Map<string, { definition: object; stop(): void }>()
	const detach = (key: string) => {
		active.get(key)?.stop()
		active.delete(key)
	}
	const stopTracking = observeStore(store, ({ states, observers }) => {
		if (observers?.size) countsChanged?.()
		for (const key of states) {
			const watch = active.get(key)
			if (watch && watch.definition !== peekStateDefinition(store, key))
				detach(key)
		}
	})
	return {
		has: (key: string) => active.has(key),
		set(key: string, observed: boolean) {
			const definition = peekStateDefinition(store, key)
			if (!observed) {
				detach(key)
				return
			}
			if (!definition) throw new Error(`State was disposed.`)
			if (active.get(key)?.definition === definition) return
			detach(key)
			const token = deposit(definition)
			getFromStore(store, token)
			if (definition !== peekStateDefinition(store, key))
				throw new Error(`State was disposed.`)
			active.set(key, {
				definition,
				stop: subscribeToState(store, token, subscriber, () => {}),
			})
		},
		dispose() {
			stopTracking()
			for (const key of active.keys()) detach(key)
		},
	}
}
