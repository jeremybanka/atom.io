import type {
	FamilyMetadata,
	WritableHeldSelectorOptions,
	WritableHeldSelectorToken,
} from "atom.io"

import { writeToCache } from "../caching.ts"
import { newest } from "../lineage.ts"
import type { WritableHeldSelector } from "../state-types.ts"
import type { Store } from "../store/index.ts"
import { recordStoreChange, StateSubject } from "../store-observation.ts"
import type { RootStore } from "../transaction/index.ts"
import { heldValue } from "./held-value.ts"
import { selectorToolkits } from "./selector-toolkits.ts"

export function createWritableHeldSelector<T extends object>(
	store: Store,
	options: WritableHeldSelectorOptions<T>,
	family: FamilyMetadata | undefined,
): WritableHeldSelectorToken<T> {
	const target = newest(store)
	const subject = new StateSubject<{ newValue: T; oldValue: T }>(
		store,
		options.key,
	)
	const { key } = options
	const type = `writable_held_selector` as const
	store.logger.info(`🔨`, type, key, `is being created`)

	const tools = selectorToolkits(target, type, key)
	const getFrom = (innerTarget: Store) => {
		const value = heldValue(innerTarget, mySelector)
		options.get(tools.reader(innerTarget), value)
		writeToCache(innerTarget, mySelector, value)
		store.logger.info(`✨`, type, key, `=`, value)
		return value
	}
	const setSelf = (newValue: T, innerTarget: Store = target): void => {
		options.set(tools.writer(innerTarget), newValue)
	}

	const mySelector: WritableHeldSelector<T> = {
		...options,
		type,
		subject,
		getFrom,
		setSelf,
		install: (s: RootStore) => createWritableHeldSelector(s, options, family),
	}
	if (family) mySelector.family = family

	target.writableSelectors.set(key, mySelector)
	recordStoreChange(target, `states`, key)

	const token: WritableHeldSelectorToken<T> = { key, type }
	if (family) token.family = family

	return token
}
