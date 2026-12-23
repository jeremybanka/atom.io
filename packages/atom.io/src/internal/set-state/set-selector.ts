import { deleteCachedValue, writeToCache } from "../caching.ts"
import { readOrComputeValue } from "../get-state/index.ts"
import { markDone, type OpenOperation } from "../operation.ts"
import { heldValue } from "../selector/held-value.ts"
import type { WritableSelector } from "../state-types.ts"
import type { Store } from "../store/index.ts"
import { become } from "./become.ts"
import type { ProtoUpdate } from "./operate-on-store.ts"

export function setSelector<T>(
	target: Store & { operation: OpenOperation<any> },
	selector: WritableSelector<T, any>,
	next: NoInfer<T> | ((oldValue: T) => NoInfer<T>),
): ProtoUpdate<T> {
	let oldValue: T
	let newValue: T
	let constant: T

	const { type, key } = selector

	switch (selector.type) {
		case `writable_pure_selector`:
			oldValue = readOrComputeValue(target, selector, `mut`)
			newValue = become(next, oldValue)
			// Root updates during a setter must not publish the proposed value
			// before we know which writes succeeded.
			target.operation.pendingSelectorNotifications ??= new Map()
			break
		case `writable_held_selector`:
			constant = heldValue(target, selector)
			become(next, constant)
			oldValue = constant
			newValue = constant
	}

	target.logger.info(`⭐`, type, key, `setting to`, newValue)
	if (type === `writable_held_selector`) markDone(target, key)
	try {
		selector.setSelf(newValue, target)
		target.operation.pendingSelectorNotifications?.delete(key)
	} catch (error) {
		// A setter may have committed some of its writes. Read the actual
		// dependencies next time instead of keeping the proposed value.
		target.operation.done.delete(key)
		if (!target.operation.prev.has(key)) target.operation.prev.set(key, oldValue)
		deleteCachedValue(target, key)
		throw error
	}
	if (type === `writable_pure_selector`) {
		newValue = writeToCache(target, selector, newValue)
		markDone(target, key)
	}
	return { oldValue, newValue }
}
