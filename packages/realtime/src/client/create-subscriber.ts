import type { Clock, Socket } from "@atom.io/realtime"
import { systemClock } from "@atom.io/realtime"
import type { Store } from "atom.io/internal"

type SubData = {
	store: Store | undefined
	clock: Clock
	close: () => void
	coalesceMs: number
	completion: Promise<void> | null
	completionResolve: (() => void) | null
	refcount: number
	sessionId: string | undefined
	stopWatchingForReconnect: () => void
	task: number | null
}

export const SUBSCRIPTION_COALESCE_MS = 50

export type SubscriberOptions = {
	/** Injectable for deterministic coalescing tests. Defaults to wall time. */
	readonly clock?: Clock
	/** Store that receives updates for this socket subscription. */
	readonly store?: Store
	readonly coalesceMs?: number
}

const subscriptions: WeakMap<Socket, Map<string, SubData>> = new WeakMap()

export function getSubMap(socket: Socket): Map<string, SubData> {
	let subMap = subscriptions.get(socket)
	if (subMap === undefined) {
		subMap = new Map()
		subscriptions.set(socket, subMap)
	}
	return subMap
}

export function flushIdleSubscriber(socket: Socket, key: string): void {
	const subMap = getSubMap(socket)
	const sub = subMap.get(key)
	if (sub?.refcount !== 0 || sub.task === null) return
	sub.clock.cancel(sub.task)
	closeSubscriber(subMap, key, sub)
}

function closeSubscriber(
	subMap: Map<string, SubData>,
	key: string,
	sub: SubData,
): void {
	subMap.delete(key)
	sub.stopWatchingForReconnect()
	try {
		sub.close()
	} finally {
		sub.task = null
		sub.completionResolve?.()
		sub.completionResolve = null
	}
}

export function createSubscriber<K extends string>(
	socket: Socket,
	key: K,
	open: (key: K) => () => void,
	options: SubscriberOptions = {},
): () => void {
	const clock = options.clock ?? systemClock
	const coalesceMs = options.coalesceMs ?? SUBSCRIPTION_COALESCE_MS
	const subMap = getSubMap(socket)
	let sub = subMap.get(key)

	if (sub) {
		if (sub.store !== options.store) {
			throw new Error(
				`Subscriber "${key}" on this socket is bound to another store. Use one socket per client store.`,
			)
		}
		if (sub.clock !== clock || sub.coalesceMs !== coalesceMs) {
			throw new Error(
				`Subscriber "${key}" cannot change its clock or coalescing delay while active`,
			)
		}
		if (sub.task !== null) {
			sub.clock.cancel(sub.task)
			sub.task = null
			sub.completionResolve?.()
			sub.completion = null
			sub.completionResolve = null
		}
		sub.refcount++
	} else {
		const deferOpen =
			socket.buffersDisconnectedEmits === false && socket.id === undefined
		const reconnect = () => {
			if (
				!sub ||
				sub.refcount === 0 ||
				socket.id === undefined ||
				sub.sessionId === socket.id
			) {
				return
			}

			const isFirstConnection = sub.sessionId === undefined
			sub.sessionId = socket.id
			if (isFirstConnection && !deferOpen) return

			sub.close()
			sub.close = open(key)
		}
		socket.on(`connect`, reconnect)
		sub = {
			clock,
			store: options.store,
			close: deferOpen ? () => {} : open(key),
			coalesceMs,
			completion: null,
			completionResolve: null,
			refcount: 1,
			sessionId: socket.id,
			stopWatchingForReconnect: () => {
				socket.off(`connect`, reconnect)
			},
			task: null,
		}
		subMap.set(key, sub)
	}
	let released = false
	return () => {
		if (released) return
		released = true
		sub.refcount--

		if (sub.refcount === 0) {
			sub.completion = new Promise<void>((resolve) => {
				sub.completionResolve = resolve
			})
			sub.task = sub.clock.schedule(
				() => {
					closeSubscriber(subMap, key, sub)
				},
				sub.coalesceMs,
				`subscription:${key}`,
			)
		}
	}
}
