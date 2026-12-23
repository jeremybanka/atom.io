import type { ViewOf } from "atom.io"

import { readFromCache, writeToCache } from "../caching.ts"
import { isFn } from "../is-fn.ts"
import { safeCompute } from "../safe-compute.ts"
import { getSelectorDependencyKeys } from "../selector/get-selector-dependency-keys.ts"
import { computeHeldValue, heldValue } from "../selector/held-value.ts"
import type { ReadableState } from "../state-types.ts"
import type { Store } from "../store/index.ts"
import { type ChildStore, isChildStore } from "../transaction/is-root-store.ts"

export function readOrComputeValue<T, E>(
	target: Store,
	state: ReadableState<T, E>,
	mut?: undefined,
): ViewOf<E | T>
export function readOrComputeValue<T, E>(
	target: Store,
	state: ReadableState<T, E>,
	mut: `mut`,
): E | T
export function readOrComputeValue<T, E>(
	target: Store,
	state: ReadableState<T, E>,
	mut: `mut` | undefined,
): E | T {
	if (target.valueMap.has(state.key)) {
		if (
			!isChildStore(target) ||
			state.type === `atom` ||
			state.type === `mutable_atom` ||
			target.valueMap.hasOwn(state.key)
		)
			return readFromCache(target, state, mut)
		if (canInheritSelector(target, state.key)) {
			if (
				state.type === `readonly_held_selector` ||
				state.type === `writable_held_selector`
			)
				return heldValue(target, state)
			return readFromCache(target, state, mut)
		}
	}
	target.logger.info(`❔`, state.type, state.key, `value not found in cache`)
	const { key } = state
	switch (state.type) {
		case `readonly_held_selector`:
		case `writable_held_selector`:
			target.logger.info(`🧮`, state.type, key, `computing value`)
			return computeHeldValue(target, state)
		case `writable_pure_selector`:
		case `readonly_pure_selector`:
			return safeCompute(target, state)
		case `atom`: {
			const value = safeCompute(target, state)
			if (isChildStore(target) && isFn(state.default)) {
				target.initializedAtoms ??= new Set()
				target.initializedAtoms.add(key)
			}
			return value
		}
		case `mutable_atom`: {
			const instance = new state.class()
			target.logger.info(`✨`, state.type, key, `created new instance`, instance)
			const cachedValue = writeToCache(target, state, instance)
			return cachedValue
		}
	}
}

// Overlays see entries added to an ancestor after the transaction began.
// A selector first cached there after a local write missed the original eviction.
function canInheritSelector(target: ChildStore, key: string): boolean {
	let owner = target.parent
	while (isChildStore(owner) && !owner.valueMap.hasOwn(key)) owner = owner.parent
	const roots = owner.selectorAtoms.getRelatedKeys(key)
	if (roots) {
		let layer: Store = target
		while (layer !== owner && isChildStore(layer)) {
			for (const root of roots) {
				if (layer.valueMap.hasOwn(root) || layer.valueMap.deleted.has(root))
					return false
			}
			layer = layer.parent
		}
	}

	// A cached wrapper may contain an ancestor's held object. Rebuild it
	// through this store's toolkit so every path sees the same local object.
	const value: unknown = owner.valueMap.get(key)
	if (value === null || typeof value !== `object` || value instanceof Promise)
		return true
	const pending = getSelectorDependencyKeys(owner, key)
	const visited = new Set<string>()
	while (pending.length) {
		const dependency = pending.pop()!
		if (visited.has(dependency)) continue
		visited.add(dependency)
		const selector =
			owner.readonlySelectors.get(dependency) ??
			owner.writableSelectors.get(dependency)
		if (!selector) continue
		if (
			selector.type === `readonly_held_selector` ||
			selector.type === `writable_held_selector`
		)
			return false
		pending.push(...getSelectorDependencyKeys(owner, dependency))
	}
	return true
}
