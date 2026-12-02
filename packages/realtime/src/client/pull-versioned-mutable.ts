import {
	type Clock,
	employSocket,
	encodeRealtimePayload,
	isRigidRecord,
	isRigidRevision,
	type RigidMutableStatus,
	type Socket,
	systemClock,
	type VersionedMutablePullOptions,
} from "@atom.io/realtime"
import type { MutableAtomToken } from "atom.io"
import type { Json } from "atom.io/foundations/json"
import {
	type AsJSON,
	getJsonTokenFromStore,
	getUpdateToken,
	setIntoStore,
	type SignalFrom,
	type Store,
	type Transceiver,
} from "atom.io/internal"

import { createRealtimeNonce } from "../core/realtime-nonce.ts"
import {
	createSubscriber,
	flushIdleSubscriber,
	getSubMap,
} from "./create-subscriber.ts"

type StreamRegistration = {
	store: Store
	snapshotSchema: object
	signalSchema: object
	clock: Clock
	hydrationTimeout: number
	maxPending: number
	maxBytes: number
	listeners: Set<(status: RigidMutableStatus) => void>
	status: RigidMutableStatus | null
}
const streams = new WeakMap<Socket, Map<string, StreamRegistration>>()

export function retainVersionedMutable(
	store: Store,
	socket: Socket,
	tokenKey: string,
): (() => void) | undefined {
	const registration = streams.get(socket)?.get(tokenKey)
	const key = `versioned-mutable:${tokenKey}`
	const subscriber = getSubMap(socket).get(key)
	if (registration?.store !== store || !subscriber) return
	return createSubscriber(socket, key, () => () => {}, {
		clock: subscriber.clock,
		store,
	})
}

