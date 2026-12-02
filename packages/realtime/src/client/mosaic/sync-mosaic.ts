import {
	type AnyMosaicTransceiver,
	MOSAIC_EVENTS,
	MOSAIC_PROTOCOL_VERSION,
	type MosaicAcceptedOperationEnvelope,
	mosaicAtomAddress,
	mosaicAtomAddressKey,
	type MosaicIntent,
	type MosaicJoinEnvelope,
	type MosaicModelIdentifier,
	type MosaicOperation,
	type MosaicOperationEnvelope,
	type MosaicOperationProposal,
	type MosaicPresenceEnvelope,
	type MosaicPresenceProposal,
	type MosaicRejectionEnvelope,
	type MosaicSignal,
	type MosaicSnapshot,
	type MosaicSnapshotEnvelope,
	type MosaicTransceiverConstructor,
	type RealtimeRequestIdentity,
} from "@atom.io/realtime"
import type {
	MutableAtomToken,
	RegularAtomFamilyToken,
	RegularAtomToken,
} from "atom.io"
import type { Json } from "atom.io/foundations/json"
import type { AsJSON, RootStore, SignalFrom } from "atom.io/internal"
import {
	createRegularAtomFamily,
	disposeFromStore,
	getFromStore,
	getJsonTokenFromStore,
	getUpdateToken,
	newest,
	seekInStore,
	setIntoStore,
	subscribeToState,
	withdraw,
} from "atom.io/internal"

import { createRealtimeNonce } from "../../core/realtime-nonce.ts"
import {
	createRealtimeSubmission,
	type RealtimeSubmissionController,
} from "../realtime-submission.ts"
import type {
	MosaicClientClock,
	MosaicClientIdContext,
	MosaicClientIdSource,
	MosaicClientProblem,
	MosaicClientStatus,
	MosaicClientTransport,
	MosaicController,
	MosaicOperationReceipt,
	MosaicSubmitOptions,
	MosaicSyncOptions,
	MosaicSyncState,
} from "./types.ts"

const SYSTEM_TIME: MosaicClientClock = { now: () => Date.now() }

const REJECTION_CODES = new Set([
	`atom-unavailable`,
	`capacity-exceeded`,
	`incompatible-version`,
	`invalid-model-operation`,
	`invalid-payload`,
	`missing-dependency`,
	`operation-id-collision`,
	`stale-history`,
	`unauthorized`,
])

const RECOVERIES = new Set([
	`discard-operation`,
	`none`,
	`resnapshot`,
	`retry`,
	`upgrade`,
])

const SYNC_STATE_FAMILY_KEY = `🔶mosaic:sync-state`

type CompanionKey = string

type ModelProposal<T extends AnyMosaicTransceiver> = MosaicOperationProposal<
	MosaicOperation<T>
>

