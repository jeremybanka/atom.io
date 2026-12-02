import { type Clock, systemClock } from "./clock.ts"
import {
	observeRealtime,
	type RealtimeObserver,
} from "./realtime-observation.ts"

export type RealtimeConnectionIdentity = {
	readonly actor: string
	readonly session: string
	readonly connection: string
}

export type RealtimeSessionEvent = RealtimeConnectionIdentity & {
	readonly kind:
		| `created`
		| `reconnected`
		| `replaced`
		| `disconnected`
		| `expired`
		| `retired`
}

export type RealtimeSessionHandle = RealtimeConnectionIdentity & {
	/** Aborts synchronously when this connection loses ownership. */
	readonly signal: AbortSignal
	disconnect(reason?: string): void
}

export type RealtimeSessionRegistry = {
	open(
		identity: RealtimeConnectionIdentity,
		options?: { readonly retainOnDisconnect?: boolean },
	): RealtimeSessionHandle
	retire(actor: string, session: string): boolean
	online(actor: string): boolean
	dispose(): void
}

/** Share one registry across authenticated connections served by the same authority. */
export function createRealtimeSessionRegistry(
	options: {
		readonly clock?: Clock
		readonly reconnectMs?: number
		readonly maxSessions?: number
		readonly maxSessionsPerActor?: number
		readonly observe?: RealtimeObserver
		readonly onChange?: (event: RealtimeSessionEvent) => void
	} = {},
): RealtimeSessionRegistry {
	const clock = options.clock ?? systemClock
	const reconnectMs = options.reconnectMs ?? 0
	const maxSessions = options.maxSessions ?? 10_000
	const maxSessionsPerActor = options.maxSessionsPerActor ?? 256
	if (
		!Number.isSafeInteger(reconnectMs) ||
		reconnectMs < 0 ||
		!Number.isSafeInteger(maxSessions) ||
		maxSessions < 1 ||
		!Number.isSafeInteger(maxSessionsPerActor) ||
		maxSessionsPerActor < 1
	)
		throw new Error(`Invalid session registry limits.`)

	type Entry = {
		identity: RealtimeConnectionIdentity
		controller: AbortController
		expiry?: number
	}
	const entries = new Map<string, Entry>()
	const actorCounts = new Map<string, number>()
	const events: RealtimeSessionEvent[] = []
	let disposed = false
	let publishing = false
	const publish = (
		entry: Entry,
		kind: RealtimeSessionEvent[`kind`],
		abort: () => void,
	): void => {
		events.push({ ...entry.identity, kind })
		if (publishing) {
			abort()
			return
		}
		publishing = true
		try {
			abort()
			for (const event of events) {
				if (event.kind === `reconnected` || event.kind === `replaced`)
					observeRealtime(options.observe, `reconnect`, event.session)
				try {
					options.onChange?.(event)
				} catch {
					// Observers do not own session cleanup.
				}
			}
		} finally {
			publishing = false
			events.length = 0
		}
	}
	const remove = (
		key: string,
		entry: Entry,
		kind: `expired` | `retired`,
	): void => {
		if (entries.get(key) !== entry) return
		entries.delete(key)
		const { actor } = entry.identity
		const remaining = (actorCounts.get(actor) ?? 1) - 1
		if (remaining === 0) actorCounts.delete(actor)
		else actorCounts.set(actor, remaining)
		if (entry.expiry !== undefined) clock.cancel(entry.expiry)
		publish(entry, kind, () => {
			entry.controller.abort(kind)
		})
	}
	return {
		open({ actor, session, connection }, openOptions) {
			if (disposed) throw new Error(`Session registry is disposed.`)
			if (
				![actor, session, connection].every(
					(id) => typeof id === `string` && id.length > 0 && id.length <= 512,
				)
			)
				throw new Error(`Invalid session identity.`)
			const key = JSON.stringify([actor, session])
			const previous = entries.get(key)
			if (!previous) {
				const actorCount = actorCounts.get(actor) ?? 0
				if (entries.size >= maxSessions || actorCount >= maxSessionsPerActor)
					throw new Error(`Session capacity reached.`)
				actorCounts.set(actor, actorCount + 1)
			}
			const identity = Object.freeze({ actor, session, connection })
			const controller = new AbortController()
			const entry: Entry = { identity, controller }
			const kind = !previous
				? `created`
				: previous.controller.signal.aborted
					? `reconnected`
					: `replaced`
			entries.set(key, entry)
			if (previous?.expiry !== undefined) clock.cancel(previous.expiry)
			publish(entry, kind, () => {
				previous?.controller.abort(`replaced`)
			})
			return Object.freeze({
				...identity,
				signal: controller.signal,
				disconnect(reason) {
					if (entries.get(key) !== entry || controller.signal.aborted) return
					publish(entry, `disconnected`, () => {
						controller.abort(reason ?? `disconnected`)
					})
					if (entries.get(key) !== entry) return
					if (reconnectMs === 0 || openOptions?.retainOnDisconnect === false)
						remove(key, entry, `expired`)
					else
						entry.expiry = clock.schedule(
							() => {
								remove(key, entry, `expired`)
							},
							reconnectMs,
							`realtime-session-expiry`,
						)
				},
			})
		},
		retire(actor, session) {
			const key = JSON.stringify([actor, session])
			const entry = entries.get(key)
			if (!entry) return false
			remove(key, entry, `retired`)
			return true
		},
		online(actor) {
			for (const entry of entries.values())
				if (entry.identity.actor === actor && !entry.controller.signal.aborted)
					return true
			return false
		},
		dispose() {
			disposed = true
			for (const [key, entry] of entries) remove(key, entry, `retired`)
		},
	}
}
