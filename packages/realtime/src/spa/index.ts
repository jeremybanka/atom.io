import {
	mutexAtoms,
	realtimeLeaseAtoms,
	type RealtimeLeaseStatus,
	type Socket,
} from "@atom.io/realtime"
import { preparePushStore, pullAtom, pushState } from "@atom.io/realtime/client"
import {
	type Accessor,
	onCommit,
	useGetter,
	useSetter,
	useStore,
} from "@atom.io/spa"
import type { RegularAtomToken, Setter, ViewOf, WritableToken } from "atom.io"
import type { Json } from "atom.io/foundations/json"
import type { RootStore } from "atom.io/internal"

/** Bind this socket and store for one component lifetime. Key the root by session to replace them. */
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
	readonly getOwnsLease: Accessor<boolean>
	readonly getLease: Accessor<RealtimeLeaseStatus>
	/** Apply a local write if this mounted client currently owns the lease. */
	push(value: J | Setter<J>): boolean
}

export function usePush<J extends Json.Serializable>(
	socket: Socket | null,
	token: WritableToken<J>,
): PushControls<J> {
	preparePushStore(useStore())
	const getLease = useGetter(realtimeLeaseAtoms, token.key)
	const getMutex = useGetter(mutexAtoms, token.key)
	const getOwnsLease = () => socket !== null && getMutex()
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
		getLease,
		getOwnsLease,
		push(value) {
			if (!active || !getOwnsLease()) return false
			set(value)
			return true
		},
	}
}
