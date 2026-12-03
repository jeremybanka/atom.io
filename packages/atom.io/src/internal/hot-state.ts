import type {
	ReadonlyPureSelectorFamilyOptions,
	ReadonlyPureSelectorFamilyToken,
	ReadonlyPureSelectorOptions,
	ReadonlyPureSelectorToken,
	RegularAtomFamilyOptions,
	RegularAtomFamilyToken,
	RegularAtomOptions,
	RegularAtomToken,
} from "atom.io"
import type { Canonical } from "atom.io/foundations/canonical"
import { parseJson } from "atom.io/foundations/json"

import {
	createRegularAtom,
	registerRegularAtom,
	startRegularAtomEffects,
} from "./atom/create-regular-atom.ts"
import { deleteCachedValue } from "./caching.ts"
import { createReadonlyPureSelectorFamily } from "./families/create-readonly-pure-selector-family.ts"
import {
	createRegularAtomFamily,
	regularAtomFamilyMemberOptions,
} from "./families/create-regular-atom-family.ts"
import { readOrComputeValue } from "./get-state/read-or-compute-value.ts"
import { clearSelectorDependencies } from "./selector/clear-selector-dependencies.ts"
import { createReadonlyPureSelector } from "./selector/create-readonly-pure-selector.ts"
import type { ReadonlyPureSelector, RegularAtom } from "./state-types.ts"
import { deposit, IMPLICIT } from "./store/index.ts"
import { clearTimelineInStore } from "./timeline/clear-timeline.ts"
import type { RootStore } from "./transaction/index.ts"
import { notifyStateUpdate } from "./transaction/transaction-notification-batch.ts"

interface HotState {
	definitions: Map<string, string>
	atoms: Set<string>
	selectors: Set<string>
	timelines: Set<string>
}

const stores = new WeakMap<RootStore, HotState>()

function hotState(store: RootStore): HotState {
	let state = stores.get(store)
	if (!state) {
		state = {
			definitions: new Map(),
			atoms: new Set(),
			selectors: new Set(),
			timelines: new Set(),
		}
		stores.set(store, state)
	}
	return state
}

function clearHotTimelines(store: RootStore, topics: string[]): void {
	const keys = new Set(
		topics.map((topic) => store.timelineTopics.getRelatedKey(topic)),
	)
	for (const key of keys) {
		if (key === undefined) continue
		hotState(store).timelines.add(key)
		clearTimelineInStore(store, { type: `timeline`, key })
	}
}

function replaceAtoms<T, E>(
	store: RootStore,
	entries: { previous: RegularAtom<T, E>; options: RegularAtomOptions<T, E> }[],
	registerFamily?: () => void,
): void {
	const hot = hotState(store)
	for (const { previous } of entries) previous.cleanup?.()
	registerFamily?.()
	const replacements = entries.map(({ previous, options }) => {
		const key = options.key
		deleteCachedValue(store, key)
		store.atomsThatAreDefault.delete(key)
		for (const selector of store.selectorAtoms.getRelatedKeys(key) ?? [])
			deleteCachedValue(store, selector)
		hot.atoms.add(key)
		const atom = registerRegularAtom(
			store,
			options,
			previous.family,
			previous.internalRoles,
			previous.subject,
		)
		return { atom, effects: options.effects }
	})
	for (const { atom, effects } of replacements)
		startRegularAtomEffects(store, atom, deposit(atom), effects, true)
}

export function hotAtom<T, E = never>(
	signature: string,
	options: RegularAtomOptions<T, E>,
): RegularAtomToken<T, any, E> {
	const store = IMPLICIT.STORE
	const { definitions } = hotState(store)
	const id = `atom:${options.key}`
	const previous = store.atoms.get(options.key)
	let token: RegularAtomToken<T, any, E>
	if (previous?.type === `atom` && definitions.has(id)) {
		if (definitions.get(id) !== signature) {
			replaceAtoms(store, [{ previous, options }])
			clearHotTimelines(store, [options.key])
		}
		token = { type: `atom`, key: options.key }
	} else {
		token = createRegularAtom(store, options, undefined)
	}
	definitions.set(id, signature)
	return token
}

export function hotAtomFamily<T, K extends Canonical, E = never>(
	signature: string,
	options: RegularAtomFamilyOptions<T, K, E>,
): RegularAtomFamilyToken<T, K, E> {
	const store = IMPLICIT.STORE
	const hot = hotState(store)
	const id = `atom_family:${options.key}`
	const previous = store.families.get(options.key)
	let token: RegularAtomFamilyToken<T, K, E>
	if (previous?.type === `atom_family` && hot.definitions.has(id)) {
		if (hot.definitions.get(id) !== signature) {
			const entries = []
			for (const atom of store.atoms.values()) {
				if (atom.type !== `atom` || atom.family?.key !== options.key) continue
				const { subKey } = atom.family
				entries.push({
					previous: atom,
					options: regularAtomFamilyMemberOptions(
						options,
						parseJson(subKey),
						subKey,
					),
				})
			}
			replaceAtoms(store, entries, () => {
				store.defaults.delete(options.key)
				createRegularAtomFamily(
					store,
					options,
					previous.internalRoles,
					previous.subject,
				)
			})
			clearHotTimelines(store, [
				options.key,
				...entries.map(({ previous: atom }) => atom.key),
			])
		}
		token = { type: `atom_family`, key: options.key }
	} else {
		token = createRegularAtomFamily(store, options)
	}
	hot.definitions.set(id, signature)
	return token
}

