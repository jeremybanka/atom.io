import type { HeldSelector } from "../state-types.ts"
import type { Store } from "../store/index.ts"
import { isChildStore } from "../transaction/is-root-store.ts"

function isolationError(key: string, cause: unknown): TypeError {
	return new TypeError(
		`Cannot isolate held selector "${key}" in a transaction`,
		{ cause },
	)
}

// V8 words fields and methods differently, as does JavaScriptCore, whose
// message for methods has shipped with "accessor" misspelled.
const PRIVATE_ACCESS_ERROR =
	/^(?:Cannot (?:read|write) private member #.+ whose class did not declare it|Receiver must be (?:an instance of )?class |Cannot access invalid private field|Cannot access (?:static )?private method or acc?essor|can't access private field or method: object is not the right class)/u

export function computeHeldValue<T>(
	target: Store,
	selector: HeldSelector<T>,
): T {
	try {
		return selector.getFrom(target)
	} catch (cause) {
		// Engines expose a failed private brand check as an ordinary TypeError.
		// Preserve errors from user code unless this is a known native diagnostic.
		if (
			isChildStore(target) &&
			cause instanceof TypeError &&
			PRIVATE_ACCESS_ERROR.test(cause.message)
		) {
			// Try an isolated instance first, even for a clean transaction. A
			// getter may initialize a lazy default that must stay in this layer.
			const copies = target.heldValues
			if (
				selector.type === `readonly_held_selector` &&
				copies?.has(selector) &&
				!target.valueMap.has(selector.key) &&
				cleanClassRead(target, selector.const)
			) {
				// Only a private brand failure justifies trying the original.
				// Never reuse it for a later evaluation after a write.
				copies.set(selector, selector.const)
				try {
					return selector.getFrom(target)
				} finally {
					copies.delete(selector)
				}
			}
			throw isolationError(selector.key, cause)
		}
		throw cause
	}
}

// Private slots cannot be copied by walking own properties. When no layer has
// speculative state, a readonly class can use the original instance. Its getter
// and any lazy defaults still run on the requesting store.
function cleanClassRead(target: Store, value: unknown): boolean {
	const prototype: object | null = Object.getPrototypeOf(value)
	if (
		prototype === Object.prototype ||
		prototype === null ||
		Object.prototype.toString.call(value) !== `[object Object]`
	)
		return false
	let layer = target
	while (isChildStore(layer)) {
		if (
			layer.operation.open ||
			layer.initializedAtoms ||
			layer.transactionMeta.update.subEvents.length
		)
			return false
		layer = layer.parent
	}
	return true
}

// A held selector keeps its object even when its cache entry is evicted.
// Give each transaction its own permanent object, derived from its parent.
export function heldValue<T>(target: Store, selector: HeldSelector<T>): T {
	if (!isChildStore(target)) return selector.const
	const values = (target.heldValues ??= new Map())
	if (!values.has(selector)) {
		if (
			selector.type === `readonly_held_selector` &&
			target.valueMap.has(selector.key) &&
			cleanClassRead(target, selector.const)
		)
			return target.valueMap.get(selector.key) as T
		const parent = heldValue(target.parent, selector)
		const roots = target.parent.selectorAtoms.getRelatedKeys(selector.key)
		const atomValues = new Set<unknown>()
		if (roots) {
			for (const root of roots) atomValues.add(target.parent.valueMap.get(root))
		}
		try {
			values.set(selector, copyHeldValue(parent, atomValues))
		} catch (cause) {
			throw isolationError(selector.key, cause)
		}
	}
	return values.get(selector) as T
}

// These represent work outside the store, which a rollback cannot undo.
function isExternalWork(value: object): boolean {
	return (
		value instanceof Promise ||
		(typeof AbortController === `function` &&
			(value instanceof AbortController || value instanceof AbortSignal))
	)
}

const INTRINSIC_FUNCTION_KEYS = new Set<PropertyKey>([
	`length`,
	`name`,
	`prototype`,
	`arguments`,
	`caller`,
])

// Classes and plain functions are code, and are recognized by identity. Only a
// function carrying its own properties holds data that needs isolation.
function isSharedFunction(value: object): boolean {
	return (
		/^class\b/u.test(Function.prototype.toString.call(value)) ||
		Reflect.ownKeys(value).every((key) => INTRINSIC_FUNCTION_KEYS.has(key))
	)
}

function copyHeldValue(original: unknown, atomValues: Set<unknown>): unknown {
	const copies = new Map<object, unknown>()
	function copy(value: unknown): unknown {
		if (
			value === null ||
			(typeof value !== `object` && typeof value !== `function`)
		)
			return value
		if (copies.has(value)) return copies.get(value)
		if (isExternalWork(value)) return value
		const tag = Object.prototype.toString.call(value)

		let result: object
		if (typeof value === `function`) {
			if (isSharedFunction(value)) return value
			result = function (this: unknown, ...args: unknown[]) {
				return Reflect.apply(value, this, args)
			}
		} else if (value instanceof Map) {
			const map = new Map()
			copies.set(value, map)
			for (const [key, item] of value) {
				// External keys must remain addressable by get(atom). Keys that
				// belong to the held object follow its other copied references.
				map.set(atomValues.has(key) ? key : copy(key), copy(item))
			}
			result = map
		} else if (value instanceof Set) {
			const set = new Set()
			copies.set(value, set)
			for (const item of value) set.add(atomValues.has(item) ? item : copy(item))
			result = set
		} else if (value instanceof WeakMap) {
			// Weak keys cannot be enumerated. Materialize each entry on first use.
			const source = value
			const deleted = new WeakSet<object>()
			result = new (class extends WeakMap<object, unknown> {
				public override has(key: object): boolean {
					return super.has(key) || (!deleted.has(key) && source.has(key))
				}
				public override get(key: object): unknown {
					if (!super.has(key) && this.has(key))
						super.set(key, copy(source.get(key)))
					return super.get(key)
				}
				public override delete(key: object): boolean {
					const existed = this.has(key)
					deleted.add(key)
					super.delete(key)
					return existed
				}
			})()
			copies.set(value, result)
			return result
		} else if (ArrayBuffer.isView(value)) {
			const View = Object.getPrototypeOf(value).constructor
			const length = `length` in value ? value.length : value.byteLength
			result = new View(copy(value.buffer), value.byteOffset, length)
			copies.set(value, result)
			return result
		} else if (Array.isArray(value)) {
			result = []
		} else if (tag === `[object Object]`) {
			result = Object.create(Object.getPrototypeOf(value))
		} else {
			result = structuredClone(value)
			// Some engines clone an unsupported built-in to an empty object.
			if (Object.prototype.toString.call(result) !== tag)
				throw new TypeError(`${tag} cannot be cloned`)
			if (Object.getPrototypeOf(result) === Object.getPrototypeOf(value)) {
				copies.set(value, result)
				return result
			}
			// A subclass still needs its prototype and own properties, below.
		}

		copies.set(value, result)
		Object.setPrototypeOf(result, Object.getPrototypeOf(value))
		for (const key of Reflect.ownKeys(value)) {
			const descriptor = Object.getOwnPropertyDescriptor(value, key)!
			if (`value` in descriptor) descriptor.value = copy(descriptor.value)
			Object.defineProperty(result, key, descriptor)
		}
		return result
	}
	return copy(original)
}
