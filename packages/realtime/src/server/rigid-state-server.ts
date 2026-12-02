import type {
	Clock,
	RealtimeObserver,
	RigidLease,
	RigidProblem,
	RigidSnapshot,
	Socket,
	StandardSchemaV1,
} from "@atom.io/realtime"
import {
	createHydrationSender,
	employSocket,
	encodeRealtimePayload,
	isRigidRecord,
	isRigidRevision,
	observeRealtime,
	REALTIME_HYDRATION_CHUNKS,
	rigidEvents,
	systemClock,
} from "@atom.io/realtime"
import type { WritableToken } from "atom.io"
import type { Json } from "atom.io/foundations/json"
import {
	getFromStore,
	setIntoStore,
	type Store,
	subscribeToState,
} from "atom.io/internal"

export type RigidStateServerOptions<
	Value extends Json.Serializable,
	Identity,
> = {
	readonly store: Store
	readonly token: WritableToken<Value>
	readonly schema: StandardSchemaV1<unknown, Value>
	/** Authorize at subscription, delivery, claim, renewal and write acceptance. */
	readonly authorize: (identity: Identity, access: `read` | `write`) => boolean
	readonly resource?: string
	readonly modelVersion?: number
	readonly chunkBytes?: number
	readonly clock?: Clock
	readonly observe?: RealtimeObserver
	readonly leaseDurationMs?: number
	readonly maxMessageBytes?: number
	readonly maxPendingWrites?: number
	/** A new epoch is required after restart or replacement of the authority. */
	readonly epoch?: string
}
export type RigidStateServer<Identity> = {
	connect(socket: Socket, identity: Identity): () => void
	/** Invoke synchronously when a product permission changes. */
	revalidate(): void
	dispose(): void
}

const authorities = new WeakMap<Store, Set<string>>()

/** Own exactly one server controller for each authoritative resource. */
export function createRigidStateServer<
	Value extends Json.Serializable,
	Identity,