export function hotReadonlySelector<T, E = never>(
	signature: string,
	options: ReadonlyPureSelectorOptions<T, E>,
): ReadonlyPureSelectorToken<T, any, E> {
	const store = IMPLICIT.STORE
	const hot = hotState(store)
	const id = `readonly_pure_selector:${options.key}`
	const previous = store.readonlySelectors.get(options.key)
	const last = hot.definitions.get(id)
	const token = { type: `readonly_pure_selector`, key: options.key } as const
	if (previous?.type === token.type && last !== undefined) {
		if (last === signature) return token
		replaceReadonlySelector(store, previous, () => {
			createReadonlyPureSelector(store, options, undefined)
		})
	} else {
		createReadonlyPureSelector(store, options, undefined)
	}
	hot.definitions.set(id, signature)
	return token
}

export function hotReadonlySelectorFamily<T, K extends Canonical, E = never>(
	signature: string,
	options: ReadonlyPureSelectorFamilyOptions<T, K, E>,
): ReadonlyPureSelectorFamilyToken<T, K, E> {
	const store = IMPLICIT.STORE
	const { definitions } = hotState(store)
	const id = `readonly_pure_selector_family:${options.key}`
	const previous = store.families.get(options.key)
	const last = definitions.get(id)
	if (previous?.type === `readonly_pure_selector_family` && last === signature)
		return { type: previous.type, key: previous.key }

	const token = createReadonlyPureSelectorFamily(
		store,
		options,
		previous?.internalRoles,
	)
	if (previous?.type === token.type && last !== undefined) {
		const family = store.families.get(options.key)
		if (family?.type === token.type) {
			for (const member of [...store.readonlySelectors.values()]) {
				if (
					member.type !== `readonly_pure_selector` ||
					member.family?.key !== options.key
				)
					continue
				const { subKey } = member.family
				replaceReadonlySelector(store, member, () => {
					family.create(parseJson(subKey))
				})
			}
		}
	}
	definitions.set(id, signature)
	return token
}

function replaceReadonlySelector(
	store: RootStore,
	previous: ReadonlyPureSelector<any, any>,
	create: () => void,
): void {
	const hot = hotState(store)
	const affected = new Set([previous.key])
	for (const key of affected) {
		hot.selectors.add(key)
		deleteCachedValue(store, key)
		for (const [
			downstream,
			{ source },
		] of store.selectorGraph.getRelationEntries({
			upstreamSelectorKey: key,
		}))
			if (source === key) affected.add(downstream)
	}
	clearSelectorDependencies(store, previous.key)
	for (const stop of previous.rootSubscriptions?.values() ?? []) stop()
	previous.rootSubscriptions?.clear()
	create()
	const replacement = store.readonlySelectors.get(previous.key)!
	// Root subscriptions close over the selector object itself.
	delete previous.catch
	Object.assign(previous, replacement, {
		subject: previous.subject,
		rootSubscriptions: previous.rootSubscriptions,
	})
	store.readonlySelectors.set(previous.key, previous)
}

/** Publish fresh values after the bundler has evaluated the updated modules. */
export function flushHotState(): void {
	const store = IMPLICIT.STORE
	const hot = stores.get(store)
	if (!hot) return
	const { atoms, selectors, timelines } = hot
	hot.atoms = new Set()
	hot.selectors = new Set()
	hot.timelines = new Set()
	const muted = [...timelines].flatMap((key) => {
		const timeline = store.timelines.get(key)
		if (timeline?.timeTraveling !== null) return []
		timeline.timeTraveling = `into_future`
		return [timeline]
	})
	try {
		for (const key of atoms) {
			const atom = store.atoms.get(key)
			if (atom?.subject.subscribers.size)
				notifyStateUpdate(store, atom, {
					newValue: readOrComputeValue(store, atom),
				})
		}
		for (const key of selectors) {
			const selector =
				store.readonlySelectors.get(key) ?? store.writableSelectors.get(key)
			if (selector?.subject.subscribers.size)
				notifyStateUpdate(store, selector, {
					newValue: readOrComputeValue(store, selector),
				})
		}
	} finally {
		for (const timeline of muted) timeline.timeTraveling = null
	}
}
