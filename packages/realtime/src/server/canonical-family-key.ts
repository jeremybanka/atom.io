import { encodeRealtimePayload, type Socket } from "@atom.io/realtime"
import type { Canonical } from "atom.io/foundations/canonical"

export const isCanonical = (value: unknown): value is Canonical =>
	value === null ||
	typeof value === `boolean` ||
	(typeof value === `number` && Number.isFinite(value)) ||
	typeof value === `string` ||
	(Array.isArray(value) && value.every(isCanonical))

export function readFamilyKey(input: unknown): Canonical | undefined {
	const encoded = encodeRealtimePayload(input, 65_536)
	if (encoded === null) return undefined
	const key: unknown = JSON.parse(encoded)
	return isCanonical(key) ? key : undefined
}

const requests = new WeakMap<Socket, { count: number; bytes: number }>()
const encoder = new TextEncoder()

/** Leave room for authorized and pending members across all families on one socket. */
export function reserveFamilyRequest(
	socket: Socket,
	key: string,
): (() => void) | undefined {
	const bytes = encoder.encode(key).length
	const usage = requests.get(socket) ?? { count: 0, bytes: 0 }
	if (usage.count >= 1_024 || usage.bytes + bytes > 1_048_576) return undefined
	requests.set(socket, usage)
	usage.count++
	usage.bytes += bytes
	return () => {
		usage.count--
		usage.bytes -= bytes
		if (usage.count === 0) requests.delete(socket)
	}
}
