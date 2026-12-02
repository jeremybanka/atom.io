export function createRealtimeNonce(): string {
	const randomUUID = globalThis.crypto?.randomUUID
	if (randomUUID !== undefined) return randomUUID.call(globalThis.crypto)
	if (globalThis.crypto?.getRandomValues !== undefined) {
		const bytes = globalThis.crypto.getRandomValues(new Uint32Array(4))
		return [...bytes].map((value) => value.toString(36)).join(`-`)
	}
	return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
}
