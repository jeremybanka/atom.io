import type {
	Clock,
	RealtimeCommand,
	RealtimeCommandIdentity,
	RealtimeCommandRejection,
	RealtimeCommandRequest,
	RealtimeCommandResult,
} from "@atom.io/realtime"
import { encodeRealtimePayload, systemClock } from "@atom.io/realtime"
import type { Json } from "atom.io/foundations/json"

export type RealtimeCommandContext = {
	readonly actor: string
	readonly session: string
	readonly signal?: AbortSignal
}
export type RealtimeCommandHandler = {
	readonly definition: RealtimeCommand<any, any>
	authorize(
		context: RealtimeCommandContext,
		parameters: any,
	): boolean | Promise<boolean>
	execute(
		context: RealtimeCommandContext,
		parameters: any,
	): Json.Serializable | Promise<Json.Serializable>
}
export function realtimeCommandHandler<
	P extends Json.Serializable,
	V extends Json.Serializable,
>(
	definition: RealtimeCommand<P, V>,
	handler: {
		authorize(
			context: RealtimeCommandContext,
			parameters: P,
		): boolean | Promise<boolean>
		execute(context: RealtimeCommandContext, parameters: P): V | Promise<V>
	},
): RealtimeCommandHandler {
	return { definition, ...handler }
}
export type RealtimeCommandServerOptions = {
	readonly handlers: readonly RealtimeCommandHandler[]
	readonly maxRequests?: number
	readonly maxRequestsPerActor?: number
	readonly receiptRetentionMs?: number
	readonly clock?: Clock
	readonly maxPending?: number
	readonly maxPayloadBytes?: number
	readonly duplicate?: `replay` | `reject`
	readonly onError?: (error: unknown) => void
}
export type RealtimeCommandServer = {
	/** Context must come from authenticated transport state, never a request body. */
	handle(
		context: RealtimeCommandContext,
		request: unknown,
	): Promise<RealtimeCommandResult>
	dispose(): void
}

function canonicalParameters(value: Json.Serializable): Json.Serializable {
	if (Array.isArray(value)) return value.map(canonicalParameters)
	if (typeof value !== `object` || value === null) return value
	return Object.fromEntries(
		Object.entries(value)
			.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
			.map(([key, field]) => [key, canonicalParameters(field)]),
	)
}

