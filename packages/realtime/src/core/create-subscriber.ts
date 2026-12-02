import type { Store } from "atom.io/internal"

import { type Clock, systemClock } from "./clock.ts"

export type SubscriptionStatus =
	| `disconnected`
	| `subscribing`
	| `active`
	| `rejected`
	| `released`
export type SubscriptionHandle = (() => void) & {
	readonly status: SubscriptionStatus
	observe(listener: (status: SubscriptionStatus) => void): () => void
}
export type ReportSubscription = (
	status: `subscribing` | `active` | `rejected`,
) => void

type SubscriptionSocket = {
	readonly buffersDisconnectedEmits?: boolean
	readonly id?: string | undefined
	on(event: string, listener: () => void): void
	off(event: string, listener: () => void): void
}
type SubData = {
	status: SubscriptionStatus
	listeners: Set<(status: SubscriptionStatus) => void>
	reconnect: () => void
	store: Store | undefined
	clock: Clock
	close: () => void
	coalesceMs: number
	waitForConnection: boolean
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
	/** Defer the first request for services whose transport does not buffer subscriptions. */
	readonly waitForConnection?: boolean
	/** Per-consumer cleanup after releasing a handle. */
	readonly onRelease?: () => void
}

const subscriptions: WeakMap<
	SubscriptionSocket,
	Map<string, SubData>
> = new WeakMap()

export function getSubMap(socket: SubscriptionSocket): Map<string, SubData> {
	let subMap = subscriptions.get(socket)
	if (subMap === undefined) {
		subMap = new Map()
		subscriptions.set(socket, subMap)
	}
	return subMap
}

export function flushIdleSubscriber(
	socket: SubscriptionSocket,
	key: string,
): void {
	const subMap = getSubMap(socket)
	const sub = subMap.get(key)
	if (sub?.refcount !== 0 || sub.task === null) return
	sub.clock.cancel(sub.task)
	closeSubscriber(subMap, key, sub)
}

function closeSubscriber(
	subMap: Map<string, SubData>,
	key: string,
	entry: SubData,
): void {
	if (subMap.get(key) !== entry) return
	subMap.delete(key)
	entry.stopWatchingForReconnect()
	try {
		entry.close()
	} finally {
		entry.task = null
		entry.completionResolve?.()
		entry.completionResolve = null
	}
}

export function createSubscriber<K extends string>(
	socket: SubscriptionSocket,
	key: K,
	open: (key: K, report: ReportSubscription) => () => void,
	options: SubscriberOptions = {},
): SubscriptionHandle {
	const clock = options.clock ?? systemClock
	const coalesceMs = options.coalesceMs ?? SUBSCRIPTION_COALESCE_MS
	const waitForConnection =
		options.waitForConnection ?? socket.buffersDisconnectedEmits === false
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
		if (sub.waitForConnection !== waitForConnection) {
			throw new Error(
				`Subscriber "${key}" cannot change its connection policy while active`,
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
		sub.reconnect()
	} else {
		let generation = 0
		let openingGeneration: number | undefined
		let disconnected = false
		let reconnectPending = false
		let retry = false
		let statusBeforeDisconnect: SubscriptionStatus = `subscribing`
		const listeners = new Set<(status: SubscriptionStatus) => void>()
		const online = () => socket.id !== undefined || !(`id` in socket)
		const update = (status: SubscriptionStatus) => {
			if (!sub || sub.status === status) return
			sub.status = status
			for (const listener of [...listeners]) {
				if (sub.status !== status) break
				if (!listeners.has(listener)) continue
				try {
					listener(status)
				} catch {
					/* Other observers still receive transitions. */
				}
			}
		}
		const start = (current: number): void => {
			const entry = sub
			if (!entry || generation !== current) return
			const report: ReportSubscription = (status) => {
				if (generation !== current) return
				retry = status === `rejected`
				statusBeforeDisconnect = status
				if (!disconnected && online()) update(status)
			}
			report(`subscribing`)
			if (generation !== current) return
			openingGeneration = current
			try {
				const close = open(key, report)
				if (generation === current) entry.close = close
				else close()
			} finally {
				if (openingGeneration === current) openingGeneration = undefined
			}
		}
		const reconnect = () => {
			if (!sub || sub.refcount === 0 || (!reconnectPending && disconnected))
				return
			if (!online() && !reconnectPending) return
			const first = sub.sessionId === undefined && !disconnected && !retry
			if (
				!disconnected &&
				socket.id === sub.sessionId &&
				!reconnectPending &&
				(!retry || openingGeneration === generation)
			)
				return
			reconnectPending = false
			retry = false
			sub.sessionId = socket.id
			disconnected = false
			if (first && !waitForConnection) {
				update(statusBeforeDisconnect)
				return
			}
			const current = ++generation
			const close = sub.close
			sub.close = () => {}
			try {
				close()
				start(current)
			} catch {
				if (generation === current) {
					retry = true
					update(`rejected`)
				}
			}
		}
		const connect = () => {
			reconnectPending = disconnected || socket.id !== sub?.sessionId
			reconnect()
		}
		const disconnect = () => {
			reconnectPending = false
			disconnected = true
			++generation
			update(`disconnected`)
		}
		sub = {
			clock,
			store: options.store,
			close: () => {},
			coalesceMs,
			waitForConnection,
			completion: null,
			completionResolve: null,
			refcount: 1,
			sessionId: socket.id,
			status: online() ? `subscribing` : `disconnected`,
			listeners,
			reconnect,
			stopWatchingForReconnect: () => {
				++generation
				socket.off(`connect`, connect)
				socket.off(`disconnect`, disconnect)
			},
			task: null,
		}
		subMap.set(key, sub)
		socket.on(`connect`, connect)
		socket.on(`disconnect`, disconnect)
		try {
			if (!waitForConnection || online()) start(++generation)
		} catch (error) {
			sub.stopWatchingForReconnect()
			if (subMap.get(key) === sub) subMap.delete(key)
			throw error
		}
	}
	const entry = sub
	const observers = new Set<(status: SubscriptionStatus) => void>()
	let released = false
	const release = () => {
		if (released) return
		released = true
		for (const observer of observers) entry.listeners.delete(observer)
		observers.clear()
		entry.refcount--
		try {
			if (entry.refcount === 0) {
				entry.completion = new Promise<void>((resolve) => {
					entry.completionResolve = resolve
				})
				const close = (): void => {
					closeSubscriber(subMap, key, entry)
				}
				if (entry.coalesceMs === 0) close()
				else
					entry.task = entry.clock.schedule(
						close,
						entry.coalesceMs,
						`subscription:${key}`,
					)
			}
		} finally {
			options.onRelease?.()
		}
	}
	return Object.defineProperty(
		Object.assign(release, {
			observe(listener: (status: SubscriptionStatus) => void) {
				const observer = (status: SubscriptionStatus) => {
					listener(status)
				}
				if (!released) {
					observers.add(observer)
					entry.listeners.add(observer)
				}
				return () => {
					observers.delete(observer)
					entry.listeners.delete(observer)
				}
			},
		}),
		`status`,
		{ get: () => (released ? `released` : entry.status) },
	) as SubscriptionHandle
}
