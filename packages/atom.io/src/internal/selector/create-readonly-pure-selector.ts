import type {
	FamilyMetadata,
	ReadonlyPureSelectorOptions,
	ReadonlyPureSelectorToken,
	StateUpdate,
} from "atom.io"
import type { Canonical } from "atom.io/foundations/canonical"

import { newest } from "../lineage.ts"
import type { ReadonlyPureSelector } from "../state-types.ts"
import type { Store } from "../store/index.ts"
import { recordStoreChange, StateSubject } from "../store-observation.ts"
import type { RootStore } from "../transaction/index.ts"
import { selectorToolkits } from "./selector-toolkits.ts"

export function createReadonlyPureSelector<T, K extends Canonical, E>(
	store: Store,
	options: ReadonlyPureSelectorOptions<T, E>,
	family: FamilyMetadata<K> | undefined,
): ReadonlyPureSelectorToken<T, K, E> {
	const target = newest(store)
	const subject = new StateSubject<StateUpdate<E | T>>(store, options.key)
	const key = options.key
	const type = `readonly_pure_selector` as const
	store.logger.info(`🔨`, type, key, `is being created`)

	const tools = selectorToolkits(target, type, key)
	const getFrom = (innerTarget: Store) => {
		const value = options.get(tools.reader(innerTarget))
		store.logger.info(`✨`, type, key, `=`, value)
		return value
	}

	const readonlySelector: ReadonlyPureSelector<T, E> = {
		...options,
		type,
		subject,
		getFrom,
		install: (s: RootStore) => createReadonlyPureSelector(s, options, family),
	}
	if (family) readonlySelector.family = family

	target.readonlySelectors.set(key, readonlySelector)
	recordStoreChange(target, `states`, key)

	const token: ReadonlyPureSelectorToken<T> = { key, type }
	if (family) token.family = family

	return token
}
