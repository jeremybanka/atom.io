import {
	assertMosaicDomainPresenceProposal,
	type Clock,
	DEFAULT_MOSAIC_DOMAIN_PRESENCE_LIMITS,
	encodeRealtimePayload,
	MOSAIC_DOMAIN_PRESENCE_PROTOCOL_VERSION,
	type MosaicDomainInstance,
	type MosaicDomainMemberAddress,
	mosaicDomainMemberAddressKey,
	type MosaicDomainPresenceEnvelope,
	type MosaicDomainPresenceProposal,
	type MosaicDomainPresenceRejection,
	type MosaicDomainPresenceResult,
	type MosaicDomainPresenceSnapshot,
	type RealtimeRequestIdentity,
	type RealtimeSubmission,
	systemClock,
} from "@atom.io/realtime"
import { type Canonical, packCanonical } from "atom.io/foundations/canonical"
import type { Json } from "atom.io/foundations/json"
import { disposeFromStore, setIntoStore } from "atom.io/internal"

import {
	createRealtimeSubmission,
	type RealtimeSubmissionController,
} from "./realtime-submission.ts"

export type RealtimeSignalReceipt = RealtimeSubmission<
	RealtimeRequestIdentity<string>,
	null,
	MosaicDomainPresenceRejection
>

export type MosaicDomainPresenceClientTransport = {
	publish(
		proposal: MosaicDomainPresenceProposal,
	): Promise<MosaicDomainPresenceResult>
	/** Transmits a live-only signal without buffering it for reconnect. */
	publishSignal?(
		proposal: MosaicDomainPresenceProposal,
	): Promise<MosaicDomainPresenceResult>
	/** When available, changes when the active connection changes. */
	signalSession?(): string | number | undefined
	snapshot(): Promise<MosaicDomainPresenceSnapshot>
	subscribe(
		listener: (presence: MosaicDomainPresenceEnvelope) => void,
	): () => void
}

export type MosaicDomainPresenceClientState = {
	readonly pending: number
	readonly presence: readonly MosaicDomainPresenceEnvelope[]
	readonly problem: MosaicDomainPresenceRejection | null
	readonly status: `connecting` | `disposed` | `live` | `offline` | `rejected`
}

export type MosaicDomainPresenceClientOptions = {
	readonly domain: MosaicDomainInstance<any, any, any>
	readonly maxBytes?: number
	readonly maxPendingUpdates?: number
	/** Republish the latest local values before a server TTL can expire them. */
	readonly renewalMs?: number
	readonly signalIntervalMs?: number
	readonly clock?: Clock
	readonly session: string
	readonly transport: MosaicDomainPresenceClientTransport
}

export type MosaicDomainPresenceClient = Disposable & {
	/** Coalesce transient typing, activity or pointer updates for this address. */
	signal(
		address: MosaicDomainMemberAddress,
		value: Json.Serializable,
	): RealtimeSignalReceipt
	clear(address: MosaicDomainMemberAddress): Promise<void>
	flush(): Promise<void>
	publish(address: MosaicDomainMemberAddress, value: unknown): Promise<void>
	refresh(): Promise<void>
	republish(): Promise<void>
	readonly state: MosaicDomainPresenceClientState
	start(): Promise<void>
	subscribe(
		listener: (state: MosaicDomainPresenceClientState) => void,
	): () => void
}

const scopeKey = (presence: {
	readonly actor: string
	readonly address: MosaicDomainMemberAddress
	readonly session: string
}): string =>
	JSON.stringify([
		presence.actor,
		presence.session,
		mosaicDomainMemberAddressKey(presence.address),
	])

class SignalDeliveryError extends Error {}

const signalRejection = (
	code: MosaicDomainPresenceRejection[`code`],
	reason: string,
	recovery: MosaicDomainPresenceRejection[`recovery`] = `discard-update`,
) =>
	Object.assign(new Error(reason), {
		rejection: { code, reason, recovery, sequence: null },
	})

type SignalDispatch = { isCurrent(): boolean; dispatched(): void }

/**
 * Project authenticated ephemeral envelopes into ordinary Domain members.
 * This controller owns no durable history and never enters an Atom.io timeline.
 */
