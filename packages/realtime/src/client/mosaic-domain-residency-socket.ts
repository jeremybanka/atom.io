import {
	assertMosaicDomainResidencyAcceptedSlice,
	encodeHydrationPayload,
	listenForHydration,
	MOSAIC_DOMAIN_RESIDENCY_EVENTS,
	type MosaicDomainIdentity,
	type MosaicDomainResidencyAcceptedSlice,
	type MosaicDomainResidencyCheckpoint,
	type MosaicDomainResidencyHydrateSocketRequest,
	type MosaicDomainResidencyProposalResult,
	type MosaicDomainResidencyProposeSocketRequest,
	type MosaicDomainResidencyRequest,
	type MosaicDomainResidencySubscribeSocketRequest,
	type MosaicDomainResidencyTransport,
	type MosaicDomainResidencyUnsubscribeSocketRequest,
	REALTIME_HYDRATION_CHUNKS,
} from "@atom.io/realtime"
import { type Json, stringifyJson } from "atom.io/foundations/json"

import { createRealtimeNonce } from "../core/realtime-nonce.ts"
import {
	createSubscriber,
	type SubscriptionHandle,
	type SubscriptionStatus,
} from "./create-subscriber.ts"

export type MosaicDomainResidencyClientSocket = {
	readonly id?: string | undefined
	emit(event: string, payload: Json.Serializable): void
	off(event: string, listener?: (payload: any) => void): void
	on(event: string, listener: (payload: any) => void): void
}

type Pending<Value> = {
	readonly reject: (reason: unknown) => void
	readonly resolve: (value: Value) => void
	readonly timer: ReturnType<typeof setTimeout>
}

/** Adapt the bounded residency protocol to ordinary named socket events. */
export function createMosaicDomainResidencySocketTransport<
	Identity extends MosaicDomainIdentity,
	Range extends Json.Serializable,
