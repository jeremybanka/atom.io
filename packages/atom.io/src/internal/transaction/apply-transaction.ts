import { writeToCache } from "../caching.ts"
import { ingestTransactionOutcomeEvent } from "../events/index.ts"
import { newest } from "../lineage.ts"
import { withdraw } from "../store/index.ts"
import { recordTransactionOutcome } from "../store-observation.ts"
import type { Fn } from "../utility-types.ts"
import type { ChildStore } from "./is-root-store.ts"
import { isChildStore, isRootStore } from "./is-root-store.ts"
import { recordTransactionWrites } from "./record-transaction-writes.ts"
import {
	captureTransactionCommitSnapshots,
	createTransactionCommitEvent,
	markTransactionCommitted,
} from "./transaction-commit-status.ts"
import {
	beginTransactionNotificationBatch,
	cancelTransactionNotificationBatch,
	flushTransactionNotificationBatch,
	notifySubjectAndCollectErrors,
	throwCollectedNotificationErrors,
} from "./transaction-notification-batch.ts"

export function applyTransaction<F extends Fn>(
	store: ChildStore,
	output: ReturnType<F>,
): void {
	const child = newest(store)
	const { parent } = child

	child.transactionMeta.phase = `applying`
	child.transactionMeta.update.output = output
	parent.child = null
	parent.on.transactionApplying.next(child.transactionMeta)
	const { subEvents: updates } = child.transactionMeta.update
	store.logger.info(
		`🛄`,
		`transaction`,
		child.transactionMeta.update.token.key,
		`applying ${updates.length} subEvents:`,
		updates,
	)

	const rootCommit = isRootStore(parent)
	const ownsNotificationBatch =
		rootCommit && beginTransactionNotificationBatch(parent)
	const notificationErrors: unknown[] = []
	const publishesCommit =
		rootCommit && parent.on.transactionCommit.subscribers.size > 0
	const commitSnapshots = publishesCommit
		? captureTransactionCommitSnapshots(
				parent,
				child,
				child.transactionMeta.update,
			)
		: []
	try {
		ingestTransactionOutcomeEvent(
			parent,
			child.transactionMeta.update,
			`newValue`,
		)

		// A first lazy read has no write event. Keep the initialized value on
		// commit, without transferring speculative selector caches or writes.
		if (child.initializedAtoms) {
			for (const key of child.initializedAtoms) {
				const atom = parent.atoms.get(key)
				if (
					atom?.type !== `atom` ||
					parent.valueMap.has(key) ||
					!child.valueMap.hasOwn(key)
				)
					continue
				writeToCache(parent, atom, child.valueMap.get(key))
				if (isChildStore(parent)) {
					parent.initializedAtoms ??= new Set()
					parent.initializedAtoms.add(key)
				}
			}
		}

		if (rootCommit) {
			const sequence = markTransactionCommitted(parent)
			recordTransactionWrites(parent, child.transactionMeta.update)
			recordTransactionOutcome(parent, child.transactionMeta.update)
			if (publishesCommit) {
				const commitEvent = createTransactionCommitEvent(
					parent,
					child.transactionMeta.update,
					sequence,
					commitSnapshots,
				)
				notifySubjectAndCollectErrors(
					parent.on.transactionCommit,
					commitEvent,
					notificationErrors,
				)
			}
			if (ownsNotificationBatch) {
				notificationErrors.push(...flushTransactionNotificationBatch(parent))
			}
			const myTransaction = withdraw<Fn>(store, {
				key: child.transactionMeta.update.token.key,
				type: `transaction`,
			})
			if (myTransaction) {
				notifySubjectAndCollectErrors(
					myTransaction.subject,
					child.transactionMeta.update,
					notificationErrors,
				)
			}
			store.logger.info(
				`🛬`,
				`transaction`,
				child.transactionMeta.update.token.key,
				`applied`,
			)
		} else if (isChildStore(parent)) {
			parent.transactionMeta.update.subEvents.push(child.transactionMeta.update)
		}
	} finally {
		if (ownsNotificationBatch) cancelTransactionNotificationBatch(parent)
		parent.on.transactionApplying.next(null)
	}
	throwCollectedNotificationErrors(notificationErrors)
}
