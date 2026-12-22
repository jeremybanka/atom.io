import { arbitrary } from "../arbitrary.ts"
import { readOrComputeValue } from "../get-state/read-or-compute-value.ts"
import {
	ROOTS_CHANGED,
	updateRootSubscriptions,
} from "../selector/update-root-subscriptions.ts"
import type { Atom, Selector } from "../state-types.ts"
import type { Store } from "../store/index.ts"
import {
	deferTransactionSelectorNotification,
	notifyStateUpdate,
	recallTransactionPreviousValue,
} from "../transaction/transaction-notification-batch.ts"
import { recallState } from "./recall-state.ts"

export function subscribeToRootDependency(
	target: Store,
	selector: Selector<any, any>,
	atom: Atom<any, any>,
): () => void {
	return atom.subject.subscribe(
		`${selector.type}:${selector.key}:${arbitrary()}`,
		(atomChange) => {
			if (
				deferTransactionSelectorNotification(target, selector.key, () => {
					notifySelectorUpdate(target, selector, atom, atomChange)
				})
			) {
				return
			}
			notifySelectorUpdate(target, selector, atom, atomChange)
		},
	)
}

function notifySelectorUpdate(
	target: Store,
	selector: Selector<any, any>,
	atom: Atom<any, any>,
	atomChange: { oldValue?: any; newValue: any },
): void {
	target.logger.info(
		`📢`,
		selector.type,
		selector.key,
		`root`,
		atom.key,
		`went`,
		atomChange.oldValue,
		`->`,
		atomChange.newValue,
	)
	const oldValue = recallState(target, selector)
	const newValue = readOrComputeValue(target, selector)
	target.logger.info(
		`✨`,
		selector.type,
		selector.key,
		`went`,
		oldValue,
		`->`,
		newValue,
	)
	if (
		(selector.type === `readonly_pure_selector` ||
			selector.type === `writable_pure_selector`) &&
		Object.is(oldValue, newValue) &&
		(newValue === null ||
			(typeof newValue !== `object` && typeof newValue !== `function`)) &&
		(target.operation.open
			? oldValue !== undefined || target.operation.prev.has(selector.key)
			: recallTransactionPreviousValue(target, selector.key).found)
	) {
		// The result can stay the same while its dependencies change.
		if (updateRootSubscriptions(target, selector)) {
			const update = { newValue, oldValue, [ROOTS_CHANGED]: true }
			notifyStateUpdate(target, selector, update)
		}
		return
	}
	notifyStateUpdate(target, selector, { newValue, oldValue })
}
