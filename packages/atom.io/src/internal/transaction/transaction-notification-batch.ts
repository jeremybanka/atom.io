import type { StateUpdate } from "atom.io"
import type { Subject } from "atom.io/foundations/subject"

import { isPrimitive } from "../is-primitive.ts"
import type { OpenOperation, SelectorFailure } from "../operation.ts"
import { getSelectorDependencyKeys } from "../selector/get-selector-dependency-keys.ts"
import {
	ROOTS_CHANGED,
	updateRootSubscriptions,
} from "../selector/update-root-subscriptions.ts"
import type { ReadableState } from "../state-types.ts"
import type { Store } from "../store/index.ts"

type DeferredStateNotification = {
	readonly state: ReadableState<any, any>
	update: StateUpdate<any>
}

type TransactionNotificationBatch = {
	phase: `collecting` | `state` | `selector`
	failedRecomputations?: Map<string, SelectorFailure>
	readonly previousValues: Map<string, unknown>
	readonly selectorNotifications: Map<string, () => void>
	readonly stateNotifications: Map<string, DeferredStateNotification>
}

const transactionNotificationBatches = new WeakMap<
	Store,
	TransactionNotificationBatch
>()
const transactionNotificationErrors = new WeakMap<Store, unknown[]>()
const transactionFutureRecomputations = new WeakMap<
	Store,
	Map<string, () => void>
>()
const mutableSnapshotApplications = new WeakMap<Store, number>()
const resolvedFutureNotifications = new WeakMap<Store, OpenOperation>()

export function applyMutableSnapshot<Value>(
	store: Store,
	apply: () => Value,
): Value {
	mutableSnapshotApplications.set(
		store,
		(mutableSnapshotApplications.get(store) ?? 0) + 1,
	)
	try {
		return apply()
	} finally {
		const remaining = (mutableSnapshotApplications.get(store) ?? 1) - 1
		if (remaining === 0) mutableSnapshotApplications.delete(store)
		else mutableSnapshotApplications.set(store, remaining)
	}
}

export function isApplyingMutableSnapshot(store: Store): boolean {
	return mutableSnapshotApplications.has(store)
}

export function beginTransactionNotificationBatch(store: Store): boolean {
	if (transactionNotificationBatches.has(store)) return false
	transactionNotificationBatches.set(store, {
		phase: `collecting`,
		previousValues: new Map(),
		selectorNotifications: new Map(),
		stateNotifications: new Map(),
	})
	transactionNotificationErrors.set(store, [])
	transactionFutureRecomputations.set(store, new Map())
	return true
}

export function deferTransactionStateNotification(
	store: Store,
	state: ReadableState<any, any>,
	update: StateUpdate<any>,
): boolean {
	const batch = transactionNotificationBatches.get(store)
	if (batch?.phase !== `collecting`) return false

	const previous = batch.stateNotifications.get(state.key)
	if (previous && `oldValue` in previous.update) {
		previous.update = {
			oldValue: previous.update.oldValue,
			newValue: update.newValue,
		}
	} else if (previous) {
		previous.update = { newValue: update.newValue }
	} else {
		batch.stateNotifications.set(state.key, { state, update })
	}
	return true
}

export function deferTransactionSelectorNotification(
	store: Store,
	selectorKey: string,
	notify: () => void,
): boolean {
	if (store.operation.open && store.operation.pendingSelectorNotifications) {
		store.operation.pendingSelectorNotifications.set(selectorKey, notify)
		return true
	}
	const batch = transactionNotificationBatches.get(store)
	if (batch?.phase !== `state`) return false
	batch.selectorNotifications.set(selectorKey, notify)
	return true
}

export function flushSelectorNotifications(
	store: Store,
	errors: unknown[],
): void {
	if (!store.operation.open) return
	const pending = store.operation.pendingSelectorNotifications
	if (!pending) return
	delete store.operation.pendingSelectorNotifications
	for (const notify of pending.values()) {
		try {
			notify()
		} catch (error) {
			errors.push(error)
		}
	}
}

function currentOperation(store: Store): OpenOperation | undefined {
	return store.operation.open
		? store.operation
		: resolvedFutureNotifications.get(store)
}

export function failedRecomputations(
	store: Store,
): Map<string, SelectorFailure> | undefined {
	const context =
		transactionNotificationBatches.get(store) ?? currentOperation(store)
	return context?.failedRecomputations
}

// Keep each failed evaluation until its next invalidation. Nested readers can
// encounter a dependency first, before its own subscription runs.
export function rememberSelectorFailure(
	store: Store,
	key: string,
	error: unknown,
): SelectorFailure | undefined {
	const context =
		transactionNotificationBatches.get(store) ?? currentOperation(store)
	if (!context) return undefined
	const failures = (context.failedRecomputations ??= new Map())
	const previous = failures.get(key)
	if (previous) return previous
	if (failures.size > 0) {
		for (const dependency of getSelectorDependencyKeys(store, key)) {
			const failure = failures.get(dependency)
			if (failure && Object.is(failure.error, error)) {
				failures.set(key, failure)
				return failure
			}
		}
	}
	const failure = { error, reported: false }
	failures.set(key, failure)
	return failure
}

