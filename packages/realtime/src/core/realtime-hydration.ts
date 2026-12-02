import type { Json } from "atom.io/foundations/json"

import { createRealtimeNonce } from "./realtime-nonce.ts"

export type RealtimeHydrationIdentity = {
	readonly resource: string
	readonly modelVersion: number
	readonly snapshotId: string
	readonly revision: number
}

export function matchesRealtimeHydration(
	input: unknown,
	resource: string,
	modelVersion: number,
	revision: number,
): input is RealtimeHydrationIdentity {
	if (!input || typeof input !== `object`) return false
	const meta = input as Partial<RealtimeHydrationIdentity>
	return (
		meta.resource === resource &&
		meta.modelVersion === modelVersion &&
		meta.revision === revision &&
		typeof meta.snapshotId === `string` &&
		meta.snapshotId.length > 0
	)
}

/** The format advertised on a request before the authority can send fragments. */
export const REALTIME_HYDRATION_CHUNKS = `realtime:hydration-chunk:v1`
const maxChunks = 4096

export type RealtimeHydrationCorrelation =
	| { readonly kind: `residency`; readonly requestId: string }
	| {
			readonly kind: `rigid`
			readonly subscription: string
			readonly delivery: number
	  }

export type RealtimeHydrationFailure = {
	readonly code: `invalid` | `budget`
	readonly correlation: RealtimeHydrationCorrelation | undefined
}

function readCorrelation(
	value: unknown,
): RealtimeHydrationCorrelation | undefined {
	if (!value || typeof value !== `object` || !(`kind` in value)) return
	if (
		value.kind === `residency` &&
		`requestId` in value &&
		typeof value.requestId === `string` &&
		value.requestId.length > 0 &&
		value.requestId.length <= 512
	)
		return { kind: value.kind, requestId: value.requestId }
	if (
		value.kind === `rigid` &&
		`subscription` in value &&
		`delivery` in value &&
		typeof value.subscription === `string` &&
		value.subscription.length > 0 &&
		value.subscription.length <= 256 &&
		typeof value.delivery === `number` &&
		Number.isSafeInteger(value.delivery) &&
		value.delivery >= 0
	)
		return {
			kind: value.kind,
			subscription: value.subscription,
			delivery: value.delivery,
		}
}

const encoder = new TextEncoder()
const decoder = new TextDecoder(`utf-8`, { fatal: true })

/** Measure the ordinary JSON representation without imposing a new value schema. */
export function encodeHydrationPayload(
	value: unknown,
	maxBytes: number,
): Uint8Array | null {
	try {
		const encoded = JSON.stringify(value)
		if (encoded === undefined) return null
		const bytes = encoder.encode(encoded)
		return bytes.length <= maxBytes ? bytes : null
	} catch {
		return null
	}
}

export function createHydrationSender(
	maxBytes: number,
	chunkBytes?: number,
): (
	value: Json.Serializable,
	send: (frame: Json.Serializable) => void,
	options?: {
		readonly correlation?: RealtimeHydrationCorrelation
		readonly sendChunks?: (frames: Iterable<Json.Serializable>) => boolean
	},
) => boolean {
	if (
		!Number.isSafeInteger(maxBytes) ||
		maxBytes < 1 ||
		(chunkBytes !== undefined &&
			(!Number.isSafeInteger(chunkBytes) ||
				chunkBytes < 1 ||
				chunkBytes > maxBytes))
	)
		throw new Error(`Invalid hydration transfer limits.`)
	return (value, send, options) => {
		const bytes = encodeHydrationPayload(value, maxBytes)
		if (bytes === null) return false
		if (chunkBytes === undefined || bytes.length <= chunkBytes) {
			send(value)
			return true
		}
		const count = Math.ceil(bytes.length / chunkBytes)
		if (count > maxChunks) return false
		const id = createRealtimeNonce()
		const size = chunkBytes
		const parts = function* (): Iterable<Json.Serializable> {
			for (let index = 0; index < count; index++) {
				const chunk = bytes.subarray(index * size, (index + 1) * size)
				let binary = ``
				for (const byte of chunk) binary += String.fromCharCode(byte)
				yield {
					transfer: REALTIME_HYDRATION_CHUNKS,
					id,
					index,
					count,
					bytes: bytes.length,
					data: btoa(binary),
					...(options?.correlation && { correlation: options.correlation }),
				}
			}
		}
		if (options?.sendChunks) return options.sendChunks(parts())
		for (const part of parts()) send(part)
		return true
	}
}

