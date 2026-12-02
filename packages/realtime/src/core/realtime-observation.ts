export type RealtimeObservation = {
	readonly stage:
		| `queue`
		| `rejection`
		| `receive`
		| `send`
		| `reconnect`
		| `snapshot`
		| `lease`
		| `persist`
		| `converge`
		| `broadcast`
	readonly traceId: string | null
	readonly durationMs: number
	readonly requestId?: string
	readonly reason?: string
}

export type RealtimeObserver = (sample: RealtimeObservation) => void

const identifier = (value: unknown): value is string =>
	typeof value === `string` && value.length > 0 && value.length <= 512

/** Trace identifiers are correlation metadata; samples never include application payloads. */
export function observeRealtime(
	observer: RealtimeObserver | undefined,
	stage: RealtimeObservation[`stage`],
	traceId: unknown,
	durationMs = 0,
	details?: { readonly requestId?: unknown; readonly reason?: string },
): void {
	if (!observer) return
	try {
		const requestId = details?.requestId
		const reason = details?.reason
		const invoke: (sample: RealtimeObservation) => unknown = observer
		const handled = invoke({
			stage,
			traceId: identifier(traceId) ? traceId : null,
			durationMs: Number.isFinite(durationMs) ? Math.max(0, durationMs) : 0,
			...(identifier(requestId) ? { requestId } : {}),
			...(identifier(reason) ? { reason } : {}),
		})
		if (
			handled !== null &&
			(typeof handled === `object` || typeof handled === `function`)
		)
			void Promise.resolve(handled).catch(() => {})
	} catch {
		// Telemetry cannot decide whether an operation commits.
	}
}