>(
	socket: MosaicDomainResidencyClientSocket,
	options: {
		readonly maxHydrationBytes?: number
		readonly idSource?: () => string
		readonly maxPendingRequests?: number
		/** Maximum attached consumers, including consumers sharing a wire subscription. */
		readonly maxSubscriptions?: number
		readonly requestTimeoutMs?: number
	} = {},
): MosaicDomainResidencyTransport<Identity, Range> & Disposable {
	const maxBytes = options.maxHydrationBytes ?? 16 * 1024 * 1024
	const maxPendingRequests = options.maxPendingRequests ?? 32
	const maxSubscriptions = options.maxSubscriptions ?? 32
	const requestTimeoutMs = options.requestTimeoutMs ?? 5_000
	if (
		!Number.isSafeInteger(maxPendingRequests) ||
		maxPendingRequests < 1 ||
		!Number.isSafeInteger(maxSubscriptions) ||
		maxSubscriptions < 1 ||
		!Number.isSafeInteger(requestTimeoutMs) ||
		requestTimeoutMs < 1
	) {
		throw new Error(`Residency socket limits must be positive integers.`)
	}
	let disposed = false
	const idSource = options.idSource ?? createRealtimeNonce
	const pending = new Map<string, Pending<unknown>>()
	const subscriptions = new Map<
		string,
		(accepted: MosaicDomainResidencyAcceptedSlice<Identity>) => void
	>()
	const activeConsumers = new Set<() => void>()
	type Listener = (
		accepted: MosaicDomainResidencyAcceptedSlice<Identity>,
	) => void
	type Attempt = { error?: unknown }
	const resources = new Map<
		string,
		{ listeners: Set<Listener>; attempt?: Attempt }
	>()
	const scope = createRealtimeNonce()
	let connection = 0
	const nextId = (): string => {
		if (pending.size >= maxPendingRequests) {
			throw new Error(`Residency socket request queue is full.`)
		}
		const id = idSource()
		if (
			typeof id !== `string` ||
			id.length === 0 ||
			pending.has(id) ||
			subscriptions.has(id)
		) {
			throw new Error(
				`Residency socket request IDs must be unique and nonempty.`,
			)
		}
		return id
	}
	const settle = (response: unknown): void => {
		if (typeof response !== `object` || response === null) return
		const candidate = response as {
			readonly error?: unknown
			readonly ok?: unknown
			readonly requestId?: unknown
			readonly value?: unknown
		}
		if (typeof candidate.requestId !== `string`) return
		const request = pending.get(candidate.requestId)
		if (request === undefined) return
		pending.delete(candidate.requestId)
		clearTimeout(request.timer)
		if (candidate.ok === true) {
			request.resolve(candidate.value)
			return
		}
		const reason = (candidate.error as { readonly reason?: unknown } | undefined)
			?.reason
		request.reject(
			new Error(
				candidate.ok === false && typeof reason === `string`
					? reason
					: `Residency socket response is invalid.`,
			),
		)
	}
	const deliverCheckpoint = (value: unknown): void => {
		if (
			options.maxHydrationBytes === undefined ||
			encodeHydrationPayload(value, maxBytes) !== null
		) {
			settle(value)
		} else if (value && typeof value === `object` && `requestId` in value)
			settle({
				ok: false,
				requestId: value.requestId,
				error: { reason: `Checkpoint exceeds the configured transfer budget.` },
			})
	}
	const onAccepted = (event: unknown): void => {
		if (typeof event !== `object` || event === null) return
		const candidate = event as {
			readonly accepted?: unknown
			readonly subscriptionId?: unknown
		}
		if (typeof candidate.subscriptionId !== `string`) return
		const listener = subscriptions.get(candidate.subscriptionId)
		if (listener === undefined) return
		try {
			assertMosaicDomainResidencyAcceptedSlice(candidate.accepted)
			listener(structuredClone(candidate.accepted) as never)
		} catch {
			// Invalid or consumer-failing events cannot disrupt other subscriptions.
		}
	}
	const rejectAll = (reason: Error): void => {
		for (const request of pending.values()) {
			clearTimeout(request.timer)
			request.reject(reason)
		}
		pending.clear()
	}
	const onDisconnect = (): void => {
		connection++
		rejectAll(new Error(`Residency socket disconnected before acknowledgement.`))
	}
	const ask = <Value>(
		event: string,
		payload: (id: string) => Json.Serializable,
	) => {
		if (disposed)
			return Promise.reject<Value>(new Error(`Residency transport is disposed.`))
		let requestId: string
		try {
			requestId = nextId()
		} catch (error) {
			return Promise.reject<Value>(error)
		}
		return new Promise<Value>((resolve, reject) => {
			const timer = setTimeout(() => {
				pending.delete(requestId)
				reject(new Error(`Residency socket request timed out.`))
			}, requestTimeoutMs)
			;(timer as { unref?: () => void }).unref?.()
			pending.set(requestId, { reject, resolve, timer })
			try {
				socket.emit(event, payload(requestId))
			} catch (error) {
				clearTimeout(timer)
				pending.delete(requestId)
				reject(error)
			}
		})
	}
	const stopHydration = listenForHydration(
		socket,
		MOSAIC_DOMAIN_RESIDENCY_EVENTS.hydrateResult,
		deliverCheckpoint,
		maxBytes,
		({ code, correlation }) => {
			if (correlation?.kind !== `residency`) return
			settle({
				ok: false,
				requestId: correlation.requestId,
				error: {
					reason:
						code === `budget`
							? `Checkpoint exceeds the configured transfer budget.`
							: `Checkpoint fragments are invalid or out of order.`,
				},
			})
		},
	)
	socket.on(MOSAIC_DOMAIN_RESIDENCY_EVENTS.proposeResult, settle)
	socket.on(MOSAIC_DOMAIN_RESIDENCY_EVENTS.subscribeResult, settle)
	socket.on(MOSAIC_DOMAIN_RESIDENCY_EVENTS.accepted, onAccepted)
	socket.on(`disconnect`, onDisconnect)
	return {
		hydrate(requests: readonly MosaicDomainResidencyRequest<Identity, Range>[]) {
			return ask<MosaicDomainResidencyCheckpoint<Identity>>(
				MOSAIC_DOMAIN_RESIDENCY_EVENTS.hydrate,
				(requestId) =>
					({
						requestId,
						requests,
						transfer: REALTIME_HYDRATION_CHUNKS,
					}) satisfies MosaicDomainResidencyHydrateSocketRequest<
						Identity,
						Range
					>,
			)
		},
		propose(proposal) {
			return ask<MosaicDomainResidencyProposalResult<Identity>>(
				MOSAIC_DOMAIN_RESIDENCY_EVENTS.propose,
				(requestId) =>
					({
						proposal,
						requestId,
					}) satisfies MosaicDomainResidencyProposeSocketRequest<Identity>,
			)
		},
		async subscribe(requests, listener) {
			if (disposed) throw new Error(`Residency transport is disposed.`)
			if (activeConsumers.size >= maxSubscriptions) {
				throw new Error(`Residency socket subscription limit is reached.`)
			}
			const selection = structuredClone(requests)
			const key = stringifyJson(selection)
			let resource = resources.get(key)
			if (!resource) {
				resource = { listeners: new Set() }
				resources.set(key, resource)
			}
			const shared = resource
			const deliver: Listener = (value) => {
				listener(structuredClone(value))
			}
			shared.listeners.add(deliver)
			let subscription: SubscriptionHandle
			try {
				subscription = createSubscriber(
					socket,
					`mosaic-residency:${scope}:${key}`,
					(_key, report) => {
						const attempt: Attempt = {}
						shared.attempt = attempt
						const session = connection
						let id: string
						try {
							id = nextId()
						} catch (error) {
							attempt.error = error
							throw error
						}
						subscriptions.set(id, (value) => {
							for (const consumer of [...shared.listeners]) {
								if (!shared.listeners.has(consumer)) continue
								try {
									consumer(value)
								} catch {
									/* Isolate independent consumers. */
								}
							}
						})
						void ask<void>(
							MOSAIC_DOMAIN_RESIDENCY_EVENTS.subscribe,
							(requestId) =>
								({
									requestId,
									requests: selection,
									subscriptionId: id,
								}) satisfies MosaicDomainResidencySubscribeSocketRequest<
									Identity,
									Range
								>,
						).then(
							() => {
								report(`active`)
							},
							(error: unknown) => {
								attempt.error = error
								report(`rejected`)
							},
						)
						return () => {
							subscriptions.delete(id)
							if (connection === session)
								socket.emit(MOSAIC_DOMAIN_RESIDENCY_EVENTS.unsubscribe, {
									subscriptionId: id,
								} satisfies MosaicDomainResidencyUnsubscribeSocketRequest)
						}
					},
					{ coalesceMs: 0, waitForConnection: true },
				)
			} catch (error) {
				shared.listeners.delete(deliver)
				if (!shared.listeners.size) resources.delete(key)
				throw error
			}
			let rejectReady: ((reason: unknown) => void) | undefined
			const stop = () => {
				if (!activeConsumers.delete(stop)) return
				shared.listeners.delete(deliver)
				if (!shared.listeners.size) resources.delete(key)
				rejectReady?.(new Error(`Residency transport is disposed.`))
				subscription()
			}
			activeConsumers.add(stop)
			let unobserve = () => {}
			try {
				await new Promise<void>((resolve, reject) => {
					rejectReady = reject
					let opening = false
					const update = (status: SubscriptionStatus): void => {
						if (status === `active`) resolve()
						else if (status === `rejected`)
							reject(
								shared.attempt?.error ??
									new Error(`Residency subscription was rejected.`),
							)
						else if (status === `subscribing`) opening = true
						else if (status === `disconnected` && opening)
							reject(
								new Error(
									`Residency socket disconnected before acknowledgement.`,
								),
							)
					}
					unobserve = subscription.observe(update)
					update(subscription.status)
				})
				if (disposed) throw new Error(`Residency transport is disposed.`)
				return stop
			} catch (error) {
				try {
					stop()
				} catch (cleanupError) {
					throw new AggregateError(
						[error, cleanupError],
						`Residency subscription and cleanup failed.`,
					)
				}
				throw error
			} finally {
				rejectReady = undefined
				unobserve()
			}
		},
		[Symbol.dispose]() {
			if (disposed) return
			disposed = true
			const errors: unknown[] = []
			for (const stop of activeConsumers) {
				try {
					stop()
				} catch (error) {
					errors.push(error)
				}
			}
			rejectAll(new Error(`Residency transport is disposed.`))
			subscriptions.clear()
			stopHydration()
			socket.off(MOSAIC_DOMAIN_RESIDENCY_EVENTS.proposeResult, settle)
			socket.off(MOSAIC_DOMAIN_RESIDENCY_EVENTS.subscribeResult, settle)
			socket.off(MOSAIC_DOMAIN_RESIDENCY_EVENTS.accepted, onAccepted)
			socket.off(`disconnect`, onDisconnect)
			if (errors.length)
				throw new AggregateError(
					errors,
					`Residency subscription cleanup failed.`,
				)
		},
	}
}