>(
	options: RigidStateServerOptions<Value, Identity>,
): RigidStateServer<Identity> {
	const clock = options.clock ?? systemClock
	const duration = options.leaseDurationMs ?? 10_000
	if (duration > 2_147_483_647)
		throw new Error(`Rigid lease duration is out of range`)
	const maxBytes = options.maxMessageBytes ?? 1_048_576
	const wireBytes = new TextEncoder()
	const maxPending = options.maxPendingWrites ?? 64
	for (const value of [duration, maxBytes, maxPending]) {
		if (!Number.isSafeInteger(value) || value < 1)
			throw new Error(`Rigid limits must be positive safe integers`)
	}
	const resource = options.resource ?? options.token.key
	const modelVersion = options.modelVersion ?? 1
	if (!isRigidRevision(modelVersion))
		throw new Error(`Invalid Rigid model version.`)
	const transfer = createHydrationSender(maxBytes, options.chunkBytes)
	const events = rigidEvents(resource)
	const epoch = options.epoch ?? crypto.randomUUID()
	if (!epoch) throw new Error(`Rigid epoch must not be empty`)
	type Connection = {
		socket: Socket
		identity: Identity
		subscription: string | null
		chunks: boolean
		active: boolean
		revoked: boolean
		delivery: number
		generation: number
		sequence: number
		lease: RigidLease | null
		pending: number
		dispose: () => void
	}
	const owned = authorities.get(options.store) ?? new Set<string>()
	if (owned.has(options.token.key))
		throw new Error(
			`A Rigid authority already exists for this token in this Store`,
		)
	authorities.set(options.store, owned)
	const connections = new Set<Connection>()
	const waiting: Connection[] = []
	let owner: Connection | null = null
	let leaseStartedAt = 0
	let leaseSubscription: string | null = null
	let expiry: number | null = null
	let generation = 0
	let revision = 0
	let disposed = false
	let tail = Promise.resolve()
	const snapshotAt = (
		value: Value,
		nextRevision: number,
	): RigidSnapshot<Value> => ({
		identity: {
			resource,
			modelVersion,
			revision: nextRevision,
			snapshotId: JSON.stringify([epoch, nextRevision]),
		},
		epoch,
		revision: nextRevision,
		value,
	})
	const snapshot = (): RigidSnapshot<Value> =>
		snapshotAt(getFromStore(options.store, options.token), revision)
	const permitted = (
		connection: Connection,
		access: `read` | `write`,
	): boolean => {
		try {
			return connection.active && options.authorize(connection.identity, access)
		} catch {
			return false
		}
	}
	const encodeFrame = (
		connection: Connection,
		message: Record<string, Json.Serializable>,
		delivery = connection.delivery + 1,
	): { frames: Json.Serializable[] } | { reason: string } => {
		const subscription = connection.subscription
		try {
			// Match the ordinary Socket.IO representation before validating frames.
			const encoded = JSON.stringify({
				protocol: 1,
				subscription,
				delivery,
				...message,
			})
			if (wireBytes.encode(encoded).length > maxBytes)
				return { reason: `The resource exceeds the Rigid delivery budget.` }
			const frame = JSON.parse(encoded) as Json.Serializable
			const frames: Json.Serializable[] = []
			if (
				connection.chunks &&
				options.chunkBytes !== undefined &&
				subscription !== null &&
				message[`snapshot`] !== undefined
			) {
				if (
					!transfer(
						frame,
						(part) => {
							frames.push(part)
						},
						{
							correlation: { kind: `rigid`, subscription, delivery },
						},
					)
				)
					return { reason: `The resource exceeds the Rigid transfer budget.` }
			} else frames.push(frame)
			if (
				frames.some(
					(part) =>
						connection.socket.canEncodeEvent?.(events.response, part) === false,
				)
			)
				return {
					reason: `The resource exceeds the transport delivery budget or encoding limits.`,
				}
			return { frames }
		} catch {
			return { reason: `The resource cannot be serialized as JSON.` }
		}
	}
	const send = (
		connection: Connection,
		message: Record<string, Json.Serializable>,
	): boolean => {
		if (!connection.active || connection.subscription === null) return false
		const currentSubscription = connection.subscription
		const currentDelivery = connection.delivery
		const carriesSnapshot = Object.hasOwn(message, `snapshot`)
		const encoded = encodeFrame(connection, message)
		const stillCurrent = (delivery: number): boolean =>
			connection.active &&
			connection.subscription === currentSubscription &&
			connection.delivery === delivery &&
			(!carriesSnapshot || !connection.revoked)
		if (!stillCurrent(currentDelivery)) return false
		if (`reason` in encoded) {
			if (
				message[`kind`] === `state` &&
				!send(connection, { kind: `unavailable`, reason: encoded.reason })
			)
				send(connection, { kind: `unavailable` })
			return false
		}
		const delivery = ++connection.delivery
		const isCurrent = (): boolean =>
			(!carriesSnapshot || permitted(connection, `read`)) &&
			stillCurrent(delivery)
		try {
			if (encoded.frames.length > 1 && connection.socket.emitBatch) {
				if (
					connection.socket.emitBatch(events.response, encoded.frames, isCurrent)
				)
					return true
			} else {
				for (const part of encoded.frames) {
					if (!isCurrent()) return false
					connection.socket.emit(events.response, part)
				}
				return true
			}
		} catch {
			/* Transport send failures are reported with a small control frame when possible. */
		}
		if (
			carriesSnapshot &&
			isCurrent() &&
			!send(connection, { kind: `unavailable` }) &&
			encoded.frames.length > 1
		) {
			const socket = connection.socket
			if (
				socket.emitBatch &&
				`dispose` in socket &&
				typeof socket.dispose === `function`
			) {
				try {
					socket.dispose()
				} catch {
					/* Close failures cannot escape a store notification. */
				} finally {
					connection.dispose()
				}
			}
		}
		return false
	}
	const stateMessage = (
		connection: Connection,
		projection: RigidSnapshot<Value>,
	): Record<string, Json.Serializable> => ({
		kind: `state`,
		status:
			owner === connection
				? `writable`
				: waiting.includes(connection)
					? `waiting`
					: `readonly`,
		lease: connection.lease,
		snapshot: projection,
	})
	const state = (connection: Connection): void => {
		const start = clock.now()
		const subscription = connection.subscription
		const sent = send(connection, stateMessage(connection, snapshot()))
		if (sent)
			observeRealtime(
				options.observe,
				`snapshot`,
				subscription,
				clock.now() - start,
			)
	}
	const removeWaiting = (connection: Connection): void => {
		const index = waiting.indexOf(connection)
		if (index >= 0) waiting.splice(index, 1)
	}
	const scheduleExpiry = (): void => {
		if (expiry !== null) clock.cancel(expiry)
		const current = owner
		if (!current?.lease) return
		expiry = clock.schedule(
			() => {
				expiry = null
				if (owner === current) release(current)
			},
			Math.max(0, current.lease.expiresAt - clock.now()),
			`rigid:lease`,
		)
	}
	const grant = (connection: Connection): void => {
		owner = connection
		leaseStartedAt = clock.now()
		leaseSubscription = connection.subscription
		connection.generation = ++generation
		connection.sequence = 0
		connection.lease = {
			generation,
			expiresAt: clock.now() + duration,
			renewAfterMs: Math.max(1, Math.floor(duration / 3)),
		}
		scheduleExpiry()
		state(connection)
	}
	const release = (connection: Connection): void => {
		removeWaiting(connection)
		if (owner !== connection) return
		const subscription = leaseSubscription
		const durationMs = clock.now() - leaseStartedAt
		owner = null
		connection.lease = null
		leaseSubscription = null
		if (expiry !== null) clock.cancel(expiry)
		expiry = null
		if (permitted(connection, `read`)) state(connection)
		while (!disposed && !owner && waiting.length > 0) {
			const next = waiting.shift()!
			if (!next.subscription) continue
			if (!permitted(next, `read`)) revoke(next)
			else if (!permitted(next, `write`)) state(next)
			else grant(next)
		}
		observeRealtime(options.observe, `lease`, subscription, durationMs)
	}
	const revoke = (connection: Connection): void => {
		if (connection.revoked) return
		connection.revoked = true
		send(connection, { kind: `revoked` })
		release(connection)
	}
	const revalidate = (): void => {
		for (const connection of connections) {
			if (!connection.subscription) continue
			if (!permitted(connection, `read`)) revoke(connection)
			else if (connection.revoked) {
				connection.revoked = false
				state(connection)
			} else if (!permitted(connection, `write`)) {
				release(connection)
				state(connection)
			}
		}
	}
	const stopState = subscribeToState(
		options.store,
		options.token,
		`rigid:${epoch}`,
		() => {
			revision++
			for (const connection of connections) {
				if (!connection.subscription) continue
				if (!permitted(connection, `read`)) revoke(connection)
				else if (!connection.revoked) state(connection)
			}
		},
	)
	owned.add(options.token.key)
	return {
		revalidate,
		connect(socket, identity) {
			if (disposed) throw new Error(`Rigid server is disposed`)
			const connection: Connection = {
				socket,
				identity,
				subscription: null,
				chunks: false,
				active: true,
				revoked: false,
				delivery: 0,
				generation: 0,
				sequence: 0,
				lease: null,
				pending: 0,
				dispose: () => {},
			}
			connections.add(connection)
			const reject = (
				requestId: string,
				code: RigidProblem[`code`],
				reason: string,
			): void => {
				send(connection, {
					kind: `result`,
					requestId,
					status: `rejected`,
					problem: { code, reason },
				})
				if (permitted(connection, `read`)) state(connection)
			}
			const stopRequest = employSocket(
				socket,
				events.request,
				(rawInput: unknown) => {
					const encoded = encodeRealtimePayload(rawInput, maxBytes)
					if (encoded === null) {
						// Read only bounded correlation fields. A malformed value must never reach a schema.
						if (!isRigidRecord(rawInput)) return
						try {
							const read = (key: string): unknown =>
								Object.getOwnPropertyDescriptor(rawInput, key)?.value
							const requestId = read(`requestId`)
							const sequence = read(`sequence`)
							if (
								read(`protocol`) !== 1 ||
								read(`kind`) !== `write` ||
								!connection.subscription ||
								read(`subscription`) !== connection.subscription ||
								typeof requestId !== `string` ||
								!requestId ||
								requestId.length > 256 ||
								!permitted(connection, `read`)
							)
								return
							if (
								owner === connection &&
								connection.lease &&
								connection.lease.expiresAt > clock.now() &&
								read(`generation`) === connection.generation &&
								sequence === connection.sequence + 1
							)
								connection.sequence = sequence
							reject(
								requestId,
								`invalid`,
								`Write exceeds the Rigid payload budget or is not JSON.`,
							)
						} catch {
							/* An unreadable envelope cannot be correlated safely. */
						}
						return
					}
					const input: unknown = JSON.parse(encoded)
					if (
						!isRigidRecord(input) ||
						input[`protocol`] !== 1 ||
						typeof input[`subscription`] !== `string` ||
						input[`subscription`].length > 256
					)
						return
					if (input[`kind`] === `subscribe`) {
						if (connection.subscription !== input[`subscription`])
							release(connection)
						connection.subscription = input[`subscription`]
						connection.chunks = input[`transfer`] === REALTIME_HYDRATION_CHUNKS
						connection.revoked = false
						if (!permitted(connection, `read`)) revoke(connection)
						else state(connection)
						return
					}
					if (
						input[`subscription`] !== connection.subscription ||
						!connection.subscription
					)
						return
					if (input[`kind`] === `unsubscribe`) {
						connection.subscription = null
						release(connection)
						return
					}
					if (!permitted(connection, `read`)) {
						revoke(connection)
						return
					}
					if (connection.revoked) return
					if (input[`kind`] === `release`) {
						release(connection)
						state(connection)
						return
					}
					if (input[`kind`] === `claim`) {
						if (!permitted(connection, `write`)) {
							release(connection)
							state(connection)
							return
						}
						if (!owner) grant(connection)
						else if (owner === connection) state(connection)
						else {
							if (!waiting.includes(connection)) waiting.push(connection)
							state(connection)
						}
						return
					}
					if (input[`kind`] === `renew`) {
						if (input[`generation`] !== connection.generation) return
						if (
							owner === connection &&
							connection.lease &&
							connection.lease.expiresAt > clock.now() &&
							permitted(connection, `write`)
						) {
							connection.lease = {
								...connection.lease,
								expiresAt: clock.now() + duration,
							}
							scheduleExpiry()
							state(connection)
						} else {
							release(connection)
							state(connection)
						}
						return
					}
					if (
						input[`kind`] !== `write` ||
						typeof input[`requestId`] !== `string` ||
						input[`requestId`].length > 256
					)
						return
					const requestId = input[`requestId`]
					const subscription = connection.subscription
					const fence = input[`generation`]
					const sequence = input[`sequence`]
					const current = (): boolean =>
						connection.active &&
						connection.subscription === subscription &&
						owner === connection &&
						connection.lease !== null &&
						fence === connection.generation &&
						connection.lease.expiresAt > clock.now()
					if (!current()) {
						reject(requestId, `lease-lost`, `A live write lease is required.`)
						return
					}
					if (
						!isRigidRevision(sequence) ||
						sequence !== connection.sequence + 1
					) {
						reject(
							requestId,
							`invalid`,
							`Publication sequence is not the next sequence.`,
						)
						if (isRigidRevision(sequence) && sequence > connection.sequence + 1)
							release(connection)
						return
					}
					connection.sequence = sequence
					if (connection.pending >= maxPending) {
						reject(requestId, `unavailable`, `Too many pending writes.`)
						return
					}
					connection.pending++
					tail = tail
						.then(async () => {
							if (!current()) {
								reject(
									requestId,
									`lease-lost`,
									`Write lease was lost before acceptance.`,
								)
								return
							}
							let parsed
							try {
								parsed = await options.schema[`~standard`].validate(
									input[`value`],
								)
							} catch {
								reject(requestId, `invalid`, `Value validation failed.`)
								return
							}
							if (parsed.issues) {
								reject(requestId, `invalid`, `Value validation failed.`)
								return
							}
							if (!current()) {
								reject(
									requestId,
									`lease-lost`,
									`Write lease was lost during validation.`,
								)
								return
							}
							if (
								!permitted(connection, `read`) ||
								!permitted(connection, `write`)
							) {
								reject(
									requestId,
									`unauthorized`,
									`Write permission was revoked.`,
								)
								revalidate()
								return
							}
							if (
								input[`epoch`] !== epoch ||
								!isRigidRevision(input[`revision`]) ||
								input[`revision`] !== revision
							) {
								reject(
									requestId,
									`conflict`,
									`The authoritative version changed. Read the current value before retrying.`,
								)
								return
							}
							const proposed = snapshotAt(parsed.value, revision + 1)
							const frame = encodeFrame(
								connection,
								stateMessage(connection, proposed),
							)
							const accepted = encodeFrame(
								connection,
								{
									kind: `result`,
									requestId,
									status: `accepted`,
									snapshot: proposed,
								},
								connection.delivery + 2,
							)
							const problem = `reason` in frame ? frame : accepted
							if (`reason` in problem) {
								reject(requestId, `invalid`, problem.reason)
								return
							}
							if (!current() || connection.revoked) {
								reject(
									requestId,
									`lease-lost`,
									`Write lease was lost before acceptance.`,
								)
								return
							}
							if (input[`revision`] !== revision) {
								reject(
									requestId,
									`conflict`,
									`The authoritative version changed before acceptance.`,
								)
								return
							}
							setIntoStore(options.store, options.token, parsed.value)
							if (
								connection.subscription !== subscription ||
								connection.revoked ||
								!permitted(connection, `read`)
							)
								return
							send(connection, {
								kind: `result`,
								requestId,
								status: `accepted`,
								snapshot: snapshot(),
							})
						})
						.catch(() => {
							reject(
								requestId,
								`unavailable`,
								`The write could not be completed.`,
							)
						})
						.finally(() => {
							connection.pending--
						})
				},
			)
			const stopDisconnect = employSocket(socket, `disconnect`, () => {
				connection.dispose()
			})
			connection.dispose = () => {
				if (!connection.active) return
				connection.active = false
				connection.subscription = null
				release(connection)
				stopRequest()
				stopDisconnect()
				connections.delete(connection)
			}
			return connection.dispose
		},
		dispose() {
			if (disposed) return
			disposed = true
			owned.delete(options.token.key)
			for (const connection of connections) connection.dispose()
			stopState()
		},
	}
}
