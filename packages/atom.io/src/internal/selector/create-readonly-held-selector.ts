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
import { clearSelectorDependencies } from "./clear-selector-dependencies.ts"
import { registerSelector } from "./register-selector.ts"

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
	const covered = new Set<string>()
	const { key, const: constant } = options
	const type = `readonly_held_selector` as const
	store.logger.info(`🔨`, type, key, `is being created`)

	const { get, find, json, relations } = registerSelector(
		target,
		type,
		key,
		covered,
	)

	const getFrom = (innerTarget: Store) => {
		clearSelectorDependencies(innerTarget, key)
		try {
			options.get({ get, find, json, relations }, constant)
			writeToCache(innerTarget, readonlySelector, constant)
			store.logger.info(`✨`, type, key, `=`, constant)
			return constant
		} finally {
			covered.clear()
		}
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
