import {
	createSubscriber,
	type SubscriptionHandle,
} from "./create-subscriber.ts"
import { createRealtimeNonce } from "./realtime-nonce.ts"
import type { Socket } from "./socket-interface.ts"

/** Logical placement survives a change of socket, process, or Durable Object. */
export type RealtimeResourceAddress = {
	readonly kind: string
	readonly key: string
}

export function isRealtimeResourceAddress(
	value: unknown,
): value is RealtimeResourceAddress {
	if (!value || typeof value !== `object`) return false
	const { kind, key } = value as Partial<RealtimeResourceAddress>
	return (
		typeof kind === `string` &&
		kind.length > 0 &&
		kind.length <= 128 &&
		typeof key === `string` &&
		key.length > 0 &&
		key.length <= 512
	)
}

/** Keep the desired memberships for one client and replay them after reconnect. */
export function createRealtimeRouteClient(socket: Socket): {
	join(address: RealtimeResourceAddress): SubscriptionHandle
	dispose(): void
} {
	const memberships = new Set<SubscriptionHandle>()
	let disposed = false
	return {
		join(input) {
			if (disposed || !isRealtimeResourceAddress(input))
				throw new Error(`Invalid resource membership.`)
			const address = { kind: input.kind, key: input.key }
			const key = JSON.stringify([address.kind, address.key])
			const statusEvent = `rt:route:status`
			const release = createSubscriber(
				socket,
				`rt:route:${key}`,
				(_key, report) => {
					const session = socket.id
					const requestId = createRealtimeNonce()
					const request = { ...address, requestId }
					const status = (value: unknown) => {
						if (
							!value ||
							typeof value !== `object` ||
							!(`address` in value) ||
							!(`status` in value) ||
							!(`requestId` in value) ||
							value.requestId !== requestId
						)
							return
						const reply = value.address
						if (
							isRealtimeResourceAddress(reply) &&
							address.kind === reply.kind &&
							address.key === reply.key &&
							(value.status === `active` || value.status === `rejected`)
						)
							report(value.status)
					}
					socket.on(statusEvent, status)
					try {
						socket.emit(`rt:route:join`, request)
					} catch (error) {
						socket.off(statusEvent, status)
						throw error
					}
					return () => {
						socket.off(statusEvent, status)
						if (socket.id !== undefined && session === socket.id)
							socket.emit(`rt:route:leave`, request)
					}
				},
				{
					coalesceMs: 0,
					waitForConnection: true,
					onRelease: () => {
						memberships.delete(release)
					},
				},
			)
			if (disposed) release()
			else memberships.add(release)
			return release
		},
		dispose() {
			if (disposed) return
			disposed = true
			const errors: unknown[] = []
			for (const release of memberships) {
				try {
					release()
				} catch (error) {
					errors.push(error)
				}
			}
			if (errors.length)
				throw new AggregateError(errors, `Room membership cleanup failed.`)
		},
	}
}