const defaultIdSource: MosaicClientIdSource = ({
	actor,
	kind,
	now,
	sequence,
	session,
}: MosaicClientIdContext): string => {
	if (kind === `session`) return `${actor}:session:${createRealtimeNonce()}`
	const time = Math.max(0, Math.floor(now)).toString(36).padStart(10, `0`)
	const counter = sequence.toString(36).padStart(8, `0`)
	return `${session}:${kind}:${time}:${counter}`
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === `object` && value !== null && !Array.isArray(value)

const canonicalizeJson = (
	value: unknown,
	ancestors = new Set<object>(),
): string | undefined => {
	if (value === null) return `null`
	if (typeof value === `boolean`) return value ? `true` : `false`
	if (typeof value === `number`) {
		return Number.isFinite(value) ? JSON.stringify(value) : undefined
	}
	if (typeof value === `string`) return JSON.stringify(value)
	if (typeof value !== `object` || ancestors.has(value)) return undefined

	ancestors.add(value)
	if (Array.isArray(value)) {
		const entries = value.map((entry) => canonicalizeJson(entry, ancestors))
		ancestors.delete(value)
		return entries.some((entry) => entry === undefined)
			? undefined
			: `[${entries.join(`,`)}]`
	}
	if (Object.prototype.toString.call(value) !== `[object Object]`) {
		ancestors.delete(value)
		return undefined
	}
	const keys = Object.keys(value).sort()
	const entries = keys.map((key) => {
		const entry = canonicalizeJson(
			(value as Record<string, unknown>)[key],
			ancestors,
		)
		return entry === undefined ? undefined : `${JSON.stringify(key)}:${entry}`
	})
	ancestors.delete(value)
	return entries.some((entry) => entry === undefined)
		? undefined
		: `{${entries.join(`,`)}}`
}

const isModelIdentifier = (value: unknown): value is MosaicModelIdentifier =>
	isRecord(value) &&
	typeof value[`key`] === `string` &&
	value[`key`].length > 0 &&
	Number.isSafeInteger(value[`version`]) &&
	(value[`version`] as number) >= 1 &&
	(!Object.hasOwn(value, `configuration`) ||
		canonicalizeJson(value[`configuration`]) !== undefined)

const matchesModelIdentifier = (
	actual: unknown,
	expected: MosaicModelIdentifier,
): boolean => {
	if (
		!isModelIdentifier(actual) ||
		actual[`key`] !== expected.key ||
		actual[`version`] !== expected.version
	) {
		return false
	}
	const actualHasConfiguration = Object.hasOwn(actual, `configuration`)
	const expectedHasConfiguration = Object.hasOwn(expected, `configuration`)
	if (actualHasConfiguration !== expectedHasConfiguration) return false
	if (!actualHasConfiguration) return true
	const actualConfiguration = canonicalizeJson(actual[`configuration`])
	return (
		actualConfiguration !== undefined &&
		actualConfiguration === canonicalizeJson(expected.configuration)
	)
}

const presenceKey = (actor: string, session: string): string =>
	`${actor}\u0000${session}`

function companionFamily<T>(
	store: RootStore,
	key: string,
	defaultValue: T,
): RegularAtomFamilyToken<T, CompanionKey> {
	const existing = store.families.get(key)
	if (existing !== undefined) {
		if (existing.type !== `atom_family`) {
			throw new Error(`Mosaic companion key \"${key}\" is already in use`)
		}
		return { key, type: `atom_family` }
	}
	return createRegularAtomFamily<T, CompanionKey, never>(store, {
		key,
		default: defaultValue,
	})
}

function companionAtom<T>(
	store: RootStore,
	family: RegularAtomFamilyToken<T, CompanionKey>,
	key: CompanionKey,
): RegularAtomToken<T> {
	const existing = seekInStore(store, family, key)
	if (existing !== undefined) return existing
	return withdraw(store, family).create(key)
}

function createSyncStateAtom<
	T extends AnyMosaicTransceiver,
	Presence extends Json.Serializable,
>(
	store: RootStore,
	key: CompanionKey,
): RegularAtomToken<MosaicSyncState<T, Presence>> {
	return companionAtom(
		store,
		companionFamily(store, SYNC_STATE_FAMILY_KEY, {
			pending: [],
			presence: [],
			problem: null,
			revision: 0,
			status: `offline`,
		}),
		key,
	)
}

class StoreBoundMosaicController<
	T extends AnyMosaicTransceiver,
	Presence extends Json.Serializable,
> implements MosaicController<T, Presence> {
	public readonly actor: string
	public readonly address: ReturnType<typeof mosaicAtomAddress>
	public readonly atom: MutableAtomToken<T>
	public readonly session: string
	public readonly store: RootStore
	public readonly syncState: RegularAtomToken<MosaicSyncState<T, Presence>>
	public transport: MosaicClientTransport | undefined

	readonly #receipts = new Map<
		string,
		RealtimeSubmissionController<
			RealtimeRequestIdentity<string>,
			null,
			MosaicClientProblem<T>
		>
	>()
	readonly #clock: MosaicClientClock
	readonly #clockIdentity: MosaicSyncOptions[`clock`]
	readonly #TransceiverClass: MosaicTransceiverConstructor<T>
	readonly #idSource: MosaicClientIdSource
	readonly #idSourceIdentity: MosaicSyncOptions[`idSource`]
	readonly #issuedIds = new Set<string>()
	readonly #key: string
	readonly #presence = new Map<string, MosaicPresenceEnvelope<Presence>>()
	readonly #speculativeHeads = new WeakMap<object, Set<string>>()
	readonly #stopAtomDisposal: () => void
	readonly #stopLocalSignals: () => void
	#acceptedIds = new Set<string>()
	#confirmedHeads = new Set<string>()
	#confirmedSnapshot: MosaicSnapshot<T>
	#disposeTransport: (() => void) | null = null
	#disposed = false
	#hydrated = false
	#idSequence = 0
	#lastIdTime = 0
	#online = false
	#pending: ModelProposal<T>[] = []
	#problem: MosaicClientProblem<T> | null = null
	#revision = 0
	#sent = new Set<string>()
	#status: MosaicClientStatus = `offline`
	#suppressLocalSignals = false

	public constructor(
		store: RootStore,
		token: MutableAtomToken<T>,
		options: MosaicSyncOptions & { readonly session: string },
		key: string,
	) {
		this.store = store
		this.#key = key
		this.actor = options.actor
		this.address = mosaicAtomAddress(token)
		this.atom = token
		this.#clockIdentity = options.clock
		this.#clock =
			typeof options.clock === `function`
				? { now: options.clock }
				: (options.clock ?? SYSTEM_TIME)
		this.#TransceiverClass = withdraw(store, token)
			.class as MosaicTransceiverConstructor<T>
		if (
			this.#TransceiverClass.timelinePolicy !== `append-only` ||
			!isModelIdentifier(this.#TransceiverClass.mosaic)
		) {
			throw new Error(
				`Mutable atom \"${token.key}\" does not contain a Mosaic transceiver`,
			)
		}
		this.#idSourceIdentity = options.idSource
		this.#idSource = options.idSource ?? defaultIdSource
		this.session = options.session
		this.#issuedIds.add(this.session)
		this.syncState = createSyncStateAtom<T, Presence>(
			store,
			`${mosaicAtomAddressKey(this.address)}\u0000${this.session}`,
		)
		this.transport = options.transport
		this.#confirmedSnapshot = structuredClone(
			getFromStore(store, getJsonTokenFromStore(store, token)),
		) as MosaicSnapshot<T>
		this.#stopLocalSignals = subscribeToState(
			store,
			getUpdateToken(token),
			`${key}:outbox`,
			({ newValue }) => {
				if (!this.#suppressLocalSignals) this.#captureLocalSignal(newValue)
			},
		)
		this.#stopAtomDisposal = store.on.atomDisposal.subscribe(
			`${key}:atom-disposal`,
			(disposed) => {
				if (disposed.key === token.key) this.dispose()
			},
		)
		if (options.transport !== undefined) this.connect(options.transport)
	}

	public hasConfiguration(
		options: MosaicSyncOptions & { readonly session: string },
	): boolean {
		return (
			this.actor === options.actor &&
			this.session === options.session &&
			this.transport === options.transport &&
			this.#clockIdentity === options.clock &&
			this.#idSourceIdentity === options.idSource
		)
	}

	public [Symbol.dispose](): void {
		this.dispose()
	}

	public change(
		intent: MosaicIntent<T>,
		options: MosaicSubmitOptions = {},
	): MosaicSignal<T> | null {
		if (this.#disposed || this.#status === `rejected`) return null
		const id = this.#nextId(`operation`)
		let signal: MosaicSignal<T> | null = null
		// A running transaction owns a child Store and a cloned transceiver. Using
		// the newest Store keeps speculative signals isolated until tracker replay
		// commits them into the root Store.
		const target = newest(this.store)
		const visibleHeads =
			target === this.store
				? this.#visibleHeads()
				: (this.#speculativeHeads.get(target) ?? this.#visibleHeads())
		setIntoStore(target, this.atom, (transceiver) => {
			signal = transceiver.change(intent, {
				actor: this.actor,
				dependencies: [...visibleHeads].sort(),
				group: options.group ?? null,
				id,
				now: this.#clock.now(),
				revision: null,
				session: this.session,
			})
			return transceiver
		})
		const emitted = signal as MosaicSignal<T> | null
		if (emitted !== null && target !== this.store) {
			const nextHeads = new Set(visibleHeads)
			for (const dependency of emitted.dependencies) nextHeads.delete(dependency)
			nextHeads.add(emitted.id)
			this.#speculativeHeads.set(target, nextHeads)
		}
		return emitted
	}

	public operationReceipt(id: string): MosaicOperationReceipt<T> | null {
		const existing = this.#receipts.get(id)
		if (existing) return existing.receipt
		if (!this.#issuedIds.has(id) || this.#disposed) return null
		const receipt = createRealtimeSubmission<
			RealtimeRequestIdentity<string>,
			null,
			MosaicClientProblem<T>
		>({ requestId: id, resource: this.#key, session: this.session }, (error) => {
			this.store.logger.error(
				`🐞`,
				`transaction`,
				this.session,
				`A Mosaic operation receipt listener threw.`,
				error,
			)
		})
		if (this.#acceptedIds.has(id))
			receipt.update({ status: `accepted`, value: null })
		else if (this.#problem?.discarded.some((op) => op.id === id))
			receipt.update({
				status: `rejected`,
				rejection: this.#problem,
				retryable: false,
			})
		else if (this.#pending.some((op) => op.id === id)) {
			this.#receipts.set(id, receipt)
			receipt.update({
				status: !this.#online
					? `offline`
					: this.#sent.has(id)
						? `sending`
						: `queued`,
			})
		} else return null
		return receipt.receipt
	}

	public clearProblem(): void {
		if (this.#problem === null) return
		this.#problem = null
		this.#publishState()
	}

	public connect(transport: MosaicClientTransport): () => void {
		if (this.#disposed) throw new Error(`Cannot connect a disposed Mosaic`)
		this.#disposeTransport?.()
		this.transport = transport

		const onConnect = (): void => {
			this.#online = true
			this.#join(this.#status === `recovering` ? `recovering` : `syncing`)
		}
		const onDisconnect = (): void => {
			this.#online = false
			this.#hydrated = false
			this.#sent.clear()
			this.#presence.clear()
			this.#status = `offline`
			this.#publishState()
		}
		const onSnapshot = (...args: Json.Serializable[]): void => {
			this.#receiveSnapshot(args[0])
		}
		const onOperation = (...args: Json.Serializable[]): void => {
			this.#receiveOperation(args[0])
		}
		const onPresence = (...args: Json.Serializable[]): void => {
			this.#receivePresence(args[0])
		}
		const onRejection = (...args: Json.Serializable[]): void => {
			this.#receiveRejection(args[0])
		}

		transport.on(`connect`, onConnect)
		transport.on(`disconnect`, onDisconnect)
		transport.on(MOSAIC_EVENTS.snapshot, onSnapshot)
		transport.on(MOSAIC_EVENTS.operation, onOperation)
		transport.on(MOSAIC_EVENTS.presence, onPresence)
		transport.on(MOSAIC_EVENTS.rejection, onRejection)

		let active = true
		const dispose = (): void => {
			if (!active) return
			active = false
			this.publishPresence(null)
			transport.off(`connect`, onConnect)
			transport.off(`disconnect`, onDisconnect)
			transport.off(MOSAIC_EVENTS.snapshot, onSnapshot)
			transport.off(MOSAIC_EVENTS.operation, onOperation)
			transport.off(MOSAIC_EVENTS.presence, onPresence)
			transport.off(MOSAIC_EVENTS.rejection, onRejection)
			if (this.transport === transport) {
				this.transport = undefined
				this.#online = false
				this.#hydrated = false
				this.#sent.clear()
				this.#presence.clear()
				this.#status = `offline`
				this.#publishState()
			}
			if (this.#disposeTransport === dispose) this.#disposeTransport = null
		}
		this.#disposeTransport = dispose

		if (transport.connected !== false) onConnect()
		return dispose
	}

	public createGroupId(): string {
		return this.#nextId(`group`)
	}

	public dispose(): void {
		if (this.#disposed) return
		this.#disposed = true
		for (const receipt of this.#receipts.values())
			receipt.update({
				status: `interrupted`,
				reason: `disposed`,
				recovery: `resnapshot`,
			})
		this.#receipts.clear()
		this.#disposeTransport?.()
		this.#stopLocalSignals()
		this.#stopAtomDisposal()
		if (this.store.miscResources.get(this.#key) === this) {
			this.store.miscResources.delete(this.#key)
		}
		disposeFromStore(this.store, this.syncState)
	}

	public publishPresence(presence: Presence | null): void {
		if (!this.#online || !this.#hydrated || this.transport === undefined) return
		const proposal: MosaicPresenceProposal<Presence | null> = {
			atom: this.address,
			presence,
			protocolVersion: MOSAIC_PROTOCOL_VERSION,
			session: this.session,
		}
		this.#applyPresence({ ...proposal, actor: this.actor })
		this.transport.emit(MOSAIC_EVENTS.presence, proposal)
	}

	public retryPending(): void {
		this.#sent.clear()
		this.#flush()
	}

	public synchronize(): void {
		if (this.#online) this.#join(`syncing`)
	}

	#applyPresence(envelope: MosaicPresenceEnvelope<Presence | null>): void {
		const key = presenceKey(envelope.actor, envelope.session)
		if (envelope.presence === null) this.#presence.delete(key)
		else {
			this.#presence.set(key, envelope as MosaicPresenceEnvelope<Presence>)
		}
		this.#publishState()
	}

	#captureLocalSignal(signal: MosaicSignal<T>): void {
		if (
			signal.actor !== this.actor ||
			signal.session !== this.session ||
			signal.revision !== null
		) {
			this.#protocolProblem(
				`A local Mosaic signal had foreign or authoritative metadata.`,
				false,
			)
			return
		}
		if (this.#pending.some(({ id }) => id === signal.id)) return
		this.#issuedIds.add(signal.id)
		this.#pending.push({
			atom: this.address,
			dependencies: signal.dependencies,
			group: signal.group,
			id: signal.id,
			model: this.#TransceiverClass.mosaic,
			operation: signal.operation,
			protocolVersion: MOSAIC_PROTOCOL_VERSION,
			session: signal.session,
		})
		this.#publishState()
		this.#flush()
	}

	#flush(): void {
		if (!this.#online || !this.#hydrated || this.transport === undefined) return
		for (const envelope of this.#pending) {
			if (!this.#online || this.#disposed) break
			if (this.#sent.has(envelope.id)) continue
			this.#sent.add(envelope.id)
			try {
				this.transport.emit(MOSAIC_EVENTS.operation, envelope)
			} catch (error) {
				this.#sent.delete(envelope.id)
				throw error
			}
			this.#receipts.get(envelope.id)?.update({ status: `sending` })
		}
	}

	#isForAtom(envelope: Record<string, unknown>): boolean {
		if (!isRecord(envelope[`atom`])) return false
		try {
			return (
				mosaicAtomAddressKey(
					envelope[`atom`] as unknown as ReturnType<typeof mosaicAtomAddress>,
				) === mosaicAtomAddressKey(this.address)
			)
		} catch {
			return false
		}
	}

	#join(status: `recovering` | `syncing`): void {
		if (!this.#online || this.transport === undefined) return
		this.#hydrated = false
		this.#sent.clear()
		this.#status = status
		this.#publishState()
		const request: MosaicJoinEnvelope = {
			atom: this.address,
			knownRevision: this.#revision,
			model: this.#TransceiverClass.mosaic,
			pendingOperationIds: this.#pending.map(({ id }) => id),
			protocolVersion: MOSAIC_PROTOCOL_VERSION,
			session: this.session,
		}
		this.transport.emit(MOSAIC_EVENTS.join, request)
	}

	#matches(envelope: MosaicOperationEnvelope): boolean {
		return (
			this.#matchesAtom(envelope) &&
			typeof envelope.actor === `string` &&
			envelope.actor.length > 0 &&
			Array.isArray(envelope.dependencies) &&
			envelope.dependencies.every((id) => typeof id === `string`) &&
			(envelope.group === null || typeof envelope.group === `string`) &&
			typeof envelope.id === `string` &&
			envelope.id.length > 0 &&
			typeof envelope.session === `string` &&
			envelope.session.length > 0 &&
			isModelIdentifier(envelope.model)
		)
	}

	#matchesAtom(envelope: Record<string, unknown>): boolean {
		return (
			envelope[`protocolVersion`] === MOSAIC_PROTOCOL_VERSION &&
			this.#isForAtom(envelope)
		)
	}

	#nextId(kind: `group` | `operation`): string {
		this.#lastIdTime = Math.max(this.#lastIdTime, this.#clock.now())
		const id = this.#idSource({
			actor: this.actor,
			kind,
			now: this.#lastIdTime,
			sequence: this.#idSequence++,
			session: this.session,
		})
		if (id.length === 0) throw new Error(`Mosaic ${kind} ID cannot be empty`)
		if (this.#issuedIds.has(id)) {
			throw new Error(`Mosaic ${kind} ID \"${id}\" was already issued`)
		}
		this.#issuedIds.add(id)
		return id
	}

	#protocolProblem(reason: string, recover: boolean, reproject = true): void {
		const discarded = reproject
			? this.#quarantinePending()
			: this.#discardPending()
		this.#problem = { discarded, kind: `protocol`, reason }
		if (recover && this.#online) this.#join(`recovering`)
		else {
			this.#hydrated = false
			this.#status = `rejected`
			this.#publishState()
		}
	}

	#upgradeProblem(reason: string): void {
		const discarded = this.#quarantinePending()
		this.#problem = {
			code: `incompatible-version`,
			discarded,
			kind: `rejection`,
			operationId: null,
			reason,
			recovery: `upgrade`,
		}
		this.#hydrated = false
		this.#status = `rejected`
		this.#publishState()
	}

	#publishState(): void {
		if (this.#disposed) return
		for (const [id, receipt] of this.#receipts) {
			if (this.#acceptedIds.has(id)) {
				this.#receipts.delete(id)
				receipt.update({ status: `accepted`, value: null })
			} else if (
				this.#problem?.discarded.some((operation) => operation.id === id)
			) {
				this.#receipts.delete(id)
				receipt.update({
					status: `rejected`,
					rejection: this.#problem,
					retryable: false,
				})
			} else {
				const status = !this.#online
					? `offline`
					: this.#sent.has(id)
						? `sending`
						: `queued`
				if (receipt.receipt.state.status !== status) receipt.update({ status })
			}
		}
		setIntoStore(this.store, this.syncState, {
			pending: this.#pending.map(({ id }) => id),
			presence: [...this.#presence.values()].sort(
				(left, right) =>
					left.actor.localeCompare(right.actor) ||
					left.session.localeCompare(right.session),
			),
			problem: this.#problem,
			revision: this.#revision,
			status: this.#status,
		})
	}

	#quarantineOperationAndDependents(
		operationId: string,
	): readonly ModelProposal<T>[] {
		const discardedIds = new Set([operationId])
		let changed = true
		while (changed) {
			changed = false
			for (const operation of this.#pending) {
				if (
					!discardedIds.has(operation.id) &&
					operation.dependencies.some((id) => discardedIds.has(id))
				) {
					discardedIds.add(operation.id)
					changed = true
				}
			}
		}
		const discarded = this.#pending.filter(({ id }) => discardedIds.has(id))
		this.#pending = this.#pending.filter(({ id }) => !discardedIds.has(id))
		for (const id of discardedIds) this.#sent.delete(id)
		this.#reproject()
		return discarded
	}

	#quarantinePending(): readonly ModelProposal<T>[] {
		const discarded = this.#discardPending()
		this.#reproject()
		return discarded
	}

	#discardPending(): readonly ModelProposal<T>[] {
		const discarded = this.#pending
		this.#pending = []
		this.#sent.clear()
		return discarded
	}

	#receiveOperation(value: Json.Serializable | undefined): void {
		if (!isRecord(value) || !isRecord(value[`operation`])) {
			this.#protocolProblem(`Received a malformed accepted operation.`, true)
			return
		}
		if (!this.#isForAtom(value[`operation`])) return
		const accepted = value as unknown as MosaicAcceptedOperationEnvelope<
			MosaicOperation<T>
		>
		if (!this.#matches(accepted.operation)) return
		if (
			!matchesModelIdentifier(
				accepted.operation.model,
				this.#TransceiverClass.mosaic,
			)
		) {
			this.#upgradeProblem(
				`The accepted Mosaic operation uses a different model configuration.`,
			)
			return
		}
		if (!Number.isSafeInteger(accepted.revision) || accepted.revision < 1) {
			this.#protocolProblem(`Received an invalid stream revision.`, true)
			return
		}

		if (accepted.revision <= this.#revision) {
			if (this.#acceptedIds.has(accepted.operation.id)) {
				this.#removePending(accepted.operation.id)
			}
			return
		}
		if (accepted.revision !== this.#revision + 1) {
			this.#join(`recovering`)
			return
		}
		if (this.#acceptedIds.has(accepted.operation.id)) {
			this.#protocolProblem(
				`Operation ${accepted.operation.id} was assigned more than one revision.`,
				true,
			)
			return
		}

		try {
			const confirmed = this.#TransceiverClass.fromJSON(
				this.#confirmedSnapshot as unknown as AsJSON<T>,
			)
			const result: unknown = confirmed.do({
				actor: accepted.operation.actor,
				dependencies: accepted.operation.dependencies,
				group: accepted.operation.group,
				id: accepted.operation.id,
				operation: accepted.operation.operation,
				revision: accepted.revision,
				session: accepted.operation.session,
			})
			if (result !== null) {
				throw new Error(`Mosaic transceiver did not apply atomically`)
			}
			this.#confirmedSnapshot = confirmed.toJSON() as MosaicSnapshot<T>
		} catch (error) {
			this.#protocolProblem(
				`An accepted operation could not be applied: ${String(error)}`,
				true,
			)
			return
		}
		this.#revision = accepted.revision
		this.#acceptedIds.add(accepted.operation.id)
		for (const dependency of accepted.operation.dependencies) {
			this.#confirmedHeads.delete(dependency)
		}
		this.#confirmedHeads.add(accepted.operation.id)
		this.#pending = this.#pending.filter(
			(operation) => operation.id !== accepted.operation.id,
		)
		this.#sent.delete(accepted.operation.id)
		if (!this.#reproject()) return
		this.#status = `live`
		this.#publishState()
		this.#flush()
	}

	#receivePresence(value: Json.Serializable | undefined): void {
		if (!isRecord(value) || !this.#isForAtom(value)) return
		if (
			!this.#matchesAtom(value) ||
			typeof value[`actor`] !== `string` ||
			typeof value[`session`] !== `string` ||
			!(`presence` in value)
		) {
			return
		}
		this.#applyPresence(
			value as unknown as MosaicPresenceEnvelope<Presence | null>,
		)
	}

	#receiveRejection(value: Json.Serializable | undefined): void {
		if (!isRecord(value)) {
			this.#protocolProblem(`Received a malformed rejection.`, false)
			return
		}
		if (!this.#isForAtom(value)) return
		if (
			typeof value[`session`] === `string` &&
			value[`session`] !== this.session
		) {
			return
		}
		if (
			!this.#matchesAtom(value) ||
			typeof value[`session`] !== `string` ||
			(value[`operationId`] !== null &&
				typeof value[`operationId`] !== `string`) ||
			typeof value[`code`] !== `string` ||
			!REJECTION_CODES.has(value[`code`]) ||
			typeof value[`reason`] !== `string` ||
			typeof value[`recovery`] !== `string` ||
			!RECOVERIES.has(value[`recovery`])
		) {
			this.#protocolProblem(`Received a malformed rejection.`, false)
			return
		}
		const rejection = value as unknown as MosaicRejectionEnvelope
		if (
			rejection.operationId !== null &&
			!this.#pending.some(({ id }) => id === rejection.operationId)
		) {
			return
		}
		let discarded: readonly ModelProposal<T>[] = []
		if (
			rejection.recovery === `retry` ||
			(rejection.recovery === `resnapshot` && rejection.code !== `stale-history`)
		) {
			if (rejection.operationId !== null) {
				this.#sent.delete(rejection.operationId)
			}
		} else if (rejection.operationId !== null) {
			discarded = this.#quarantineOperationAndDependents(rejection.operationId)
		} else discarded = this.#quarantinePending()
		this.#problem = {
			code: rejection.code,
			discarded,
			kind: `rejection`,
			operationId: rejection.operationId,
			reason: rejection.reason,
			recovery: rejection.recovery,
		}
		if (rejection.recovery === `none` || rejection.recovery === `upgrade`) {
			this.#hydrated = false
			this.#status = `rejected`
			this.#publishState()
			return
		}
		if (rejection.recovery === `resnapshot`) this.#join(`recovering`)
		else {
			this.#status = `live`
			this.#publishState()
		}
	}

	#receiveSnapshot(value: Json.Serializable | undefined): void {
		if (!isRecord(value)) {
			this.#protocolProblem(`Received a malformed Mosaic snapshot.`, false)
			return
		}
		if (!this.#isForAtom(value)) return
		if (
			typeof value[`session`] === `string` &&
			value[`session`] !== this.session
		) {
			return
		}
		if (
			!this.#matchesAtom(value) ||
			typeof value[`session`] !== `string` ||
			!isModelIdentifier(value[`model`]) ||
			!Array.isArray(value[`acceptedPendingOperationIds`]) ||
			!value[`acceptedPendingOperationIds`].every(
				(id) => typeof id === `string`,
			) ||
			!Array.isArray(value[`headOperationIds`]) ||
			!value[`headOperationIds`].every(
				(id) => typeof id === `string` && id.length > 0,
			) ||
			new Set(value[`headOperationIds`]).size !==
				value[`headOperationIds`].length ||
			!Number.isSafeInteger(value[`revision`]) ||
			(value[`revision`] as number) < 0 ||
			!(`snapshot` in value)
		) {
			this.#protocolProblem(`Received a malformed Mosaic snapshot.`, false)
			return
		}
		if (!matchesModelIdentifier(value[`model`], this.#TransceiverClass.mosaic)) {
			this.#upgradeProblem(
				`The Mosaic snapshot uses a different model configuration.`,
			)
			return
		}
		const envelope = value as unknown as MosaicSnapshotEnvelope<
			MosaicSnapshot<T>
		>
		if (envelope.revision < this.#revision) return
		try {
			const confirmed = this.#TransceiverClass.fromJSON(
				envelope.snapshot as unknown as AsJSON<T>,
			)
			this.#confirmedSnapshot = confirmed.toJSON() as MosaicSnapshot<T>
		} catch (error) {
			this.#protocolProblem(
				`The Mosaic snapshot could not be hydrated: ${String(error)}`,
				false,
			)
			return
		}

		this.#revision = envelope.revision
		this.#acceptedIds = new Set(envelope.acceptedPendingOperationIds)
		this.#confirmedHeads = new Set(envelope.headOperationIds)
		this.#pending = this.#pending.filter(
			(operation) => !this.#acceptedIds.has(operation.id),
		)
		this.#sent.clear()
		if (!this.#reproject()) return
		this.#hydrated = true
		this.#status = `live`
		this.#publishState()
		this.#flush()
	}

	#removePending(id: string): void {
		this.#pending = this.#pending.filter((operation) => operation.id !== id)
		this.#sent.delete(id)
		this.#reproject()
	}

	#reproject(): boolean {
		this.#suppressLocalSignals = true
		try {
			setIntoStore(
				this.store,
				getJsonTokenFromStore(this.store, this.atom),
				structuredClone(this.#confirmedSnapshot) as unknown as AsJSON<T>,
			)
			const updateToken = getUpdateToken(this.atom)
			for (const pending of this.#pending) {
				setIntoStore(this.store, updateToken, {
					actor: this.actor,
					dependencies: pending.dependencies,
					group: pending.group,
					id: pending.id,
					operation: pending.operation,
					revision: null,
					session: pending.session,
				} as unknown as SignalFrom<T>)
			}
			return true
		} catch (error) {
			this.#protocolProblem(
				`A pending operation could not be rebased: ${String(error)}`,
				true,
				false,
			)
			return false
		} finally {
			this.#suppressLocalSignals = false
		}
	}

	#visibleHeads(): Set<string> {
		const heads = new Set(this.#confirmedHeads)
		for (const pending of this.#pending) {
			for (const dependency of pending.dependencies) heads.delete(dependency)
			heads.add(pending.id)
		}
		return heads
	}
}

