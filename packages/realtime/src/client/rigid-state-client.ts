import type {
	Clock,
	RigidLease,
	RigidProblem,
	RigidSnapshot,
	RigidState,
	RigidWriteResult,
	Socket,
	StandardSchemaV1,
} from "@atom.io/realtime"
import {
	employSocket,
	encodeRealtimePayload,
	isRigidRecord,
	isRigidRevision,
	listenForHydration,
	matchesRealtimeHydration,
	REALTIME_HYDRATION_CHUNKS,
	rigidEvents,
	systemClock,
} from "@atom.io/realtime"
import type { WritableToken } from "atom.io"
import type { Json } from "atom.io/foundations/json"
import { setIntoStore, type Store } from "atom.io/internal"

import { createRealtimeNonce } from "../core/realtime-nonce.ts"

export type RigidStateClient<Value extends Json.Serializable> = {
	readonly state: RigidState<Value>
	subscribe(listener: (state: RigidState<Value>) => void): () => void
	claim(): void
	release(): void
	/** Applies only after server acceptance. No offline speculative writes. */
	write(value: Value): Promise<RigidWriteResult<Value>>
	dispose(): void
}
export type RigidStateClientOptions<Value extends Json.Serializable> = {
	readonly store: Store
	readonly token: WritableToken<Value>
	readonly socket: Socket
	readonly schema: StandardSchemaV1<unknown, Value>
	readonly resource?: string
	readonly modelVersion?: number
	readonly clock?: Clock
	readonly timeoutMs?: number
	readonly writable?: boolean
	readonly maxPendingWrites?: number
	readonly maxMessageBytes?: number
}

