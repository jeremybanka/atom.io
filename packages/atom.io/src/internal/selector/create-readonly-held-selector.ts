import type {
	FamilyMetadata,
	ReadonlyHeldSelectorOptions,
	ReadonlyHeldSelectorToken,
} from "atom.io"

import { writeToCache } from "../caching.ts"
import { newest } from "../lineage.ts"
import type { ReadonlyHeldSelector } from "../state-types.ts"
import type { Store } from "../store/index.ts"
import { recordStoreChange, StateSubject } from "../store-observation.ts"
import type { RootStore } from "../transaction/index.ts"
import { heldValue } from "./held-value.ts"
import { selectorToolkits } from "./selector-toolkits.ts"

export function createReadonlyHeldSelector<T extends object>(
	store: Store,
	options: ReadonlyHeldSelectorOptions<T>,
	family: FamilyMetadata | undefined,
): ReadonlyHeldSelectorToken<T> {
	const target = newest(store)
	const subject = new StateSubject<{ newValue: T; oldValue: T }>(
		store,
		options.key,
	)
	const { key } = options
	const type = `readonly_held_selector` as const
	store.logger.info(`🔨`, type, key, `is being created`)

	const tools = selectorToolkits(target, type, key)
	const getFrom = (innerTarget: Store) => {
		const value = heldValue(innerTarget, readonlySelector)
		options.get(tools.reader(innerTarget), value)
		writeToCache(innerTarget, readonlySelector, value)
		store.logger.info(`✨`, type, key, `=`, value)
		return value
	}

	const readonlySelector: ReadonlyHeldSelector<T> = {
		...options,
		type,
		subject,
		getFrom,
		install: (s: RootStore) => createReadonlyHeldSelector(s, options, family),
	}
	if (family) readonlySelector.family = family

	target.readonlySelectors.set(key, readonlySelector)
	recordStoreChange(target, `states`, key)
	const token: ReadonlyHeldSelectorToken<T> = { key, type }
	if (family) token.family = family

	return token
}
