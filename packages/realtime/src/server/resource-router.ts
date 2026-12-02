import {
	isRealtimeResourceAddress,
	type RealtimeResourceAddress,
	type Socket,
} from "@atom.io/realtime"

/** Install on an authenticated connection. Authorization reads current host policy. */
export function serveRealtimeRoutes(options: {
	readonly socket: Socket
	readonly authorize: (address: RealtimeResourceAddress) => boolean
	readonly attach: (address: RealtimeResourceAddress) => () => void
	/** Connection-scoped synchronous storage for authenticated memberships across host wake. */
	readonly persistence?: {
		load(): readonly RealtimeResourceAddress[]
		save(addresses: readonly RealtimeResourceAddress[]): void
	}
	readonly maxMemberships?: number
	readonly onError?: (error: unknown) => void
}): { revoke(address: RealtimeResourceAddress): void; dispose(): void } {
	const { socket } = options
	const maximum = options.maxMemberships ?? 64
	if (!Number.isSafeInteger(maximum) || maximum < 1)
		throw new Error(`Invalid resource membership limit.`)
	type Member = { address: RealtimeResourceAddress; release?: () => void }
	const members = new Map<string, Member>()
	const report = (error: unknown): void => {
		try {
			options.onError?.(error)
		} catch {
			/* observation only */
		}
	}
	const detach = (member: Member | undefined): void => {
		try {
			member?.release?.()
		} catch (error) {
			report(error)
		}
	}
	const keyOf = ({ kind, key }: RealtimeResourceAddress): string =>
		JSON.stringify([kind, key])
	let disposed = false
	let restoring = false
	const save = (): void => {
		if (restoring || !options.persistence) return
		const addresses = [...members.values()].flatMap((member) =>
			member.release ? [member.address] : [],
		)
		options.persistence.save(addresses)
	}
	const leave = (value: unknown): void => {
		if (!isRealtimeResourceAddress(value)) return
		const key = keyOf(value)
		const release = members.get(key)
		if (!members.delete(key)) return
		try {
			save()
		} catch (error) {
			report(error)
		}
		detach(release)
	}
	const join = (value: unknown): void => {
		if (disposed || !isRealtimeResourceAddress(value)) return
		const address = Object.freeze({ kind: value.kind, key: value.key })
		const key = keyOf(address)
		let allowed = false
		try {
			const authorized: unknown = options.authorize(address)
			allowed = authorized === true
			if (authorized && typeof authorized !== `boolean`) {
				void Promise.resolve(authorized).catch(report)
				throw new Error(
					`Realtime route authorization must return a boolean synchronously.`,
				)
			}
		} catch (error) {
			report(error)
		}
		if (!allowed) leave(address)
		if (disposed || !allowed || members.has(key) || members.size >= maximum)
			return
		const member: Member = { address }
		members.set(key, member)
		try {
			const release: unknown = options.attach(address)
			if (typeof release !== `function`) {
				void Promise.resolve(release)
					.then((result) => {
						if (typeof result === `function`) result()
					})
					.catch(report)
				throw new Error(
					`Realtime route attachment must return a disposer synchronously.`,
				)
			}
			member.release = release as () => void
			if (members.get(key) === member) save()
			else detach(member)
		} catch (error) {
			if (members.get(key) === member) members.delete(key)
			detach(member)
			report(error)
		}
	}
	const dispose = (): void => {
		if (disposed) return
		disposed = true
		socket.off(`rt:route:join`, join)
		socket.off(`rt:route:leave`, leave)
		socket.off(`disconnect`, dispose)
		const attached = [...members.values()]
		members.clear()
		for (const member of attached) detach(member)
	}
	socket.on(`rt:route:join`, join)
	socket.on(`rt:route:leave`, leave)
	socket.on(`disconnect`, dispose)
	if (options.persistence) {
		try {
			restoring = true
			for (const address of options.persistence.load()) join(address)
			restoring = false
			save()
		} catch (error) {
			dispose()
			throw error
		}
	}
	return { revoke: leave, dispose }
}
