import type { Json } from "atom.io/foundations/json"

import { type Clock, systemClock } from "./clock.ts"
import { encodeRealtimePayload } from "./realtime-command.ts"
import type { RealtimeSessionHandle } from "./realtime-sessions.ts"
import type {
	AllEventsListener,
	EventListener,
	Socket,
} from "./socket-interface.ts"

export type RealtimeServiceFailure =
	| `invalid-payload`
	| `rate-limited`
	| `unauthorized`
export type RealtimeServiceRejection = {
	readonly direction: `receive` | `send`
	readonly event: string
	readonly cause?: unknown
}
export type RealtimeServicePolicy = {
	readonly maxPayloadBytes?: number
	readonly maxEventsPerSecond?: number
	readonly clock?: Pick<Clock, `now`>
	readonly authorize?: (
		session: RealtimeSessionHandle,
		direction: `receive` | `send`,
		event: string,
		args: readonly Json.Serializable[],
	) => boolean
	readonly onReject?: (
		session: RealtimeSessionHandle,
		code: RealtimeServiceFailure,
		rejection: RealtimeServiceRejection,
	) => void
}

/** A service-owned listener scope. Raw and typed services receive the same bounded events. */
export function createRealtimeServiceSocket(
	socket: Socket,
	session: RealtimeSessionHandle,
	policy: RealtimeServicePolicy,
): Socket {
	const clock = policy.clock ?? systemClock
	const maxBytes = policy.maxPayloadBytes ?? 1_048_576
	const maxRate = policy.maxEventsPerSecond ?? 1000
	if (
		![maxBytes, maxRate].every(
			(limit) => Number.isSafeInteger(limit) && limit > 0,
		)
	)
		throw new Error(`Invalid service socket limits.`)
	const encoder = new TextEncoder()
	const withinPayloadLimit = (
		direction: `receive` | `send`,
		args: Json.Array,
	): boolean => {
		if (direction === `receive`)
			return encodeRealtimePayload(args, maxBytes) !== null
		try {
			return encoder.encode(JSON.stringify(args)).byteLength <= maxBytes
		} catch {
			return false
		}
	}
	const groups = new Map<string, Set<EventListener>>()
	const any = new Set<AllEventsListener>()
	const outgoing = new Set<AllEventsListener>()
	let received = 0
	let windowStart = clock.now()
	const allowed = (
		direction: `send` | `receive`,
		event: string,
		args: Json.Array,
	): boolean => {
		if (session.signal.aborted) return false
		let failure: RealtimeServiceFailure | undefined
		let cause: unknown
		if (direction === `receive`) {
			const now = clock.now()
			if (now - windowStart >= 1000) {
				windowStart = now
				received = 0
			}
			if (++received > maxRate) failure = `rate-limited`
		}
		if (
			!failure &&
			(!event || event.length > 512 || !withinPayloadLimit(direction, args))
		)
			failure = `invalid-payload`
		if (!failure && policy.authorize) {
			try {
				if (policy.authorize(session, direction, event, args) !== true)
					failure = `unauthorized`
			} catch (error) {
				failure = `unauthorized`
				cause = error
			}
		}
		if (failure) {
			try {
				policy.onReject?.(session, failure, {
					direction,
					event: event.slice(0, 512),
					...(cause === undefined ? {} : { cause }),
				})
			} catch {
				/* observation only */
			}
			return false
		}
		return !session.signal.aborted
	}
	const receive: AllEventsListener = (event, ...args) => {
		if (!allowed(`receive`, event, args)) return
		const exact = [...(groups.get(event) ?? [])]
		for (const listener of [...any])
			if (any.has(listener)) listener(event, ...args)
		for (const listener of exact)
			if (groups.get(event)?.has(listener)) listener(...args)
	}
	const disconnect = (): void => {
		socket.offAny(receive)
		const callbacks = [...(groups.get(`disconnect`) ?? [])]
		groups.clear()
		any.clear()
		outgoing.clear()
		const reason: unknown = session.signal.reason
		for (const listener of callbacks) {
			try {
				if (typeof reason === `string`) listener(reason)
				else listener()
			} catch {
				/* continue tearing down all services */
			}
		}
	}
	if (!session.signal.aborted) {
		socket.onAny(receive)
		session.signal.addEventListener(`abort`, disconnect, { once: true })
	}
	return {
		signal: session.signal,
		get id() {
			return session.signal.aborted ? undefined : socket.id
		},
		on(event, listener) {
			if (session.signal.aborted) return
			let group = groups.get(event)
			if (!group) groups.set(event, (group = new Set()))
			group.add(listener)
		},
		off(event, listener) {
			const group = groups.get(event)
			if (listener) group?.delete(listener)
			if (!listener || !group?.size) groups.delete(event)
		},
		onAny(listener) {
			if (!session.signal.aborted) any.add(listener)
		},
		offAny(listener) {
			if (listener) any.delete(listener)
			else any.clear()
		},
		onAnyOutgoing(listener) {
			if (!session.signal.aborted) outgoing.add(listener)
		},
		emit(event, ...args) {
			if (!allowed(`send`, event, args)) return
			socket.emit(event, ...args)
			for (const listener of [...outgoing]) listener(event, ...args)
		},
	}
}