/**
 * Synchronize an ordinary Mosaic mutable atom in one Store. Equivalent callers
 * share the Store-owned replica for this atom address and session.
 */
export function syncMosaic<
	T extends AnyMosaicTransceiver,
	Presence extends Json.Serializable = Json.Serializable,
>(
	store: RootStore,
	token: MutableAtomToken<T>,
	options: MosaicSyncOptions,
): MosaicController<T, Presence> {
	if (options.actor.length === 0) throw new Error(`Mosaic actor cannot be empty`)
	const session =
		options.session ??
		(options.idSource ?? defaultIdSource)({
			actor: options.actor,
			kind: `session`,
			now:
				typeof options.clock === `function`
					? options.clock()
					: (options.clock ?? SYSTEM_TIME).now(),
			sequence: 0,
			session: null,
		})
	if (session.length === 0) throw new Error(`Mosaic session cannot be empty`)

	getFromStore(store, token)
	const key = `mosaic:${mosaicAtomAddressKey(mosaicAtomAddress(token))}:${session}`
	const configuration = { ...options, session }
	const existing = store.miscResources.get(key)
	if (existing !== undefined) {
		if (
			existing instanceof StoreBoundMosaicController &&
			existing.hasConfiguration(configuration)
		) {
			return existing as MosaicController<T, Presence>
		}
		throw new Error(
			`Mosaic atom \"${token.key}\" already has a different configuration for session \"${session}\" in Store \"${store.config.name}\"`,
		)
	}

	const controller = new StoreBoundMosaicController<T, Presence>(
		store,
		token,
		configuration,
		key,
	)
	store.miscResources.set(key, controller)
	return controller
}
