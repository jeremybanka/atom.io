import type { ViewOf } from "atom.io"

import { readFromCache, writeToCache } from "../caching.ts"
import { isFn } from "../is-fn.ts"
import { safeCompute } from "../safe-compute.ts"
import { heldValue } from "../selector/held-value.ts"
import type { ReadableState } from "../state-types.ts"
import type { Store } from "../store/index.ts"
import { isChildStore } from "../transaction/is-root-store.ts"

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
			(state.type === `readonly_held_selector` ||
				state.type === `writable_held_selector`) &&
			isChildStore(target)
		)
			return heldValue(target, state)
		return readFromCache(target, state, mut)
	}
	target.logger.info(`❔`, state.type, state.key, `value not found in cache`)
	const { key } = state
	switch (state.type) {
		case `readonly_held_selector`:
		case `writable_held_selector`:
			target.logger.info(`🧮`, state.type, key, `computing value`)
			return state.getFrom(target)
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
