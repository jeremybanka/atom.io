import type { Json } from "atom.io/foundations/json"

import { encodeRealtimePayload } from "./realtime-command.ts"
import type { EventsMap, GuardedSocket, Socket } from "./socket-interface.ts"
import type { StandardSchemaV1 } from "./standard-schema.ts"

export type SocketGuard<ListenEvents extends EventsMap> = {
	[K in keyof ListenEvents]: StandardSchemaV1<
		Json.Array,
		Parameters<ListenEvents[K]>
	>
}

export type SocketGuardRejection = {
	readonly code: `unknown-event` | `invalid-payload` | `capacity`
}

export type SocketGuardOptions = {
	readonly maxPayloadBytes?: number
	readonly maxPending?: number
	/** Receives bounded public reasons. Private validator diagnostics go to logError. */
	readonly onReject?: (rejection: SocketGuardRejection) => void
}

export function guardSocket<ListenEvents extends EventsMap>(
	socket: Socket,
	guard: SocketGuard<ListenEvents> | `TRUST`,
	logError?: (error: unknown) => void,
	options: SocketGuardOptions = {},
): GuardedSocket<ListenEvents> {
	if (guard === `TRUST`) {
		return socket as GuardedSocket<ListenEvents>
	}

	type Listener = (...args: Json.Serializable[]) => void
	type AnyListener = (event: string, ...args: Json.Serializable[]) => void

	const listenerWrappers = new Map<string, Map<Listener, Listener>>()
	const anyListenerWrappers = new Map<AnyListener, AnyListener>()
	let validationQueue = Promise.resolve()
	let pending = 0
	const maxPending = options.maxPending
	const maxBytes = options.maxPayloadBytes
	if (
		![maxPending, maxBytes].every(
			(limit) =>
				limit === undefined || (Number.isSafeInteger(limit) && limit > 0),
		)
	)
		throw new Error(`Invalid socket validation limits.`)

	const report = (error: unknown): void => {
		try {
			logError?.(error)
		} catch {
			// A diagnostic callback must never break the transport event loop.
		}
	}

	const enqueueValidation = (
		event: string,
		args: Json.Serializable[],
		onValid: (args: Json.Serializable[]) => void,
	): void => {
		const reject = (
			code: SocketGuardRejection[`code`],
			diagnostic: unknown,
		): void => {
			report(diagnostic)
			try {
				options.onReject?.({ code })
			} catch (error) {
				report(error)
			}
		}
		if (!Object.hasOwn(guard, event)) {
			reject(`unknown-event`, new Error(`Unknown socket event.`))
			return
		}
		if (maxPending !== undefined && pending >= maxPending) {
			reject(`capacity`, new Error(`Socket validation queue is full.`))
			return
		}
		const encoded =
			maxBytes === undefined ? undefined : encodeRealtimePayload(args, maxBytes)
		if (encoded === null) {
			reject(
				`invalid-payload`,
				new Error(`Socket payload exceeds configured bounds.`),
			)
			return
		}
		pending++
		validationQueue = validationQueue.then(async () => {
			try {
				if (socket.signal?.aborted) return
				const result = await guard[event][`~standard`].validate(
					encoded === undefined ? args : JSON.parse(encoded),
				)
				if (result.issues) {
					reject(`invalid-payload`, result.issues)
					return
				}
				if (!socket.signal?.aborted) onValid(result.value)
			} catch (error) {
				reject(`invalid-payload`, error)
			} finally {
				pending--
			}
		})
	}

	const guardedSocket: Socket = {
		...(socket.signal && { signal: socket.signal }),
		get id() {
			return socket.id
		},
		on: (event, listener) => {
			const wrapper: Listener = (...args) => {
				enqueueValidation(event, args, (validated) => {
					if (listenerWrappers.get(event)?.get(listener) === wrapper)
						listener(...validated)
				})
			}
			let wrappers = listenerWrappers.get(event)
			if (wrappers === undefined) {
				wrappers = new Map()
				listenerWrappers.set(event, wrappers)
			}
			const formerWrapper = wrappers.get(listener)
			if (formerWrapper) socket.off(event, formerWrapper)
			wrappers.set(listener, wrapper)
			socket.on(event, wrapper)
		},
		onAny: (listener) => {
			const wrapper: AnyListener = (event, ...args) => {
				enqueueValidation(event, args, (validated) => {
					if (anyListenerWrappers.get(listener) === wrapper)
						listener(event, ...validated)
				})
			}
			const formerWrapper = anyListenerWrappers.get(listener)
			if (formerWrapper) socket.offAny(formerWrapper)
			anyListenerWrappers.set(listener, wrapper)
			socket.onAny(wrapper)
		},
		onAnyOutgoing: socket.onAnyOutgoing.bind(socket),
		off: (event, listener) => {
			const wrappers = listenerWrappers.get(event)
			if (listener) {
				const wrapper = wrappers?.get(listener)
				if (wrapper) {
					socket.off(event, wrapper)
					wrappers?.delete(listener)
				}
				if (wrappers?.size === 0) listenerWrappers.delete(event)
				return
			}
			if (wrappers) {
				for (const wrapper of wrappers.values()) socket.off(event, wrapper)
				listenerWrappers.delete(event)
			}
		},
		offAny: (listener) => {
			if (listener) {
				const wrapper = anyListenerWrappers.get(listener)
				if (wrapper) {
					socket.offAny(wrapper)
					anyListenerWrappers.delete(listener)
				}
				return
			}
			for (const wrapper of anyListenerWrappers.values()) {
				socket.offAny(wrapper)
			}
			anyListenerWrappers.clear()
		},
		emit: socket.emit.bind(socket),
	}
	return guardedSocket as GuardedSocket<ListenEvents>
}
