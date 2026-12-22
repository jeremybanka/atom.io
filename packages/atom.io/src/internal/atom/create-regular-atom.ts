import type {
	FamilyMetadata,
	Loadable,
	RegularAtomOptions,
	RegularAtomToken,
	UpdateHandler,
} from "atom.io"
import type { Canonical } from "atom.io/foundations/canonical"

import { deleteCachedValue, writeToCache } from "../caching.ts"
import { readOrComputeValue } from "../get-state/read-or-compute-value.ts"
import { isFn } from "../is-fn.ts"
import { eldest, newest } from "../lineage.ts"
import { resetInStore, setIntoStore } from "../set-state/index.ts"
import type { RegularAtom } from "../state-types.ts"
import type { Store } from "../store/index.ts"
import { deposit } from "../store/index.ts"
import { recordStoreChange, StateSubject } from "../store-observation.ts"
import { subscribeToState } from "../subscribe/index.ts"
import type { RootStore } from "../transaction/index.ts"
import type { InternalRole } from "./has-role.ts"

export function createRegularAtom<T, K extends Canonical, E>(
	store: Store,
	options: RegularAtomOptions<T, E>,
	family: FamilyMetadata<K> | undefined,
	internalRoles?: InternalRole[],
): RegularAtomToken<T, K, E> {
	const type = `atom`
	const { key } = options
	store.logger.info(`🔨`, type, key, `is being created`)

	const target = newest(store)
	const existing = target.atoms.get(key)
	if (existing?.type === type && store.config.isProduction === true) {
		store.logger.error(
			`❌`,
			`atom`,
			key,
			`Tried to create atom, but it already exists in the store.`,
		)
		return deposit(existing) as RegularAtomToken<T, K, E>
	}
	const atom = registerRegularAtom(store, options, family, internalRoles)
	const token = deposit(atom) as RegularAtomToken<T, K, E>
	startRegularAtomEffects(store, atom, token, options.effects)
	store.on.atomCreation.next(token)
	return token
}

export function registerRegularAtom<T, K extends Canonical, E>(
	store: Store,
	options: RegularAtomOptions<T, E>,
	family?: FamilyMetadata<K>,
	internalRoles?: InternalRole[],
	subject: RegularAtom<T, E>[`subject`] = new StateSubject(store, options.key),
): RegularAtom<T, E> {
	const { key } = options
	const type = `atom`
	const atom: RegularAtom<T, E> = {
		...options,
		type,
		install: (s: RootStore) => {
			s.logger.info(`🛠️`, type, key, `installing in store "${s.config.name}"`)
			return createRegularAtom(s, options, family)
		},
		subject,
	}
	if (family) atom.family = family
	if (internalRoles) atom.internalRoles = internalRoles
	const target = newest(store)
	target.atoms.set(key, atom)
	recordStoreChange(target, `states`, key)
	return atom
}

export function startRegularAtomEffects<T, K extends Canonical, E>(
	store: Store,
	atom: RegularAtom<T, E>,
	token: RegularAtomToken<T, K, E>,
	effects: RegularAtomOptions<T, E>[`effects`],
	quietSetup = false,
): void {
	if (effects) {
		let effectIndex = 0
		let active = true
		const subscriptions: (() => void)[] = []
		const cleanupFunctions: (Promise<(() => void) | void> | (() => void))[] = []
		let settingUp = quietSetup
		const invalidateReaders = () => {
			for (const selector of store.selectorAtoms.getRelatedKeys(atom.key) ?? [])
				deleteCachedValue(store, selector)
		}
		for (const effect of effects) {
			const subscriptionKey = `effect[${effectIndex++}]`
			const cleanup = effect({
				resetSelf: () => {
					if (!active) return
					if (settingUp) {
						deleteCachedValue(store, atom.key)
						invalidateReaders()
					} else {
						resetInStore(store, token)
					}
				},
				setSelf: (next) => {
					if (!active) return
					if (settingUp) {
						const value = isFn(next)
							? next(readOrComputeValue(store, atom, `mut`) as T)
							: next
						writeToCache(store, atom, value)
						invalidateReaders()
					} else {
						setIntoStore(store, token, next)
					}
				},
				onSet: (handle: UpdateHandler<T>) => {
					if (!active) return
					const unsubscribe = subscribeToState(
						store,
						token,
						subscriptionKey,
						handle,
					)
					subscriptions.push(unsubscribe)
					return unsubscribe
				},
				token: token as any,
				store: eldest(store),
			})
			if (cleanup) {
				cleanupFunctions.push(cleanup)
			}
		}
		settingUp = false
		atom.cleanup = () => {
			if (!active) return
			active = false
			for (const unsubscribe of subscriptions) unsubscribe()
			for (const cleanup of cleanupFunctions) {
				if (cleanup instanceof Promise) {
					void cleanup.then((loaded) => loaded?.())
				} else {
					cleanup()
				}
			}
		}
	}
}