export function recordSelectorFailure(
	store: Store,
	key: string,
	error: unknown,
): boolean {
	const failure = rememberSelectorFailure(store, key, error)
	if (!failure) return true
	if (failure.reported) return false
	failure.reported = true
	return true
}

export function deferTransactionFutureRecomputation(
	store: Store,
	selectorKey: string,
	recompute: () => void,
): boolean {
	const batch = transactionNotificationBatches.get(store)
	if (batch?.phase !== `collecting`) return false
	transactionFutureRecomputations.get(store)?.set(selectorKey, recompute)
	return true
}

export function retainTransactionPreviousValue(
	store: Store,
	stateKey: string,
	value: unknown,
): void {
	const batch = transactionNotificationBatches.get(store)
	if (batch?.phase !== `collecting` || batch.previousValues.has(stateKey)) {
		return
	}
	batch.previousValues.set(stateKey, value)
}

export function recallTransactionPreviousValue(
	store: Store,
	stateKey: string,
): { found: boolean; value: unknown } {
	const previousValues =
		transactionNotificationBatches.get(store)?.previousValues ??
		resolvedFutureNotifications.get(store)?.prev
	return previousValues?.has(stateKey)
		? { found: true, value: previousValues.get(stateKey) }
		: { found: false, value: undefined }
}

export function notifyResolvedFuture(
	store: Store,
	state: ReadableState<any, any>,
	value: StateUpdate<any>,
	operation: OpenOperation,
): void {
	resolvedFutureNotifications.set(store, operation)
	try {
		notifyStateUpdate(store, state, value)
	} finally {
		resolvedFutureNotifications.delete(store)
	}
}

export function notifyStateUpdate(
	store: Store,
	state: ReadableState<any, any>,
	value: StateUpdate<any>,
	hasPrevious: boolean = `oldValue` in value,
): void {
	const { oldValue, newValue } = value
	if (
		(state.type === `readonly_pure_selector` ||
			state.type === `writable_pure_selector`) &&
		hasPrevious &&
		Object.is(oldValue, newValue) &&
		isPrimitive(newValue)
	) {
		if (!updateRootSubscriptions(store, state)) return
		const rootsChanged = { ...value, [ROOTS_CHANGED]: true }
		value = rootsChanged
	}
	const updateRoots =
		state.type !== `atom` &&
		state.type !== `mutable_atom` &&
		!(ROOTS_CHANGED in value)
	const errors =
		transactionNotificationErrors.get(store) ??
		currentOperation(store)?.notificationErrors
	if (!errors) {
		if (updateRoots) updateRootSubscriptions(store, state)
		state.subject.next(value)
		return
	}
	try {
		if (updateRoots) updateRootSubscriptions(store, state)
	} catch (error) {
		errors.push(error)
	}
	notifySubjectAndCollectErrors(state.subject, value, errors)
}

export function notifySubjectAndCollectErrors<T>(
	subject: Subject<T>,
	value: T,
	errors: unknown[],
): void {
	for (const subscriber of subject.subscribers.values()) {
		try {
			subscriber(value)
		} catch (error) {
			errors.push(error)
		}
	}
}

export function throwCollectedNotificationErrors(
	errors: unknown[],
	message = `Transaction committed, but multiple observers threw.`,
): void {
	if (errors.length === 1) throw errors[0]
	if (errors.length > 1) {
		throw new AggregateError(errors, message)
	}
}

export function flushTransactionNotificationBatch(store: Store): unknown[] {
	const batch = transactionNotificationBatches.get(store)
	const errors = transactionNotificationErrors.get(store) ?? []
	if (!batch) return errors

	try {
		const recomputations = transactionFutureRecomputations.get(store)
		for (const [key, recompute] of recomputations ?? []) {
			try {
				recompute()
			} catch (error) {
				if (recordSelectorFailure(store, key, error)) errors.push(error)
			}
		}
		batch.phase = `state`
		for (const { state, update } of batch.stateNotifications.values()) {
			notifyStateUpdate(store, state, update)
		}

		batch.phase = `selector`
		for (const notify of batch.selectorNotifications.values()) {
			try {
				notify()
			} catch (error) {
				errors.push(error)
			}
		}
	} finally {
		transactionNotificationBatches.delete(store)
		transactionNotificationErrors.delete(store)
		transactionFutureRecomputations.delete(store)
	}
	return errors
}

export function cancelTransactionNotificationBatch(store: Store): void {
	transactionNotificationBatches.delete(store)
	transactionNotificationErrors.delete(store)
	transactionFutureRecomputations.delete(store)
}