/** One ordered transfer per socket event. A new transfer supersedes incomplete work. */
export function createHydrationReceiver(maxBytes: number): {
	read(
		input: unknown,
		deliver: (value: unknown) => void,
		reject?: (failure: RealtimeHydrationFailure) => void,
	): void
	clear(): void
} {
	if (!Number.isSafeInteger(maxBytes) || maxBytes < 1)
		throw new Error(`Invalid hydration transfer limits.`)
	let rejectedId: string | undefined
	let current: {
		id: string
		index: number
		count: number
		buffer: Uint8Array
		received: number
		correlation: RealtimeHydrationCorrelation | undefined
		scope: string | undefined
	} | null = null
	return {
		clear() {
			rejectedId = undefined
			current = null
		},
		read(input, deliver, reject) {
			if (
				!input ||
				typeof input !== `object` ||
				!(`transfer` in input) ||
				input.transfer !== REALTIME_HYDRATION_CHUNKS
			) {
				current = null
				deliver(input)
				return
			}
			const {
				id,
				index,
				count,
				bytes,
				data,
				correlation: metadata,
			} = input as Record<string, unknown>
			if (rejectedId !== undefined && id === rejectedId) return
			const correlation = readCorrelation(metadata)
			const scope = JSON.stringify(correlation)
			const invalid = (code: RealtimeHydrationFailure[`code`]): void => {
				const owner =
					current?.id === id || index !== 0
						? (current?.correlation ?? correlation)
						: correlation
				if (typeof id === `string` && id.length <= 128) rejectedId = id
				current = null
				reject?.({ code, correlation: owner })
			}
			if (
				typeof id !== `string` ||
				!id ||
				id.length > 128 ||
				typeof index !== `number` ||
				!Number.isSafeInteger(index) ||
				typeof count !== `number` ||
				!Number.isSafeInteger(count) ||
				count < 2 ||
				count > maxChunks ||
				index < 0 ||
				index >= count ||
				typeof bytes !== `number` ||
				!Number.isSafeInteger(bytes) ||
				bytes < count ||
				typeof data !== `string` ||
				!data.length ||
				data.length > Math.ceil(bytes / 3) * 4 ||
				(metadata !== undefined && !correlation)
			) {
				invalid(`invalid`)
				return
			}
			if (bytes > maxBytes) {
				invalid(`budget`)
				return
			}
			if (index === 0 && current?.id !== id) {
				try {
					current = {
						id,
						index: 0,
						count,
						buffer: new Uint8Array(bytes),
						received: 0,
						correlation,
						scope,
					}
				} catch {
					invalid(`budget`)
					return
				}
			}
			if (
				!current ||
				current.id !== id ||
				current.index !== index ||
				current.count !== count ||
				current.buffer.length !== bytes ||
				current.scope !== scope
			) {
				invalid(`invalid`)
				return
			}
			let binary: string
			try {
				binary = atob(data)
			} catch {
				invalid(`invalid`)
				return
			}
			if (!binary.length || current.received + binary.length > bytes) {
				invalid(`invalid`)
				return
			}
			for (let offset = 0; offset < binary.length; offset++)
				current.buffer[current.received++] = binary.charCodeAt(offset)
			if (++current.index !== count) return
			const completed = current
			if (completed.received !== bytes) {
				invalid(`invalid`)
				return
			}
			let value: unknown
			try {
				value = JSON.parse(decoder.decode(completed.buffer))
			} catch {
				invalid(`invalid`)
				return
			}
			const owner = completed.correlation
			if (
				owner &&
				(!value ||
					typeof value !== `object` ||
					(owner.kind === `residency` &&
						(!(`requestId` in value) || value.requestId !== owner.requestId)) ||
					(owner.kind === `rigid` &&
						(!(`subscription` in value) ||
							!(`delivery` in value) ||
							value.subscription !== owner.subscription ||
							value.delivery !== owner.delivery)))
			) {
				invalid(`invalid`)
				return
			}
			current = null
			deliver(value)
		},
	}
}

/** Discard partial hydration on disconnect or disposal of this event listener. */
export function listenForHydration(
	socket: {
		on(event: string, listener: (value: unknown) => void): void
		off(event: string, listener: (value: unknown) => void): void
	},
	event: string,
	deliver: (value: unknown) => void,
	maxBytes: number,
	reject?: (failure: RealtimeHydrationFailure) => void,
): () => void {
	const receiver = createHydrationReceiver(maxBytes)
	const listener = (input: unknown): void => {
		receiver.read(input, deliver, reject)
	}
	socket.on(event, listener)
	socket.on(`disconnect`, receiver.clear)
	return () => {
		receiver.clear()
		socket.off(event, listener)
		socket.off(`disconnect`, receiver.clear)
	}
}
