import type { Json } from "atom.io/foundations/json"

import type {
	RealtimeRequestIdentity,
	RealtimeRequestResult,
} from "./realtime-result.ts"
import type { StandardSchemaV1 } from "./standard-schema.ts"

export type RealtimeCommand<
	Parameters extends Json.Serializable,
	Value extends Json.Serializable,
> = {
	readonly name: string
	readonly parameters: StandardSchemaV1<unknown, Parameters>
	/** Validates the handler output and produces the settled value. */
	readonly result: StandardSchemaV1<unknown, Value>
	/** Validates an already settled value when the result schema transforms its input. */
	readonly wireResult?: StandardSchemaV1<unknown, Value>
}

export function realtimeCommand<
	Parameters extends Json.Serializable,
	Value extends Json.Serializable,
>(
	definition: RealtimeCommand<Parameters, Value>,
): RealtimeCommand<Parameters, Value> {
	if (!definition.name || definition.name.length > 256)
		throw new Error(`Invalid command name.`)
	return Object.freeze({ ...definition })
}

export type RealtimeCommandIdentity = RealtimeRequestIdentity<string>
export type RealtimeCommandRejection = {
	readonly code:
		| `invalid`
		| `unknown-command`
		| `unauthorized`
		| `collision`
		| `duplicate`
		| `capacity`
		| `failed`
		| `disposed`
	readonly reason: string
}
export type RealtimeCommandResult<
	Value extends Json.Serializable = Json.Serializable,
> = RealtimeCommandIdentity &
	RealtimeRequestResult<Value, RealtimeCommandRejection>
export type RealtimeCommandRequest = RealtimeCommandIdentity & {
	readonly parameters: Json.Serializable
}

/** Reject non-JSON data and bound work before handing it to an application schema. */
export function encodeRealtimePayload(
	value: unknown,
	maxBytes = 65_536,
	maxDepth = 32,
): string | null {
	if (
		!Number.isSafeInteger(maxBytes) ||
		maxBytes < 1 ||
		!Number.isSafeInteger(maxDepth) ||
		maxDepth < 0
	)
		return null
	let remaining = maxBytes
	const chunks: string[] = []
	const encoder = new TextEncoder()
	const append = (chunk: string): boolean => {
		if (chunk.length > remaining) return false
		remaining -= encoder.encode(chunk).length
		if (remaining < 0) return false
		chunks.push(chunk)
		return true
	}
	const visit = (input: unknown, depth: number): boolean => {
		if (remaining === 0 || depth > maxDepth) return false
		if (input === null || typeof input === `boolean`)
			return append(String(input))
		if (typeof input === `number`)
			return Number.isFinite(input) && append(String(input))
		if (typeof input === `string`)
			return input.length <= remaining && append(JSON.stringify(input))
		if (typeof input !== `object`) return false
		if (Array.isArray(input)) {
			if (input.length > remaining || !append(`[`)) return false
			for (let index = 0; index < input.length; index++) {
				const item = Object.getOwnPropertyDescriptor(input, index)
				if (
					(index > 0 && !append(`,`)) ||
					!item ||
					!(`value` in item) ||
					!visit(item.value, depth + 1)
				)
					return false
			}
			return append(`]`)
		}
		const prototype = Object.getPrototypeOf(input)
		if (prototype !== null && Object.getPrototypeOf(prototype) !== null)
			return false
		if (!append(`{`)) return false
		let first = true
		for (const key in input) {
			if (!Object.hasOwn(input, key)) continue
			const field = Object.getOwnPropertyDescriptor(input, key)
			if (
				!field ||
				!(`value` in field) ||
				(!first && !append(`,`)) ||
				key.length > remaining ||
				!append(JSON.stringify(key)) ||
				!append(`:`) ||
				!visit(field.value, depth + 1)
			)
				return false
			first = false
		}
		return append(`}`)
	}
	try {
		return visit(value, 0) ? chunks.join(``) : null
	} catch {
		return null
	}
}
