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
	join(address: RealtimeResourceAddress): () => void
	dispose(): void
} {
	const routes = new Map<
		string,
		{ address: RealtimeResourceAddress; owners: number }
	>()
	let disposed = false
	const connect = (): void => {
		for (const { address } of routes.values())
			socket.emit(`rt:route:join`, address)
	}
	socket.on(`connect`, connect)
	return {
		join(input) {
			if (disposed || !isRealtimeResourceAddress(input))
				throw new Error(`Invalid resource membership.`)
			const address = { kind: input.kind, key: input.key }
			const key = JSON.stringify([address.kind, address.key])
			const previous = routes.get(key)
			if (previous) previous.owners++
			else {
				routes.set(key, { address, owners: 1 })
				try {
					if (socket.id !== undefined) socket.emit(`rt:route:join`, address)
				} catch (error) {
					routes.delete(key)
					throw error
				}
			}
			let active = true
			return () => {
				const member = routes.get(key)
				if (!active || !member) return
				active = false
				if (--member.owners === 0) {
					routes.delete(key)
					if (socket.id !== undefined) socket.emit(`rt:route:leave`, address)
				}
			}
		},
		dispose() {
			if (disposed) return
			disposed = true
			socket.off(`connect`, connect)
			const members = [...routes.values()]
			routes.clear()
			if (socket.id !== undefined) {
				for (const { address } of members) socket.emit(`rt:route:leave`, address)
			}
		},
	}
}
