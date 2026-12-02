import type { MosaicDomainBatchRejection } from "@atom.io/realtime"

const rejectionCodes = new Set<string>([
	`backpressure`,
	`batch-id-collision`,
	`capacity-exceeded`,
	`gap`,
	`incompatible-version`,
	`invalid-model-operation`,
	`invalid-payload`,
	`missing-dependency`,
	`operation-id-collision`,
	`sequence-retired`,
	`unauthorized`,
])
const recoveryActions = new Set<string>([
	`discard-batch`,
	`resnapshot`,
	`retry`,
	`upgrade`,
])

export function assertBatchRejection(
	value: unknown,
	message: string,
): asserts value is MosaicDomainBatchRejection {
	if (
		typeof value !== `object` ||
		value === null ||
		!(`batchId` in value) ||
		(value.batchId !== null && typeof value.batchId !== `string`) ||
		!(`code` in value) ||
		typeof value.code !== `string` ||
		!rejectionCodes.has(value.code) ||
		!(`reason` in value) ||
		typeof value.reason !== `string` ||
		!(`recovery` in value) ||
		typeof value.recovery !== `string` ||
		!recoveryActions.has(value.recovery)
	) {
		throw new Error(message)
	}
}