export function createMosaicDomainPresenceClient(
	options: MosaicDomainPresenceClientOptions,
): MosaicDomainPresenceClient {
	const maxPending = options.maxPendingUpdates ?? 64
	const maxBytes =
		options.maxBytes ?? DEFAULT_MOSAIC_DOMAIN_PRESENCE_LIMITS.maxBytes
	const renewalMs = options.renewalMs
	const interval = options.signalIntervalMs ?? 50
	const clock = options.clock ?? systemClock
	if (
		!Number.isSafeInteger(interval) ||
		interval < 1 ||
		!Number.isSafeInteger(maxPending) ||
		maxPending < 1 ||
		!Number.isSafeInteger(maxBytes) ||
		maxBytes < 1 ||
		(renewalMs !== undefined &&
			(!Number.isSafeInteger(renewalMs) || renewalMs < 1))
	) {
		throw new Error(`Presence limits must be positive integers.`)
	}
	const entries = new Map<string, MosaicDomainPresenceEnvelope>()
	const projections = new Map<
		string,
		{ readonly addressKey: string; readonly token: unknown }
	>()
	const cursors = new Map<string, number>()
	const latestLocal = new Map<
		string,
		{
			readonly address: MosaicDomainMemberAddress
			readonly kind: MosaicDomainPresenceProposal[`kind`]
			readonly sequence: number
			readonly value?: unknown
		}
	>()
	const listeners = new Set<(state: MosaicDomainPresenceClientState) => void>()
	let sequence = 0
	let pending = 0
	let pendingPresence = 0
	let problem: MosaicDomainPresenceClientState[`problem`] = null
	let status: MosaicDomainPresenceClientState[`status`] = `connecting`
	let disposed = false
	let started = false
	let queue = Promise.resolve()

	const snapshot = (): MosaicDomainPresenceClientState =>
		Object.freeze({
			pending,
			presence: Object.freeze(
				[...entries.values()].map((entry) =>
					Object.freeze(structuredClone(entry)),
				),
			),
			problem,
			status,
		})

	const notify = (): void => {
		const state = snapshot()
		for (const listener of listeners) {
			try {
				listener(state)
			} catch (error) {
				options.domain.store.logger.error(
					`🐞`,
					`unknown`,
					options.session,
					`A Mosaic Domain presence client listener threw.`,
					error,
				)
			}
		}
	}

	const enqueue = <Value>(work: () => Promise<Value>): Promise<Value> => {
		const result = queue.then(work, work)
		queue = result.then(
			() => undefined,
			() => undefined,
		)
		return result
	}

	const apply = async (
		presence: MosaicDomainPresenceEnvelope,
	): Promise<string | null> => {
		if (disposed) return null
		if (
			typeof presence.actor !== `string` ||
			presence.actor.length === 0 ||
			typeof presence.session !== `string` ||
			presence.session.length === 0 ||
			!Number.isSafeInteger(presence.sequence) ||
			presence.sequence < 1 ||
			(presence.kind !== `update` && presence.kind !== `clear`)
		) {
			throw new Error(`The presence transport delivered an invalid envelope.`)
		}
		const { actor: _actor, expiresAt, ...proposal } = presence
		assertMosaicDomainPresenceProposal(proposal, { maxBytes })
		if (
			(presence.kind === `update`
				? expiresAt === null || !Number.isSafeInteger(expiresAt) || expiresAt < 0
				: expiresAt !== null) ||
			packCanonical(presence.domain as unknown as Canonical) !==
				packCanonical(options.domain.identity as unknown as Canonical)
		) {
			throw new Error(`The presence transport delivered an invalid envelope.`)
		}
		const parsed = await options.domain.parseAddress(presence.address)
		if (disposed) return null
		if (parsed.member.role !== `ephemeral`) {
			throw new Error(
				`Mosaic Domain member "${parsed.address.member}" is not ephemeral.`,
			)
		}
		const key = scopeKey({ ...presence, address: parsed.address })
		if (presence.sequence <= (cursors.get(key) ?? 0)) return key
		if (presence.session === options.session) {
			sequence = Math.max(sequence, presence.sequence)
		}
		const acquired = await options.domain.acquire(parsed)
		if (disposed) return null
		if (presence.kind === `update`) {
			const value = await options.domain.validateValue(
				parsed.address.member,
				presence.value,
			)
			if (disposed) return null
			const addressKey = mosaicDomainMemberAddressKey(parsed.address)
			for (const [otherKey, projection] of projections) {
				if (otherKey === key || projection.addressKey !== addressKey) continue
				projections.delete(otherKey)
				entries.delete(otherKey)
			}
			setIntoStore(options.domain.store, acquired.token as never, value)
			projections.set(key, { addressKey, token: acquired.token })
			entries.set(key, {
				...structuredClone(presence),
				address: structuredClone(parsed.address),
				value: structuredClone(value),
			})
		} else {
			const projected = projections.get(key)?.token
			if (projected !== undefined) {
				disposeFromStore(options.domain.store, projected as never)
			}
			projections.delete(key)
			entries.delete(key)
		}
		cursors.set(key, presence.sequence)
		notify()
		return key
	}

	const reconcile = async (
		initial: MosaicDomainPresenceSnapshot,
	): Promise<void> => {
		if (disposed) return
		if (
			!Number.isSafeInteger(initial.sequence) ||
			initial.sequence < 0 ||
			!Array.isArray(initial.presence)
		) {
			throw new Error(`The presence transport returned an invalid snapshot.`)
		}
		sequence = Math.max(sequence, initial.sequence)
		const received = new Set<string>()
		for (const presence of initial.presence) {
			if (disposed) return
			const key = await apply(presence)
			if (key !== null) received.add(key)
		}
		for (const key of [...entries.keys()]) {
			if (disposed) return
			if (received.has(key) || entries.get(key)?.transient) continue
			const token = projections.get(key)?.token
			if (token !== undefined) {
				disposeFromStore(options.domain.store, token as never)
				projections.delete(key)
			}
			entries.delete(key)
		}
		status = `live`
		problem = null
		notify()
	}

	const refresh = async (): Promise<void> => {
		try {
			const initial = await options.transport.snapshot()
			await enqueue(() => reconcile(initial))
		} catch (error) {
			if (!disposed) {
				status = `offline`
				notify()
			}
			throw error
		}
	}

	const publish = async (
		proposal: MosaicDomainPresenceProposal,
	): Promise<MosaicDomainPresenceResult> => {
		try {
			return await options.transport.publish(proposal)
		} catch (error) {
			if (!disposed) {
				status = `offline`
				notify()
			}
			throw error
		}
	}

	const unsubscribe = options.transport.subscribe((presence) => {
		void enqueue(async () => {
			try {
				await apply(structuredClone(presence))
			} catch (error) {
				status = `rejected`
				problem = {
					code: `invalid-payload`,
					reason:
						error instanceof Error
							? error.message
							: `Presence envelope is invalid.`,
					recovery: `discard-update`,
					sequence: Number.isSafeInteger(presence?.sequence)
						? presence.sequence
						: null,
				}
				notify()
			}
		})
	})

	const send = async (
		address: MosaicDomainMemberAddress,
		kind: MosaicDomainPresenceProposal[`kind`],
		value?: unknown,
		signal?: SignalDispatch,
	): Promise<void> => {
		const transient = signal !== undefined
		if (disposed)
			throw new Error(`This Mosaic Domain presence client is disposed.`)
		if (!started) await controller.start()
		if (disposed) return
		if (!transient && pendingPresence >= maxPending) {
			throw new Error(`Mosaic Domain presence client queue is full.`)
		}
		if (!transient) pendingPresence++
		pending++
		notify()
		try {
			let parsed: Awaited<ReturnType<typeof options.domain.parseAddress>>
			let validatedValue: Awaited<
				ReturnType<typeof options.domain.validateValue>
			>
			try {
				parsed = await options.domain.parseAddress(address)
				if (disposed) return
				if (parsed.member.role !== `ephemeral`) {
					throw new Error(
						`Mosaic Domain member "${parsed.address.member}" is not ephemeral.`,
					)
				}
				validatedValue =
					kind === `update`
						? structuredClone(
								await options.domain.validateValue(parsed.address.member, value),
							)
						: undefined
			} catch (error) {
				if (!transient) throw error
				throw signalRejection(
					`invalid-payload`,
					error instanceof Error ? error.message : `Invalid signal payload.`,
				)
			}
			if (disposed) return
			const addressKey = mosaicDomainMemberAddressKey(parsed.address)
			let proposal: MosaicDomainPresenceProposal = {
				address: structuredClone(parsed.address),
				domain: structuredClone(options.domain.identity),
				kind,
				...(transient && { transient: true }),
				protocolVersion: MOSAIC_DOMAIN_PRESENCE_PROTOCOL_VERSION,
				sequence: ++sequence,
				session: options.session,
				...(kind === `update` ? { value: validatedValue! } : {}),
			}
			if (!transient)
				latestLocal.set(addressKey, {
					address: structuredClone(parsed.address),
					kind,
					sequence: proposal.sequence,
					...(kind === `update`
						? { value: structuredClone(validatedValue) }
						: {}),
				})
			let result: MosaicDomainPresenceResult
			if (signal) {
				try {
					assertMosaicDomainPresenceProposal(proposal, { maxBytes })
				} catch (error) {
					throw signalRejection(
						`invalid-payload`,
						error instanceof Error ? error.message : `Invalid signal payload.`,
					)
				}
				if (!signal.isCurrent())
					throw new SignalDeliveryError(`Signal connection changed.`)
				signal.dispatched()
				try {
					result = await options.transport.publishSignal!(proposal)
				} catch (error) {
					throw new SignalDeliveryError(`Signal did not reach the authority.`, {
						cause: error,
					})
				}
			} else result = await publish(proposal)
			if (disposed) return
			if (
				!transient &&
				result.status === `rejected` &&
				result.rejection.code === `stale`
			) {
				sequence = Math.max(sequence, result.rejection.sequence ?? 0)
				await refresh()
				if (disposed) return
				const previousSequence = proposal.sequence
				proposal = { ...proposal, sequence: ++sequence }
				if (latestLocal.get(addressKey)?.sequence === previousSequence) {
					latestLocal.set(addressKey, {
						address: structuredClone(parsed.address),
						kind,
						sequence: proposal.sequence,
						...(kind === `update`
							? { value: structuredClone(validatedValue) }
							: {}),
					})
				}
				result = await publish(proposal)
				if (disposed) return
			}
			if (result.status === `rejected`) {
				if (result.rejection.code === `stale`)
					sequence = Math.max(sequence, result.rejection.sequence ?? 0)
				problem = result.rejection
				status = `rejected`
				notify()
				throw Object.assign(new Error(result.rejection.reason), {
					rejection: result.rejection,
				})
			}
			if (transient && result.accepted.transient !== true)
				throw new Error(`The authority did not acknowledge a live-only signal.`)
			await enqueue(() => apply(result.accepted))
			if (disposed) return
			if (
				kind === `clear` &&
				result.accepted.sequence >= (latestLocal.get(addressKey)?.sequence ?? 0)
			) {
				latestLocal.delete(addressKey)
			}
			problem = null
			status = `live`
		} finally {
			if (!transient) pendingPresence--
			pending--
			notify()
		}
	}

	const republish = async (): Promise<void> => {
		for (const { address, kind, value } of latestLocal.values()) {
			if (disposed) return
			await send(address, kind, value)
		}
	}
	let renewalInFlight = false
	const renewalTimer =
		renewalMs === undefined
			? null
			: setInterval(() => {
					if (
						disposed ||
						!started ||
						pendingPresence > 0 ||
						renewalInFlight ||
						latestLocal.size === 0
					) {
						return
					}
					renewalInFlight = true
					void republish()
						.catch(() => undefined)
						.finally(() => {
							renewalInFlight = false
						})
				}, renewalMs)
	;(renewalTimer as { unref?: () => void } | null)?.unref?.()

	type SignalController = RealtimeSubmissionController<
		RealtimeRequestIdentity<string>,
		null,
		MosaicDomainPresenceRejection
	>
	type PendingSignal = {
		receipt: SignalController
		address: MosaicDomainMemberAddress
		value: Json.Serializable
		session: string | number | undefined
		cancelled: boolean
		dispatched: boolean
	}
	const waiting = new Map<string, PendingSignal>()
	const sending = new Map<string, PendingSignal>()
	let signalId = 0
	let timer: number | undefined
	const discard = (receipt: SignalController) => {
		receipt.update({
			status: `interrupted`,
			reason: `disposed`,
			recovery: `resnapshot`,
		})
	}
	const drain = (): void => {
		timer = undefined
		for (const [resource, signal] of [...waiting]) {
			if (sending.has(resource) || waiting.get(resource) !== signal) continue
			waiting.delete(resource)
			const { receipt, address, value, session } = signal
			if (disposed) {
				discard(receipt)
				continue
			}
			sending.set(resource, signal)
			receipt.update({ status: `sending` })
			const finished = (): void => {
				sending.delete(resource)
				if (!disposed && waiting.has(resource))
					timer ??= clock.schedule(drain, interval, `mosaic-domain-signals`)
			}
			void send(address, `update`, value, {
				isCurrent: () =>
					!signal.cancelled && session === options.transport.signalSession?.(),
				dispatched() {
					signal.dispatched = true
				},
			}).then(
				() => {
					finished()
					receipt.update({ status: `accepted`, value: null })
				},
				(error: unknown) => {
					finished()
					if (error instanceof Error && `rejection` in error) {
						const rejection = error.rejection as MosaicDomainPresenceRejection
						receipt.update({
							status: `rejected`,
							rejection,
							retryable: rejection.recovery === `retry`,
						})
					} else
						receipt.update({
							status: `interrupted`,
							reason:
								error instanceof SignalDeliveryError
									? `transport-failed`
									: `invalid-response`,
							recovery: `resnapshot`,
						})
				},
			)
		}
	}
	const cancelQueuedSignal = (
		signal: PendingSignal,
		supersededBy: string,
	): void => {
		signal.cancelled = true
		signal.receipt.update({ status: `superseded`, supersededBy })
	}
	const controller: MosaicDomainPresenceClient = {
		signal(address, value) {
			const resource = mosaicDomainMemberAddressKey(address)
			const requestId = `signal:${++signalId}`
			const receipt = createRealtimeSubmission<
				RealtimeRequestIdentity<string>,
				null,
				MosaicDomainPresenceRejection
			>({ requestId, resource, session: options.session }, (error) => {
				options.domain.store.logger.error(
					`🐞`,
					`unknown`,
					options.session,
					`A signal receipt listener threw.`,
					error,
				)
			})
			const old = waiting.get(resource)
			const session = options.transport.signalSession?.()
			if (disposed) discard(receipt)
			else if (options.transport.publishSignal === undefined)
				receipt.update({
					status: `rejected`,
					retryable: false,
					rejection: signalRejection(
						`incompatible-version`,
						`This presence transport does not support live-only signals.`,
						`upgrade`,
					).rejection,
				})
			else if (options.transport.signalSession && session === undefined)
				receipt.update({
					status: `interrupted`,
					reason: `transport-failed`,
					recovery: `resnapshot`,
				})
			else if (!old && waiting.size + sending.size >= maxPending) {
				receipt.update({
					status: `rejected`,
					retryable: false,
					rejection: {
						code: `backpressure`,
						reason: `Signal queue is full.`,
						sequence: null,
						recovery: `discard-update`,
					},
				})
			} else {
				const encoded = encodeRealtimePayload({ address, value }, maxBytes)
				if (encoded === null) {
					receipt.update({
						status: `rejected`,
						retryable: false,
						rejection: {
							code: `invalid-payload`,
							reason: `Invalid signal payload.`,
							sequence: null,
							recovery: `discard-update`,
						},
					})
				} else {
					const captured = JSON.parse(encoded) as {
						address: MosaicDomainMemberAddress
						value: Json.Serializable
					}
					waiting.set(resource, {
						receipt,
						...captured,
						cancelled: false,
						dispatched: false,
						session,
					})
					timer ??= clock.schedule(drain, interval, `mosaic-domain-signals`)
					if (old) cancelQueuedSignal(old, requestId)
				}
			}
			return receipt.receipt
		},
		clear(address) {
			const resource = mosaicDomainMemberAddressKey(address)
			const replacement = `clear:${++signalId}`
			const queued = waiting.get(resource)
			waiting.delete(resource)
			const active = sending.get(resource)
			if (queued) cancelQueuedSignal(queued, replacement)
			if (active && !active.dispatched) cancelQueuedSignal(active, replacement)
			return send(address, `clear`)
		},
		async flush() {
			await queue
		},
		publish: (address, value) => send(address, `update`, value),
		refresh,
		republish,
		get state() {
			return snapshot()
		},
		async start() {
			if (disposed)
				throw new Error(`This Mosaic Domain presence client is disposed.`)
			if (started) return queue
			started = true
			try {
				await refresh()
			} catch (error) {
				started = false
				throw error
			}
		},
		subscribe(listener) {
			listeners.add(listener)
			try {
				listener(snapshot())
			} catch (error) {
				options.domain.store.logger.error(
					`🐞`,
					`unknown`,
					options.session,
					`A Mosaic Domain presence client listener threw.`,
					error,
				)
			}
			return () => listeners.delete(listener)
		},
		[Symbol.dispose]() {
			if (disposed) return
			disposed = true
			if (timer !== undefined) clock.cancel(timer)
			for (const { receipt } of waiting.values()) discard(receipt)
			for (const { receipt } of sending.values()) discard(receipt)
			waiting.clear()
			sending.clear()
			status = `disposed`
			if (renewalTimer !== null) clearInterval(renewalTimer)
			unsubscribe()
			for (const projectionToken of new Set(
				[...projections.values()].map((projection) => projection.token),
			)) {
				disposeFromStore(options.domain.store, projectionToken as never)
			}
			projections.clear()
			entries.clear()
			latestLocal.clear()
			listeners.clear()
		},
	}
	return controller
}