/** One controller may be shared by headless consumers and React observers. */
export function createRigidStateClient<Value extends Json.Serializable>(
	options: RigidStateClientOptions<Value>,
): RigidStateClient<Value> {
	const clock = options.clock ?? systemClock
	const timeout = options.timeoutMs ?? 10_000
	if (timeout > 2_147_483_647) throw new Error(`Rigid timeout is out of range`)
	const maxPending = options.maxPendingWrites ?? 64
	const maxBytes = options.maxMessageBytes ?? 1_048_576
	for (const value of [timeout, maxPending, maxBytes])
		if (!Number.isSafeInteger(value) || value < 1)
			throw new Error(`Rigid limits must be positive safe integers`)
	const resource = options.resource ?? options.token.key
	const modelVersion = options.modelVersion ?? 1
	if (!isRigidRevision(modelVersion))
		throw new Error(`Invalid Rigid model version.`)
	const events = rigidEvents(resource)
	let state: RigidState<Value> = {
		status: `connecting`,
		snapshot: null,
		lease: null,
		problem: null,
		pending: 0,
	}
	const listeners = new Set<(state: RigidState<Value>) => void>()
	const pending = new Map<
		string,
		{ timer: number; resolve: (result: RigidWriteResult<Value>) => void }
	>()
	let subscription = ``
	let disposed = false
	let connected = false
	let wantsWrite = options.writable ?? false
	let sequence = 0
	let sequenceGeneration: number | null = null
	let delivery = 0
	let revocationDelivery = 0
	let renewTimer: number | null = null
	let hydrateTimer: number | null = null
	let tail = Promise.resolve()
	let queuedState: { frame: Record<string, unknown>; delivery: number } | null =
		null
	const settling = new Set<string>()
	const update = (next: Partial<RigidState<Value>>): void => {
		state = Object.freeze({ ...state, ...next, pending: pending.size })
		for (const listener of listeners) {
			try {
				listener(state)
			} catch (error) {
				options.store.logger.error(
					`📡`,
					`socket`,
					options.resource ?? options.token.key,
					`State listener failed`,
					error,
				)
			}
		}
	}
	const send = (message: Record<string, Json.Serializable>): void => {
		if (disposed || !connected) return
		try {
			options.socket.emit(events.request, {
				protocol: 1,
				subscription,
				...(message[`kind`] === `subscribe` && {
					transfer: REALTIME_HYDRATION_CHUNKS,
				}),
				...message,
			})
		} catch {
			const stillConnected = connected
			connected = false
			if (stillConnected) {
				try {
					options.socket.emit(events.request, {
						protocol: 1,
						subscription,
						kind: `unsubscribe`,
					})
				} catch {
					/* The transport may be unavailable. */
				}
			}
			if (hydrateTimer !== null) clock.cancel(hydrateTimer)
			hydrateTimer = null
			cancelRenew()
			interrupt()
			update({
				status: `failed`,
				lease: null,
				problem: {
					code: `unavailable`,
					reason: `The transport could not send the request.`,
				},
			})
		}
	}
	const cancelRenew = (): void => {
		if (renewTimer !== null) clock.cancel(renewTimer)
		renewTimer = null
	}
	const interrupt = (): void => {
		for (const request of pending.values()) {
			clock.cancel(request.timer)
			request.resolve({ status: `interrupted`, outcome: `unknown` })
		}
		pending.clear()
	}
	const fail = (): void => {
		send({ kind: `unsubscribe` })
		connected = false
		if (hydrateTimer !== null) clock.cancel(hydrateTimer)
		hydrateTimer = null
		cancelRenew()
		interrupt()
		update({
			status: `failed`,
			lease: null,
			problem: {
				code: `invalid`,
				reason: `The server response could not be validated.`,
			},
		})
	}
	const scheduleRenew = (lease: RigidLease): void => {
		cancelRenew()
		renewTimer = clock.schedule(
			() => {
				renewTimer = null
				if (
					state.lease?.generation !== lease.generation ||
					state.lease.expiresAt !== lease.expiresAt ||
					disposed
				)
					return
				send({ kind: `renew`, generation: lease.generation })
				// Fail closed if the renewal reply is lost. Server time is deliberately
				// not compared with a client wall clock: bound authority by reply age.
				renewTimer = clock.schedule(
					() => {
						renewTimer = null
						if (
							state.lease?.generation === lease.generation &&
							state.lease.expiresAt === lease.expiresAt
						) {
							interrupt()
							update({
								status: `readonly`,
								lease: null,
								problem: {
									code: `lease-lost`,
									reason: `The lease renewal was not confirmed.`,
								},
							})
						}
					},
					lease.renewAfterMs,
					`rigid:renew-timeout`,
				)
			},
			lease.renewAfterMs,
			`rigid:renew`,
		)
	}
	const settle = (requestId: string, result: RigidWriteResult<Value>): void => {
		const request = pending.get(requestId)
		if (!request) return
		clock.cancel(request.timer)
		pending.delete(requestId)
		request.resolve(result)
		update(result.status === `rejected` ? { problem: result.problem } : {})
	}
	const readSnapshot = async (
		value: unknown,
	): Promise<RigidSnapshot<Value> | null> => {
		if (
			!isRigidRecord(value) ||
			typeof value[`epoch`] !== `string` ||
			!value[`epoch`] ||
			!isRigidRevision(value[`revision`])
		)
			return null
		const snapshotId = JSON.stringify([value[`epoch`], value[`revision`]])
		const identity =
			value[`identity`] === undefined && modelVersion === 1
				? { resource, modelVersion, snapshotId, revision: value[`revision`] }
				: value[`identity`]
		if (
			!matchesRealtimeHydration(
				identity,
				resource,
				modelVersion,
				value[`revision`],
			) ||
			identity.snapshotId !== snapshotId
		)
			return null
		const parsed = await options.schema[`~standard`].validate(value[`value`])
		if (parsed.issues) return null
		return {
			identity,
			epoch: value[`epoch`],
			revision: value[`revision`],
			value: parsed.value,
		}
	}
	const invalidate = (
		nextDelivery: number,
		status: `revoked` | `unavailable`,
		problem: RigidProblem,
	): void => {
		delivery = revocationDelivery = nextDelivery
		queuedState = null
		if (hydrateTimer !== null) clock.cancel(hydrateTimer)
		hydrateTimer = null
		cancelRenew()
		interrupt()
		update({ status, problem, lease: null, snapshot: null })
	}
	const stopResponse = listenForHydration(
		options.socket,
		events.response,
		(rawInput: unknown) => {
			if (disposed || !connected) return
			const encoded = encodeRealtimePayload(rawInput, maxBytes, 256)
			if (encoded === null) {
				fail()
				return
			}
			const input: unknown = JSON.parse(encoded)
			if (
				!connected ||
				disposed ||
				!isRigidRecord(input) ||
				input[`protocol`] !== 1 ||
				input[`subscription`] !== subscription ||
				!isRigidRevision(input[`delivery`]) ||
				(input[`kind`] !== `result` && input[`delivery`] <= delivery)
			)
				return
			if (input[`kind`] === `revoked` || input[`kind`] === `unavailable`) {
				invalidate(
					input[`delivery`],
					input[`kind`],
					input[`kind`] === `revoked`
						? { code: `unauthorized`, reason: `Read permission was revoked.` }
						: {
								code: `unavailable`,
								reason:
									typeof input[`reason`] === `string`
										? input[`reason`]
										: `The resource exceeds the delivery budget.`,
							},
				)
				return
			}
			const isState = input[`kind`] === `state`
			if (!isState && input[`kind`] !== `result`) {
				fail()
				return
			}
			const requestId = input[`requestId`]
			if (input[`kind`] === `result`) {
				if (
					typeof requestId !== `string` ||
					!pending.has(requestId) ||
					settling.has(requestId)
				)
					return
				settling.add(requestId)
			}
			const currentSubscription = subscription
			const frame = { frame: input, delivery: input[`delivery`] }
			if (isState) {
				const previous = queuedState
				if (!previous || previous.delivery < frame.delivery) queuedState = frame
				if (previous) return
			}
			let validatingDelivery = 0
			tail = tail
				.then(async () => {
					const selected =
						isState && subscription === currentSubscription ? queuedState : frame
					if (isState && subscription === currentSubscription) queuedState = null
					if (!selected) return
					const { frame: response, delivery: receivedDelivery } = selected
					validatingDelivery = receivedDelivery
					if (
						disposed ||
						!connected ||
						subscription !== currentSubscription ||
						receivedDelivery <= revocationDelivery ||
						(response[`kind`] !== `result` && receivedDelivery <= delivery)
					)
						return
					if (
						response[`kind`] === `result` &&
						response[`status`] === `rejected`
					) {
						const problem = response[`problem`]
						if (
							typeof response[`requestId`] !== `string` ||
							!isRigidRecord(problem) ||
							![
								`conflict`,
								`invalid`,
								`unauthorized`,
								`lease-lost`,
								`unavailable`,
							].includes(String(problem[`code`])) ||
							typeof problem[`reason`] !== `string`
						) {
							fail()
							return
						}
						settle(response[`requestId`], {
							status: `rejected`,
							problem: problem as RigidProblem,
						})
						return
					}
					if (
						response[`kind`] !== `state` &&
						!(
							response[`kind`] === `result` &&
							response[`status`] === `accepted` &&
							typeof response[`requestId`] === `string`
						)
					) {
						fail()
						return
					}
					const next = await readSnapshot(response[`snapshot`])
					if (
						disposed ||
						!connected ||
						subscription !== currentSubscription ||
						receivedDelivery <= revocationDelivery
					)
						return
					if (!next || (state.snapshot && next.epoch !== state.snapshot.epoch)) {
						fail()
						return
					}
					if (
						state.snapshot &&
						next.revision < state.snapshot.revision &&
						response[`kind`] !== `result`
					)
						return
					if (response[`kind`] === `state`) delivery = receivedDelivery
					if (hydrateTimer !== null) clock.cancel(hydrateTimer)
					hydrateTimer = null
					if (response[`kind`] === `result`) {
						if (!state.snapshot || next.revision > state.snapshot.revision)
							setIntoStore(options.store, options.token, next.value)
						if (!state.snapshot || next.revision >= state.snapshot.revision)
							update({ snapshot: next })
						settle(response[`requestId`] as string, {
							status: `accepted`,
							snapshot: next,
						})
						return
					}
					const status = response[`status`]
					if (
						status !== `readonly` &&
						status !== `waiting` &&
						status !== `writable`
					) {
						fail()
						return
					}
					let nextStatus: RigidState<Value>[`status`] = status
					let lease: RigidLease | null = null
					if (status === `writable`) {
						const candidate = response[`lease`]
						if (
							!isRigidRecord(candidate) ||
							!isRigidRevision(candidate[`generation`]) ||
							!isRigidRevision(candidate[`expiresAt`]) ||
							!isRigidRevision(candidate[`renewAfterMs`]) ||
							candidate[`renewAfterMs`] < 1 ||
							candidate[`renewAfterMs`] > 2_147_483_647
						) {
							fail()
							return
						}
						if (!wantsWrite) {
							cancelRenew()
							nextStatus = `readonly`
						} else {
							lease = candidate as RigidLease
						}
						if (lease && lease.generation !== sequenceGeneration) {
							sequence = 0
							sequenceGeneration = lease.generation
						}
						if (
							lease &&
							(lease.generation !== state.lease?.generation ||
								lease.expiresAt !== state.lease.expiresAt)
						)
							scheduleRenew(lease)
					} else cancelRenew()
					if (!state.snapshot || next.revision > state.snapshot.revision)
						setIntoStore(options.store, options.token, next.value)
					const firstSnapshot = state.snapshot === null
					update({
						status: nextStatus,
						snapshot: next,
						lease,
						problem: firstSnapshot ? null : state.problem,
					})
					if (!wantsWrite && response[`status`] === `writable`)
						send({ kind: `release` })
					else if (firstSnapshot && wantsWrite && !lease) send({ kind: `claim` })
				})
				.catch(() => {
					if (
						!disposed &&
						connected &&
						subscription === currentSubscription &&
						validatingDelivery > revocationDelivery
					)
						fail()
				})
				.finally(() => {
					if (typeof requestId === `string`) settling.delete(requestId)
				})
		},
		maxBytes,
		({ code, correlation }) => {
			if (
				disposed ||
				!connected ||
				correlation?.kind !== `rigid` ||
				correlation.subscription !== subscription ||
				correlation.delivery <= delivery
			)
				return
			invalidate(correlation.delivery, `unavailable`, {
				code: `unavailable`,
				reason:
					code === `budget`
						? `The snapshot exceeds the configured transfer budget.`
						: `Snapshot fragments are invalid or out of order.`,
			})
		},
	)
	const connect = (): void => {
		if (disposed) return
		connected = true
		cancelRenew()
		interrupt()
		delivery = 0
		queuedState = null
		tail = Promise.resolve()
		revocationDelivery = 0
		sequence = 0
		sequenceGeneration = null
		subscription = createRealtimeNonce()
		update({ status: `hydrating`, lease: null, snapshot: null, problem: null })
		if (hydrateTimer !== null) clock.cancel(hydrateTimer)
		hydrateTimer = clock.schedule(
			() => {
				hydrateTimer = null
				update({
					status: `unavailable`,
					problem: {
						code: `unavailable`,
						reason: `The resource did not respond.`,
					},
				})
				if (state.status === `unavailable`) send({ kind: `subscribe` })
			},
			timeout,
			`rigid:hydrate-timeout`,
		)
		send({ kind: `subscribe` })
	}
	const disconnect = (): void => {
		connected = false
		cancelRenew()
		interrupt()
		if (hydrateTimer !== null) clock.cancel(hydrateTimer)
		hydrateTimer = null
		update({ status: `disconnected`, lease: null })
	}
	const stopConnect = employSocket(options.socket, `connect`, connect)
	const stopDisconnect = employSocket(options.socket, `disconnect`, disconnect)
	if (options.socket.id !== undefined) connect()
	return {
		get state() {
			return state
		},
		subscribe(listener) {
			listeners.add(listener)
			return () => {
				listeners.delete(listener)
			}
		},
		claim() {
			wantsWrite = true
			if (state.snapshot) send({ kind: `claim` })
		},
		release() {
			wantsWrite = false
			cancelRenew()
			send({ kind: `release` })
			if (state.lease || state.status === `waiting`)
				update({ status: `readonly`, lease: null })
		},
		write(value) {
			if (
				disposed ||
				state.status !== `writable` ||
				!state.lease ||
				!state.snapshot
			)
				return Promise.resolve({
					status: `rejected`,
					problem: {
						code: `lease-lost`,
						reason: `A live write lease is required.`,
					},
				})
			if (pending.size >= maxPending)
				return Promise.resolve({
					status: `rejected`,
					problem: { code: `unavailable`, reason: `Too many pending writes.` },
				})
			const requestId = createRealtimeNonce()
			const message = {
				kind: `write`,
				requestId,
				sequence: sequence + 1,
				generation: state.lease.generation,
				epoch: state.snapshot.epoch,
				revision: state.snapshot.revision,
				value,
			}
			const encoded = encodeRealtimePayload(
				{ protocol: 1, subscription, ...message },
				maxBytes,
			)
			if (
				encoded === null ||
				options.socket.canEncodeEvent?.(
					events.request,
					JSON.parse(encoded) as Json.Serializable,
				) === false
			)
				return Promise.resolve({
					status: `rejected`,
					problem: {
						code: `invalid`,
						reason: `Write exceeds the Rigid payload budget or is not JSON.`,
					},
				})
			sequence++
			const result = new Promise<RigidWriteResult<Value>>((resolve) => {
				const timer = clock.schedule(
					() => {
						pending.delete(requestId)
						resolve({ status: `interrupted`, outcome: `unknown` })
						update({})
					},
					timeout,
					`rigid:write-timeout`,
				)
				pending.set(requestId, { timer, resolve })
			})
			send(JSON.parse(encoded) as Record<string, Json.Serializable>)
			if (connected) update({ problem: null })
			return result
		},
		dispose() {
			if (disposed) return
			send({ kind: `unsubscribe` })
			disposed = true
			disconnect()
			stopResponse()
			stopConnect()
			stopDisconnect()
			listeners.clear()
		},
	}
}
