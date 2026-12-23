import { writeToCache } from "../caching.ts"
import { readOrComputeValue } from "../get-state/index.ts"
import { markDone, type OpenOperation } from "../operation.ts"
import type { WritableSelector } from "../state-types.ts"
import type { Store } from "../store/index.ts"
import { isChildStore } from "../transaction/is-root-store.ts"
import { become } from "./become.ts"
import type { ProtoUpdate } from "./operate-on-store.ts"

export function setSelector<T>(
	target: Store & { operation: OpenOperation<any> },
	selector: WritableSelector<T, any>,
	next: NoInfer<T> | ((oldValue: T) => NoInfer<T>),
): ProtoUpdate<T> {
	const { type, key } = selector
	if (selector.type === `writable_pure_selector`) {
		const oldValue: T = readOrComputeValue(target, selector, `mut`)
		const proposal = become<T>(next, oldValue)
		let owner: Store = target
		while (
			selector.asyncStores &&
			isChildStore(owner) &&
			!owner.valueMap.hasOwn(key)
		) {
			owner = owner.parent
		}
		// Keep selector observers on the pre-write value until the setter's
		// writes settle. This includes writes made before a thrown error.
		target.operation.pendingSelectorNotifications ??= new Map()
		selector.setSelf(proposal)
		// An async getter would put a completed write back into a loading state.
		// Synchronous selectors derive their result lazily from the final roots.
		let newValue = proposal
		// Only replace an async result if a root write invalidated it.
		if (
			(selector.asyncStores?.has(owner) || proposal instanceof Promise) &&
			target.operation.done.has(key)
		) {
			newValue = writeToCache(target, selector, proposal)
		} else if (target.valueMap.has(key)) {
			newValue = readOrComputeValue(target, selector, `mut`)
		}
		return { oldValue, newValue }
	}

	const constant = selector.const
	become(next, constant)
	target.logger.info(`⭐`, type, key, `setting to`, constant)
	markDone(target, key)
	selector.setSelf(constant)
	return { oldValue: constant, newValue: constant }
}
