import type {
	RealtimeProtocolOffer,
	RealtimeProtocolResult,
	RealtimeProtocolSelection,
} from "@atom.io/realtime"
import {
	isRealtimeProtocolOffer,
	negotiateRealtimeProtocol,
} from "@atom.io/realtime"

export type RealtimeProtocolSession = {
	negotiate(remote: unknown): Promise<RealtimeProtocolResult>
	dispose(): Promise<void>
}

type Cleanup = () => void | Promise<void>

/** Authenticate first, then create a session per connection. Install all resource services in start. */
export function createRealtimeProtocolSession(
	offer: RealtimeProtocolOffer,
	start: (
		selection: RealtimeProtocolSelection,
		onCleanup: (cleanup: Cleanup) => void,
	) => Cleanup | Promise<Cleanup>,
	onError?: (error: unknown) => void,
): RealtimeProtocolSession {
	if (!isRealtimeProtocolOffer(offer))
		throw new Error(`Invalid local protocol offer.`)
	const configuration = structuredClone(offer)
	const installed = new Set<Cleanup>()
	let disposed = false
	let started: Promise<RealtimeProtocolResult> | undefined
	let disposing: Promise<void> | undefined
	const report = (error: unknown): void => {
		try {
			onError?.(error)
		} catch {
			/* Diagnostics must not affect admission or release. */
		}
	}
	const cleanup = async (): Promise<void> => {
		for (const release of installed) {
			installed.delete(release)
			try {
				await release()
			} catch (error) {
				report(error)
			}
		}
	}
	return {
		negotiate(remote) {
			if (disposed)
				return Promise.resolve({
					status: `rejected`,
					code: `disposed`,
					reason: `Protocol session is disposed.`,
					retryable: false,
				})
			if (started) return started
			const { promise, resolve } =
				Promise.withResolvers<RealtimeProtocolResult>()
			started = promise
			void (async () => {
				try {
					const result = negotiateRealtimeProtocol(configuration, remote)
					if (result.status === `accepted`)
						installed.add(
							await start(result, (release) => {
								installed.add(release)
							}),
						)
					resolve(result)
				} catch (error) {
					report(error)
					await cleanup()
					resolve({
						status: `rejected`,
						code: `setup-failed`,
						reason: `Realtime services could not be installed.`,
						retryable: false,
					})
				}
			})()
			return started
		},
		dispose() {
			disposed = true
			disposing ??= (async () => {
				await started
				await cleanup()
			})()
			return disposing
		},
	}
}