export function pullVersionedMutable<T extends Transceiver<any, any, any>>(
	store: Store,
	socket: Socket,
	token: MutableAtomToken<T>,
	request: (metadata: {
		protocol: `rigid-mutable-v1`
		subscription: string
	}) => void,
	options: VersionedMutablePullOptions<AsJSON<T>, SignalFrom<T>>,
	unavailable?: { event: string; matches: (key: Json.Serializable) => boolean },
): () => void {
	const maxPending = options.maxPendingMessages ?? 64
	const maxBytes = options.maxMessageBytes ?? 1_048_576
	const hydrationTimeout =
		options.hydrationTimeoutMs ?? options.timeoutMs ?? 10_000
	const clock = options.clock ?? systemClock
	if (
		!Number.isSafeInteger(hydrationTimeout) ||
		hydrationTimeout < 1 ||
		hydrationTimeout > 2_147_483_647
	)
		throw new Error(`Mutable hydration timeout is out of range`)
	for (const limit of [maxPending, maxBytes])
		if (!Number.isSafeInteger(limit) || limit < 1)
			throw new Error(`Mutable stream limits must be positive safe integers`)
	flushIdleSubscriber(socket, token.key)
	if (getSubMap(socket).has(token.key))
		throw new Error(
			`Cannot mix raw and versioned mutable consumers for one socket/token`,
		)
	let registrations = streams.get(socket)
	if (!registrations) {
		registrations = new Map()
		streams.set(socket, registrations)
	}
	const key = `versioned-mutable:${token.key}`
	let registration = registrations.get(token.key)
	if (
		registration &&
		(registration.store !== store ||
			registration.snapshotSchema !== options.snapshotSchema ||
			registration.signalSchema !== options.signalSchema ||
			registration.clock !== clock ||
			registration.hydrationTimeout !== hydrationTimeout ||
			registration.maxPending !== maxPending ||
			registration.maxBytes !== maxBytes)
	) {
		flushIdleSubscriber(socket, key)
		registration = registrations.get(token.key)
		if (registration)
			throw new Error(
				`Shared mutable consumers must use the same Store, schemas, clock and limits`,
			)
	}
	if (!registration) {
		registration = {
			store,
			snapshotSchema: options.snapshotSchema,
			signalSchema: options.signalSchema,
			clock,
			hydrationTimeout,
			maxPending,
			maxBytes,
			listeners: new Set(),
			status: null,
		}
		registrations.set(token.key, registration)
	}
	const shared = registration
	const listener = (status: RigidMutableStatus): void => {
		try {
			options.onStatus?.(status)
		} catch {}
	}
	shared.listeners.add(listener)
	if (shared.status) listener(shared.status)
	const release = createSubscriber(
		socket,
		key,
		() => {
			registrations.set(token.key, shared)
			const jsonToken = getJsonTokenFromStore(store, token)
			const updateToken = getUpdateToken(token)
			let queue = { subscription: ``, pending: 0, tail: Promise.resolve() }
			let epoch: string | null = null
			let revision = -1
			let disposed = false
			let failed = false
			let revoked = false
			let awaitingAvailability = false
			let hydrationTimer: number | null = null
			const stopHydrationTimer = (): void => {
				if (hydrationTimer !== null) clock.cancel(hydrationTimer)
				hydrationTimer = null
			}
			const report = (status: RigidMutableStatus[`status`]): void => {
				shared.status = {
					status,
					epoch,
					revision: revision < 0 ? null : revision,
				}
				for (const observer of shared.listeners) observer(shared.status)
			}
			const resetSubscription = (): void => {
				stopHydrationTimer()
				queue = {
					subscription: createRealtimeNonce(),
					pending: 0,
					tail: Promise.resolve(),
				}
				epoch = null
				revision = -1
				report(`hydrating`)
			}
			const fail = (): void => {
				failed = true
				stopHydrationTimer()
				epoch = null
				revision = -1
				try {
					socket.emit(`unsub:${token.key}`)
				} catch {
					/* The transport may be unavailable. */
				}
				report(`failed`)
			}
			const hydrate = (): void => {
				resetSubscription()
				if (!revoked)
					hydrationTimer = clock.schedule(
						() => {
							hydrationTimer = null
							report(`unavailable`)
						},
						hydrationTimeout,
						`rigid:mutable-hydrate`,
					)
				try {
					request({
						protocol: `rigid-mutable-v1`,
						subscription: queue.subscription,
					})
				} catch {
					fail()
				}
			}
			const receive = (kind: `init` | `next`, input: unknown): void => {
				if (disposed || failed || !queue.subscription) return
				const current = queue
				const encoded = encodeRealtimePayload(input, maxBytes)
				if (encoded === null) {
					fail()
					return
				}
				const value: unknown = JSON.parse(encoded)
				if (
					!isRigidRecord(value) ||
					value[`subscription`] !== current.subscription
				)
					return
				if (
					value[`protocol`] !== `rigid-mutable-v1` ||
					typeof value[`epoch`] !== `string` ||
					!isRigidRevision(value[`revision`])
				) {
					fail()
					return
				}
				if (kind === `init`) awaitingAvailability = false
				if (current.pending >= maxPending) {
					hydrate()
					return
				}
				current.pending++
				current.tail = current.tail
					.then(async () => {
						if (disposed || failed || queue !== current) return
						if (
							kind === `next` &&
							(epoch === null ||
								value[`epoch`] !== epoch ||
								value[`revision`] !== revision + 1)
						) {
							if (
								value[`epoch`] === epoch &&
								(value[`revision`] as number) <= revision
							)
								return
							hydrate()
							return
						}
						if (kind === `init` && epoch !== null) {
							if (value[`epoch`] !== epoch) {
								hydrate()
								return
							}
							if ((value[`revision`] as number) <= revision) return
						}
						const schema =
							kind === `init` ? options.snapshotSchema : options.signalSchema
						const parsed = await schema[`~standard`].validate(value[`value`])
						if (disposed || failed || queue !== current) return
						if (parsed.issues) {
							fail()
							return
						}
						if (kind === `init`)
							setIntoStore(store, jsonToken, parsed.value as AsJSON<T>)
						else setIntoStore(store, updateToken, parsed.value as SignalFrom<T>)
						if (disposed || failed || queue !== current) return
						epoch = value[`epoch`] as string
						revision = value[`revision`] as number
						revoked = false
						stopHydrationTimer()
						report(`live`)
					})
					.catch(() => {
						if (!disposed && !failed && queue === current) fail()
					})
					.finally(() => {
						current.pending--
					})
			}
			const stopInit = employSocket(socket, `init:${token.key}`, (value) => {
				receive(`init`, value)
			})
			const stopNext = employSocket(socket, `next:${token.key}`, (value) => {
				receive(`next`, value)
			})
			const stopUnavailable = unavailable
				? employSocket(socket, unavailable.event, (deniedKey) => {
						if (
							disposed ||
							failed ||
							!queue.subscription ||
							!unavailable.matches(deniedKey)
						)
							return
						// A new nonce excludes snapshots/deltas already in flight at revocation.
						if (!awaitingAvailability) {
							awaitingAvailability = true
							revoked = true
							hydrate()
						}
						epoch = null
						revision = -1
						report(`revoked`)
					})
				: () => {}
			const stopFailure = employSocket(
				socket,
				`stream-error:${token.key}`,
				(subscription) => {
					if (!disposed && !failed && subscription === queue.subscription) fail()
				},
			)
			const stopDisconnect = employSocket(socket, `disconnect`, () => {
				stopHydrationTimer()
				queue = { subscription: ``, pending: 0, tail: Promise.resolve() }
				epoch = null
				revision = -1
				failed = false
				revoked = false
				awaitingAvailability = false
				report(`disconnected`)
			})
			const stopConnect = employSocket(socket, `connect`, () => {
				if (!disposed && !queue.subscription) hydrate()
			})
			if (socket.id !== undefined) hydrate()
			else report(`connecting`)
			return () => {
				registrations.delete(token.key)
				disposed = true
				stopHydrationTimer()
				stopInit()
				stopNext()
				stopUnavailable()
				stopDisconnect()
				stopConnect()
				stopFailure()
				if (socket.id !== undefined) {
					try {
						socket.emit(`unsub:${token.key}`)
					} catch {
						/* The transport may already be closed. */
					}
				}
			}
		},
		{ store, clock },
	)
	return () => {
		shared.listeners.delete(listener)
		release()
	}
}
