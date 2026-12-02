import type { Json } from "atom.io/foundations/json"

import { type Clock, systemClock } from "./clock.ts"
import { MOSAIC_DOMAIN_RESIDENCY_EVENTS } from "./mosaic-domain-residency.ts"
import { encodeRealtimePayload } from "./realtime-command.ts"
import {
	observeRealtime,
	type RealtimeObserver,
} from "./realtime-observation.ts"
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
type Direction = `receive` | `send`
export type RealtimeServiceRejection = {
	readonly direction: Direction
	readonly event: string
	readonly cause?: unknown
}
export type RealtimeTrafficClass = `persistent` | `ephemeral`
type TrafficBudget = { readonly burst: number; readonly perSecond: number }
export type RealtimeServicePolicy = {
	readonly budgets?: Partial<Record<RealtimeTrafficClass, TrafficBudget>>
	/** Exact server-owned event names, including concrete per-resource names. */
	readonly events?: Readonly<
		Record<
			string,
			{
				readonly traffic: RealtimeTrafficClass
				readonly maxPayloadBytes?: number
			}
		>
	>
	readonly observe?: RealtimeObserver
	readonly maxPayloadBytes?: number
	readonly maxEventsPerSecond?: number
	readonly clock?: Pick<Clock, `now`>
	readonly authorize?: (
		session: RealtimeSessionHandle,
		direction: Direction,
		event: string,
		args: readonly Json.Serializable[],
	) => boolean
	readonly onReject?: (
		session: RealtimeSessionHandle,
		code: RealtimeServiceFailure,
		rejection: RealtimeServiceRejection,
	) => void
}

function createBucket({ burst, perSecond }: TrafficBudget) {
	let tokens = burst
	let updated: number | undefined
	return (now: number): boolean => {
		if (!Number.isFinite(now)) return false
		if (updated !== undefined && now > updated)
			tokens = Math.min(burst, tokens + ((now - updated) * perSecond) / 1000)
		updated = Math.max(now, updated ?? now)
		if (tokens < 1) return false
		tokens--
		return true
	}
}

function field(object: unknown, key: string): unknown {
	return object !== null && typeof object === `object`
		? Object.getOwnPropertyDescriptor(object, key)?.value
		: undefined
}

function observeServiceFrame(
	observer: RealtimeObserver | undefined,
	direction: Direction,
	event: string,
	input: unknown,
	duration: number,
): void {
	if (!observer) return
	let requestId: unknown
	let batchId: unknown
	try {
		const events = MOSAIC_DOMAIN_RESIDENCY_EVENTS
		if (direction === `receive` && event === events.propose) {
			requestId = field(input, `requestId`)
			batchId = field(field(input, `proposal`), `id`)
		} else if (direction === `send` && event === events.proposeResult) {
			requestId = field(input, `requestId`)
			const value = field(input, `value`)
			batchId =
				field(field(field(value, `accepted`), `batch`), `id`) ??
				field(field(value, `rejection`), `batchId`)
		} else if (direction === `send` && event === events.accepted) {
			batchId = field(field(field(input, `accepted`), `metadata`), `batchId`)
		}
	} catch {
		// Count frames with no identifiers if their metadata cannot be inspected.
	}
	observeRealtime(observer, direction, batchId ?? requestId, duration, {
		requestId,
	})
}

/** Compile host-wide policy before installing any connection listeners. */
export function prepareRealtimeServiceSocket(
	policy: RealtimeServicePolicy,
): (socket: Socket, session: RealtimeSessionHandle) => Socket {
	const clock = policy.clock ?? systemClock
	const maxBytes = policy.maxPayloadBytes ?? 1_048_576
	const maxRate = policy.maxEventsPerSecond ?? 1000
	if (
		![maxBytes, maxRate].every(
			(limit) => Number.isSafeInteger(limit) && limit > 0,
		)
	)
		throw new Error(`Invalid service socket limits.`)

	const defaultBudget = { burst: maxRate, perSecond: maxRate }
	const readBudget = (traffic: RealtimeTrafficClass): TrafficBudget => {
		const { burst, perSecond } = policy.budgets?.[traffic] ?? defaultBudget
		if (
			!Number.isSafeInteger(burst) ||
			burst < 1 ||
			!Number.isFinite(perSecond) ||
			perSecond <= 0 ||
			perSecond > Number.MAX_SAFE_INTEGER
		)
			throw new Error(`Invalid realtime traffic budget.`)
		return { burst, perSecond }
	}
	const persistent = readBudget(`persistent`)
	const ephemeral = readBudget(`ephemeral`)
	const limits = new Map(
		Object.entries(policy.events ?? {}).map(([event, limit]) => {
			const { traffic, maxPayloadBytes } = limit
			if (
				!event ||
				event.length > 512 ||
				(traffic !== `persistent` && traffic !== `ephemeral`) ||
				(maxPayloadBytes !== undefined &&
					(!Number.isSafeInteger(maxPayloadBytes) || maxPayloadBytes < 1))
			)
				throw new Error(`Invalid realtime event limits.`)
			return [
				event,
				{ traffic, maxBytes: Math.min(maxBytes, maxPayloadBytes ?? maxBytes) },
			]
		}),
	)
	const encoder = new TextEncoder()
	const withinPayloadLimit = (
		direction: Direction,
		args: Json.Array,
		limit: number,
	): boolean => {
		if (direction === `receive`)
			return encodeRealtimePayload(args, limit) !== null
		try {
			return encoder.encode(JSON.stringify(args)).byteLength <= limit
		} catch {
			return false
		}
	}
	return (socket, session) => {
		const groups = new Map<string, Set<EventListener>>()
		const any = new Set<AllEventsListener>()
		const outgoing = new Set<AllEventsListener>()
		const buckets = {
			persistent: createBucket(persistent),
			ephemeral: createBucket(ephemeral),
		}
		const allowed = (
			direction: Direction,
			event: string,
			args: Json.Array,
			started: number,
		): boolean => {
			if (session.signal.aborted) return false
			let failure: RealtimeServiceFailure | undefined
			let cause: unknown
			const eventLimit = limits.get(event)
			if (
				direction === `receive` &&
				!buckets[eventLimit?.traffic ?? `persistent`](started)
			)
				failure = `rate-limited`
			if (
				!failure &&
				(!event ||
					event.length > 512 ||
					!withinPayloadLimit(direction, args, eventLimit?.maxBytes ?? maxBytes))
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
				observeRealtime(
					policy.observe,
					`rejection`,
					null,
					clock.now() - started,
					{ reason: failure },
				)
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
			const started = clock.now()
			if (!allowed(`receive`, event, args, started)) return
			observeServiceFrame(
				policy.observe,
				`receive`,
				event,
				args[0],
				clock.now() - started,
			)
			if (session.signal.aborted) return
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
				const started = clock.now()
				if (!allowed(`send`, event, args, started)) return
				try {
					socket.emit(event, ...args)
				} catch (error) {
					observeRealtime(
						policy.observe,
						`rejection`,
						null,
						clock.now() - started,
						{ reason: `transport-failed` },
					)
					throw error
				}
				observeServiceFrame(
					policy.observe,
					`send`,
					event,
					args[0],
					clock.now() - started,
				)
				for (const listener of [...outgoing]) listener(event, ...args)
			},
		}
	}
}

/** A service-owned listener scope. Raw and typed services receive the same bounded events. */
export function createRealtimeServiceSocket(
	socket: Socket,
	session: RealtimeSessionHandle,
	policy: RealtimeServicePolicy,
): Socket {
	return prepareRealtimeServiceSocket(policy)(socket, session)
}
