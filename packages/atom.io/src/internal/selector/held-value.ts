import type { HeldSelector } from "../state-types.ts"
import type { Store } from "../store/index.ts"
import { isChildStore } from "../transaction/is-root-store.ts"

// A held selector keeps its object even when its cache entry is evicted.
// Give each transaction its own permanent object, derived from its parent.
export function heldValue<T>(target: Store, selector: HeldSelector<T>): T {
	if (!isChildStore(target)) return selector.const
	const values = (target.heldValues ??= new Map())
	if (!values.has(selector)) {
		const parent = heldValue(target.parent, selector)
		values.set(selector, copyHeldValue(parent, new Map()))
	}
	return values.get(selector) as T
}

// structuredClone strips user-defined prototypes. Preserve methods and
// property descriptors on held objects, including cycles and shared children.
function copyHeldValue(value: unknown, copies: Map<object, unknown>): unknown {
	if (value === null || typeof value !== `object`) return value
	if (copies.has(value)) return copies.get(value)
	if (value instanceof Map) {
		const copy = new Map()
		copies.set(value, copy)
		for (const [key, item] of value)
			copy.set(copyHeldValue(key, copies), copyHeldValue(item, copies))
		return copy
	}
	if (value instanceof Set) {
		const copy = new Set()
		copies.set(value, copy)
		for (const item of value) copy.add(copyHeldValue(item, copies))
		return copy
	}
	if (
		Array.isArray(value) ||
		Object.prototype.toString.call(value) === `[object Object]`
	) {
		const copy = Array.isArray(value)
			? []
			: Object.create(Object.getPrototypeOf(value))
		copies.set(value, copy)
		for (const key of Reflect.ownKeys(value)) {
			const descriptor = Object.getOwnPropertyDescriptor(value, key)!
			if (`value` in descriptor)
				descriptor.value = copyHeldValue(descriptor.value, copies)
			Object.defineProperty(copy, key, descriptor)
		}
		return copy
	}
	const copy = structuredClone(value)
	copies.set(value, copy)
	return copy
}
