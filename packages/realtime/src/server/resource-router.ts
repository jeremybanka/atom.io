import {
	isRealtimeResourceAddress,
	type RealtimeResourceAddress,
	type Socket,
} from "@atom.io/realtime"

type StoredRoute = RealtimeResourceAddress & { readonly requestId?: string }

/** Install on an authenticated connection. Authorization reads current host policy. */
export function serveRealtimeRoutes(options: {
	readonly socket: Socket
	readonly authorize: (address: RealtimeResourceAddress) => boolean
	readonly attach: (address: RealtimeResourceAddress) => () => void
	/** Connection-scoped synchronous storage for authenticated memberships across host wake. */
	readonly persistence?: {
		load(): readonly StoredRoute[]
		save(addresses: readonly StoredRoute[]): void
	}
	readonly maxMemberships?: number
	readonly onError?: (error: unknown) => void
}): { revoke(address: RealtimeResourceAddress): void; dispose(): void } {
	const { socket } = options
	const maximum = options.maxMemberships ?? 64
	if (!Number.isSafeInteger(maximum) || maximum < 1)
		throw new Error(`Invalid resource membership limit.`)
	type Member = {
		address: RealtimeResourceAddress
		requestId: string | undefined
		release?: () => void
	}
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
			member.release
				? [
						member.requestId === undefined
							? member.address
							: { ...member.address, requestId: member.requestId },
					]
				: [],
		)
		options.persistence.save(addresses)
	}
	const requestIdOf = (address: RealtimeResourceAddress): string | undefined => {
		if (!(`requestId` in address)) return undefined
		const { requestId } = address
		return typeof requestId === `string` &&
			requestId.length > 0 &&
			requestId.length <= 128
			? requestId
			: undefined
	}
	const sendStatus = (
		address: RealtimeResourceAddress,
		requestId: string | undefined,
		status: `active` | `rejected`,
	): void => {
		try {
			socket.emit(
				`rt:route:status`,
				requestId === undefined
					? { address, status }
					: { address, requestId, status },
			)
		} catch (error) {
			report(error)
		}
	}
	const remove = (key: string): void => {
		const member = members.get(key)
		if (!members.delete(key)) return
		try {
			save()
		} catch (error) {
			report(error)
		}
		detach(member)
	}
	const leave = (value: unknown): void => {
		if (!isRealtimeResourceAddress(value)) return
		const key = keyOf(value)
		const requestId = requestIdOf(value)
		if (requestId !== undefined && members.get(key)?.requestId !== requestId)
			return
		remove(key)
	}
	const join = (value: unknown): void => {
		if (disposed || !isRealtimeResourceAddress(value)) return
		const address = Object.freeze({ kind: value.kind, key: value.key })
		const key = keyOf(address)
		const requestId = requestIdOf(value)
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
		if (disposed) return
		if (!allowed) {
			remove(key)
			sendStatus(address, requestId, `rejected`)
			return
		}
		const existing = members.get(key)
		if (existing) {
			const previous = existing.requestId
			if (requestId !== undefined) existing.requestId = requestId
			if (existing.release) {
				try {
					if (previous !== existing.requestId) save()
				} catch (error) {
					existing.requestId = previous
					report(error)
					sendStatus(address, requestId, `rejected`)
					return
				}
				if (members.get(key) === existing)
					sendStatus(address, requestId, `active`)
			}
			return
		}
		if (members.size >= maximum) {
			sendStatus(address, requestId, `rejected`)
			return
		}
		const member: Member = { address, requestId }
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
		} catch (error) {
			if (members.get(key) === member) {
				members.delete(key)
				sendStatus(address, member.requestId, `rejected`)
			}
			detach(member)
			report(error)
			return
		}
		if (members.get(key) === member)
			sendStatus(address, member.requestId, `active`)
		else detach(member)
	}
	const dispose = (notify: boolean): void => {
		if (disposed) return
		disposed = true
		socket.off(`rt:route:join`, join)
		socket.off(`rt:route:leave`, leave)
		socket.off(`disconnect`, disconnect)
		const attached = [...members.values()]
		members.clear()
		if (notify) {
			try {
				save()
			} catch (error) {
				report(error)
			}
		}
		for (const member of attached) {
			detach(member)
			if (notify) sendStatus(member.address, member.requestId, `rejected`)
		}
	}
	const disconnect = (): void => {
		dispose(false)
	}
	socket.on(`rt:route:join`, join)
	socket.on(`rt:route:leave`, leave)
	socket.on(`disconnect`, disconnect)
	if (options.persistence) {
		try {
			restoring = true
			for (const address of options.persistence.load()) join(address)
			restoring = false
			save()
		} catch (error) {
			dispose(false)
			throw error
		}
	}
	return {
		revoke(address) {
			const key = keyOf(address)
			const member = members.get(key)
			remove(key)
			if (!disposed) sendStatus(address, member?.requestId, `rejected`)
		},
		dispose() {
			dispose(true)
		},
	}
}
