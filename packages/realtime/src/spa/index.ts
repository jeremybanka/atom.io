import {
	mutexAtoms,
	realtimeLeaseAtoms,
	type RealtimeLeaseStatus,
	type Socket,
} from "@atom.io/realtime"
import { pullAtom, pushState } from "@atom.io/realtime/client"
import {
	type Accessor,
	onCommit,
	useGetter,
	useSetter,
	useStore,
} from "@atom.io/spa"
import type { RegularAtomToken, Setter, ViewOf, WritableToken } from "atom.io"
import type { Json } from "atom.io/foundations/json"
import { IMPLICIT, installIntoStore, type RootStore } from "atom.io/internal"

/** Start a client service after DOM commit and release it with the component. */
export function useRealtimeService(
	socket: Socket | null,
	start: (store: RootStore, socket: Socket) => () => void,
): void {
	const store = useStore()
	onCommit(
		() => socket,
		(mountedSocket) => {
			if (mountedSocket) return start(store, mountedSocket)
		},
	)
}

/** Read the component store's atom and subscribe to its authoritative value. */
export function usePullAtom<J extends Json.Serializable>(
	socket: Socket | null,
	token: RegularAtomToken<J>,
): Accessor<ViewOf<J>> {
	useRealtimeService(socket, (store, connection) =>
		pullAtom(store, connection, token),
	)
	return useGetter(token)
}

export interface PushControls<J extends Json.Serializable> {
	readonly lease: Accessor<RealtimeLeaseStatus>
	/** Apply a local write if this mounted client currently owns the lease. */
	push(value: J | Setter<J>): boolean
}

export function usePush<J extends Json.Serializable>(
	socket: Socket | null,
	token: WritableToken<J>,
): PushControls<J> {
	const store = useStore()
	// An isolated Silo may only contain the application's writable atom.
	for (const family of [realtimeLeaseAtoms, mutexAtoms]) {
		if (!store.families.has(family.key))
			installIntoStore([family], store, IMPLICIT.STORE)
	}
	const lease = useGetter(realtimeLeaseAtoms, token.key)
	const ownsLease = useGetter(mutexAtoms, token.key)
	const set = useSetter(token)
	let active = false
	useRealtimeService(socket, (clientStore, connection) => {
		const release = pushState(clientStore, connection, token)
		active = true
		return () => {
			active = false
			release()
		}
	})
	return {
		lease,
		push(value) {
			if (!active || !ownsLease()) return false
			set(value)
			return true
		},
	}
}
