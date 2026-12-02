import type { Socket, VersionedMutablePullOptions } from "@atom.io/realtime"
import type { Store } from "atom.io/internal"
import * as React from "react"

import { RealtimeContext } from "./realtime-context.tsx"

export function useMutablePullService<Snapshot, Signal>(
	store: Store,
	key: string,
	open: (
		socket: Socket,
		options?: VersionedMutablePullOptions<Snapshot, Signal>,
	) => () => void,
	options?: VersionedMutablePullOptions<Snapshot, Signal>,
): void {
	const { socket } = React.useContext(RealtimeContext)
	const {
		clock,
		timeoutMs,
		hydrationTimeoutMs,
		maxPendingMessages,
		maxMessageBytes,
	} = options ?? {}
	const versioned = options !== undefined
	const latest = React.useRef({ open, options })
	React.useEffect(() => {
		latest.current = { open, options }
	})
	// Schemas belong to the stream opened for this token. Inline validators may
	// have fresh identities on every render, including a status notification.
	React.useEffect(() => {
		if (!socket) return
		const { open: openCurrent, options: currentOptions } = latest.current
		if (!currentOptions) return openCurrent(socket)
		return openCurrent(socket, {
			...currentOptions,
			onStatus: (status) => {
				latest.current.options?.onStatus?.(status)
			},
		})
	}, [
		socket,
		store,
		key,
		versioned,
		clock,
		timeoutMs,
		hydrationTimeoutMs,
		maxPendingMessages,
		maxMessageBytes,
	])
}