/** Bounded process-local idempotency. Persist application effects and receipts together for crash-safe execution. */
export function createRealtimeCommandServer(
	options: RealtimeCommandServerOptions,
): RealtimeCommandServer {
	const maxRequests = options.maxRequests ?? 1_024
	const maxPerActor = options.maxRequestsPerActor ?? Math.ceil(maxRequests / 2)
	const retention = options.receiptRetentionMs ?? 300_000
	const clock = options.clock ?? systemClock
	const maxPending = options.maxPending ?? 64
	const maxBytes = options.maxPayloadBytes ?? 65_536
	for (const limit of [
		maxRequests,
		maxPerActor,
		retention,
		maxPending,
		maxBytes,
	]) {
		if (!Number.isSafeInteger(limit) || limit < 1)
			throw new Error(`Command limits must be positive safe integers.`)
	}
	const handlers = new Map<string, RealtimeCommandHandler>()
	for (const handler of options.handlers) {
		if (handlers.has(handler.definition.name))
			throw new Error(`Duplicate command definition.`)
		handlers.set(handler.definition.name, handler)
	}
	const receipts = new Map<
		string,
		{
			actor: string
			fingerprint: string
			result: Promise<RealtimeCommandResult>
		}
	>()
	const actorCounts = new Map<string, number>()
	const expiration = new Map<string, number>()
	const prune = (now: number): void => {
		for (const [key, until] of expiration) {
			if (until > now) break
			expiration.delete(key)
			const receipt = receipts.get(key)!
			receipts.delete(key)
			const count = actorCounts.get(receipt.actor)!
			if (count > 1) actorCounts.set(receipt.actor, count - 1)
			else actorCounts.delete(receipt.actor)
		}
	}
	let pending = 0
	let disposed = false
	const report = (error: unknown): void => {
		try {
			options.onError?.(error)
		} catch {
			/* diagnostics cannot alter execution */
		}
	}
	return {
		async handle(authenticated, input) {
			const context = Object.freeze({
				actor: authenticated.actor,
				session: authenticated.session,
				...(authenticated.signal && { signal: authenticated.signal }),
			})
			const encodedRequest = encodeRealtimePayload(input, maxBytes)
			const candidate = (
				encodedRequest === null ? null : JSON.parse(encodedRequest)
			) as Partial<RealtimeCommandRequest> | null
			const identity: RealtimeCommandIdentity = {
				requestId:
					typeof candidate?.requestId === `string`
						? candidate.requestId.slice(0, 256)
						: ``,
				resource:
					typeof candidate?.resource === `string`
						? candidate.resource.slice(0, 256)
						: ``,
				session: context.session,
			}
			const reject = (
				code: RealtimeCommandRejection[`code`],
				reason: string,
				retryable = false,
			): RealtimeCommandResult => ({
				...identity,
				status: `rejected`,
				rejection: { code, reason },
				retryable,
			})
			const inactive = (): RealtimeCommandResult | undefined =>
				disposed
					? reject(`disposed`, `Command server is disposed.`)
					: context.signal?.aborted
						? reject(`unauthorized`, `Command session has ended.`)
						: undefined
			const initial = inactive()
			if (initial) return initial
			if (
				!encodedRequest ||
				!identity.requestId ||
				!identity.resource ||
				!context.actor ||
				!context.session ||
				candidate?.session !== context.session ||
				candidate?.requestId !== identity.requestId ||
				candidate?.resource !== identity.resource ||
				!Object.hasOwn(candidate, `parameters`)
			)
				return reject(`invalid`, `Invalid command request.`)
			const handler = handlers.get(identity.resource)
			if (!handler) return reject(`unknown-command`, `Unknown command.`)
			if (pending >= maxPending)
				return reject(`capacity`, `Command queue is full.`, true)
			pending++
			try {
				const parameters = await handler.definition.parameters[
					`~standard`
				].validate(candidate.parameters)
				if (parameters.issues)
					return reject(`invalid`, `Invalid command parameters.`)
				if (!(await handler.authorize(context, parameters.value)))
					return reject(`unauthorized`, `Command is not authorized.`)
				const denied = inactive()
				if (denied) return denied
				const safeParameters = encodeRealtimePayload(parameters.value, maxBytes)
				if (safeParameters === null)
					return reject(`invalid`, `Invalid command parameters.`)
				const fingerprint = Array.from(
					new Uint8Array(
						await crypto.subtle.digest(
							`SHA-256`,
							new TextEncoder().encode(
								JSON.stringify([
									identity.resource,
									canonicalParameters(
										JSON.parse(safeParameters) as Json.Serializable,
									),
								]),
							),
						),
					),
					(byte) => byte.toString(16).padStart(2, `0`),
				).join(``)
				const ended = inactive()
				if (ended) return ended
				prune(clock.now())
				const key = JSON.stringify([
					context.actor,
					context.session,
					identity.requestId,
				])
				const previous = receipts.get(key)
				if (previous) {
					if (previous.fingerprint !== fingerprint)
						return reject(
							`collision`,
							`Request ID was already used with different content.`,
						)
					if (options.duplicate === `reject`)
						return reject(`duplicate`, `Request ID was already used.`)
					const result = await previous.result
					return inactive() ?? structuredClone(result)
				}
				const actorCount = actorCounts.get(context.actor) ?? 0
				if (receipts.size >= maxRequests || actorCount >= maxPerActor)
					return reject(`capacity`, `Command receipt capacity reached.`, true)
				// Reserve the request before executing application code, including synchronous callbacks.
				const result: Promise<RealtimeCommandResult> = Promise.resolve().then(
					async () => {
						try {
							const denial = inactive()
							if (denial) return denial
							const output = await handler.execute(context, parameters.value)
							const value =
								await handler.definition.result[`~standard`].validate(output)
							const encoded = value.issues
								? null
								: encodeRealtimePayload(
										{
											...identity,
											status: `accepted`,
											value: value.value,
										},
										maxBytes,
									)
							if (encoded === null) {
								report(new Error(`Invalid command output.`))
								return reject(
									`failed`,
									`Command outcome is unknown; reconcile authoritative state.`,
								)
							}
							return JSON.parse(encoded) as RealtimeCommandResult
						} catch (error) {
							report(error)
							return reject(
								`failed`,
								`Command outcome is unknown; reconcile authoritative state.`,
							)
						}
					},
				)
				receipts.set(key, { actor: context.actor, fingerprint, result })
				actorCounts.set(context.actor, actorCount + 1)
				const settled = await result
				if (!disposed) expiration.set(key, clock.now() + retention)
				return inactive() ?? structuredClone(settled)
			} catch (error) {
				report(error)
				return reject(
					`failed`,
					`Command could not be authorized or validated.`,
					true,
				)
			} finally {
				pending--
			}
		},
		dispose() {
			disposed = true
			receipts.clear()
			expiration.clear()
			actorCounts.clear()
		},
	}
}
