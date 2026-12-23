import type {
	FamilyMetadata,
	StateUpdate,
	WritablePureSelectorOptions,
	WritablePureSelectorToken,
} from "atom.io"
import type { Canonical } from "atom.io/foundations/canonical"

import { newest } from "../lineage.ts"
import type { WritablePureSelector } from "../state-types.ts"
import type { Store } from "../store/index.ts"
import { recordStoreChange, StateSubject } from "../store-observation.ts"
import type { RootStore } from "../transaction/index.ts"
import { selectorToolkits } from "./selector-toolkits.ts"

export function createWritablePureSelector<T, K extends Canonical, E>(
	store: Store,
	options: WritablePureSelectorOptions<T, E>,
	family: FamilyMetadata<K> | undefined,
): WritablePureSelectorToken<T, K, E> {
	const target = newest(store)
	const subject = new StateSubject<StateUpdate<E | T>>(store, options.key)
	const key = options.key
	const type = `writable_pure_selector` as const
	store.logger.info(`🔨`, type, key, `is being created`)

	const tools = selectorToolkits(target, type, key)
	const getFrom = (innerTarget: Store) => {
		const value = options.get(tools.reader(innerTarget))
		store.logger.info(`✨`, type, key, `=`, value)
		return value
	}
	const setSelf = (newValue: T, innerTarget: Store = target): void => {
		options.set(tools.writer(innerTarget), newValue)
	}

	const mySelector: WritablePureSelector<T, E> = {
		...options,
		type,
		subject,
		getFrom,
		setSelf,
		install: (s: RootStore) => createWritablePureSelector(s, options, family),
	}
	if (family) mySelector.family = family

	target.writableSelectors.set(key, mySelector)
	recordStoreChange(target, `states`, key)

	const token: WritablePureSelectorToken<T> = { key, type }
	if (family) token.family = family

	return token
}
