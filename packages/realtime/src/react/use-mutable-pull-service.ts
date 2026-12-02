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
		snapshotSchema,
		signalSchema,
		clock,
		hydrationTimeoutMs,
		maxPendingMessages,
		maxMessageBytes,
	} = options ?? {}
	const latest = React.useRef({ open, options })
	React.useEffect(() => {
		latest.current = { open, options }
	})
	// Each observer registers here. The headless pull shares wire subscriptions.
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
		snapshotSchema,
		signalSchema,
		clock,
		hydrationTimeoutMs,
		maxPendingMessages,
		maxMessageBytes,
	])
}
