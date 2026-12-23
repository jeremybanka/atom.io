import { Future } from "atom.io/foundations/future"

import { Tracker, type Transceiver } from "./mutable/index.ts"
import { closeOperation, openOperation } from "./operation.ts"
import { safeCompute } from "./safe-compute.ts"
import {
	evictDownstreamFromAtom,
	evictDownstreamFromSelector,
} from "./set-state/evict-downstream.ts"
import type { PureSelector, ReadableState } from "./state-types.ts"
import type { Store } from "./store/index.ts"
import { recordFutureActivity, recordStoreChange } from "./store-observation.ts"
import { isChildStore } from "./transaction/index.ts"
import {
	deferTransactionFutureRecomputation,
	notifyResolvedFuture,
	retainTransactionPreviousValue,
} from "./transaction/transaction-notification-batch.ts"

export function setCachedValue(
	target: Store,
	key: string,
	value: unknown,
): void {
	target.valueMap.set(key, value)
	recordStoreChange(target, `values`, key)
}

export function deleteCachedValue(target: Store, key: string): void {
	if (target.valueMap.delete(key)) recordStoreChange(target, `values`, key)
}

export function writeToCache<T, E>(
	target: Store,
	state: ReadableState<T, E>,
	value: E | T,
): E | T
export function writeToCache<T extends Promise<any>, E>(
	target: Store,
	state: ReadableState<T, E>,
	value: T,
): Future<Awaited<E | T>>
export function writeToCache<T, E>(
	target: Store,
	state: ReadableState<T, E>,
	value: E | T,
): E | Future<E | T> | T {
	const { key, type } = state
	const currentValue = target.valueMap.get(key)
	if (currentValue instanceof Future && !currentValue.done) {
		const future = currentValue
		if (value instanceof Promise) {
			future.use(value)
			return future
		}
		setCachedValue(target, key, value)
		return value
	}
	if (value instanceof Promise) {
		const future = new Future<T>(value, () => {
			if (target.valueMap.get(key) === future)
				recordFutureActivity(target, key, `replaced`)
		})
		setCachedValue(target, key, future)
		recordFutureActivity(target, key, `started`)
		future
			.then(function handleResolvedFuture(resolved) {
				if (target.valueMap.get(key) !== future) return
				const opened = openOperation(target, state)
				if (typeof opened === `number`) {
					const unsubscribe = target.on.operationClose.subscribe(
						`resolve:${key}`,
						() => {
							unsubscribe()
							handleResolvedFuture(resolved)
						},
					)
					return
				}
				const operation = opened.operation
				try {
					recordFutureActivity(target, key, `resolved`)
					writeToCache(target, state, resolved)
					// oxlint-disable-next-line typescript/switch-exhaustiveness-check
					switch (type) {
						case `atom`:
							evictDownstreamFromAtom(target, state)
							break
						case `readonly_pure_selector`:
						case `writable_pure_selector`:
							evictDownstreamFromSelector(target, key)
							break
						// held selectors, by definition, don't become promises
					}
				} finally {
					closeOperation(opened)
				}
				// Effects must be able to write synchronously during settlement.
				if (Object.is(target.valueMap.get(key), resolved)) {
					notifyResolvedFuture(
						target,
						state,
						{ newValue: resolved, oldValue: future },
						operation,
					)
				}
			})
			.catch((thrown) => {
				if (target.valueMap.get(key) === future)
					recordFutureActivity(target, key, `rejected`)
				target.logger.error(`💥`, state.type, key, `rejected:`, thrown)
			})
		return future
	}
	target.logger.info(`📝`, state.type, state.key, `writing to cache`, value)
	if (
		!Object.is(currentValue, value) ||
		!target.valueMap.has(key) ||
		type === `mutable_atom` ||
		type === `readonly_held_selector` ||
		type === `writable_held_selector`
	)
		setCachedValue(target, key, value)
	else target.valueMap.set(key, value)
	return value
}

/**
 * @param target - the newest layer of the store
 * @param state - the state to read from cache
 * @param mut - whether the value is intended to be mutable
 * @returns the state's current value
 */
export function readFromCache<T, E>(
	target: Store,
	state: ReadableState<T, E>,
	mut: `mut` | undefined,
): E | T {
	target.logger.info(`📖`, state.type, state.key, `reading cached value`)
	let value = target.valueMap.get(state.key) as E | T

	const mayNeedToBeCopied =
		mut === `mut` && state.type === `mutable_atom` && isChildStore(target)
	if (mayNeedToBeCopied) {
		const mutableAtom = state
		const { parent } = target

		if (target.valueMap.hasOwn(mutableAtom.key)) {
			return value
		}

		const parentValue = parent.valueMap.get(mutableAtom.key) as T &
			Transceiver<any, any, any>

		target.logger.info(`📃`, `atom`, mutableAtom.key, `copying`)
		const jsonValue = parentValue.toJSON()
		const copiedValue = mutableAtom.class.fromJSON(jsonValue)
		target.valueMap.set(mutableAtom.key, copiedValue)
		new Tracker(mutableAtom, parent)
		value = copiedValue
	}
	return value
}

export function evictCachedValue(target: Store, key: string): void {
	const currentValue = target.valueMap.get(key)
	if (currentValue instanceof Future) {
		if (isChildStore(target) && !target.valueMap.hasOwn(key)) {
			if (target.operation.open) {
				target.operation.prev.set(key, currentValue)
			}
			target.valueMap.delete(key)
			target.logger.info(`🗑`, `state`, key, `evicted from child store`)
			return
		}
		const readonly = target.readonlySelectors.get(key)
		const writable = target.writableSelectors.get(key)
		const selector = readonly ?? writable
		const recompute = () => {
			const recomputed = safeCompute(target, selector as PureSelector<any, any>)
			// This is needed for certain edge cases where a loadable selector is downstream of another loadable selector
			currentValue.use(recomputed)
		}
		if (deferTransactionFutureRecomputation(target, key, recompute)) return
		recompute()
		return
	}
	if (currentValue !== undefined || target.valueMap.has(key)) {
		if (target.operation.open && !target.operation.prev.has(key)) {
			target.operation.prev.set(key, currentValue)
		}
		retainTransactionPreviousValue(target, key, currentValue)
	}
	deleteCachedValue(target, key)
	target.logger.info(`🗑`, `state`, key, `evicted`)
}
