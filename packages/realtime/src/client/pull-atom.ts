import { employSocket, type Socket } from "@atom.io/realtime"
import type * as AtomIO from "atom.io"
import type { Json } from "atom.io/foundations/json"
import { setIntoStore, type Store } from "atom.io/internal"

import { createSubscriber } from "./create-subscriber.ts"

export function pullAtom<J extends Json.Serializable>(
	store: Store,
	socket: Socket,
	token: AtomIO.RegularAtomToken<J, any, any>,
): () => void {
	const open = (key: string) => {
		const stopWatching = employSocket(socket, `serve:${key}`, (data: J) => {
			setIntoStore(store, token, data)
		})
		socket.emit(`sub:${token.key}`)
		return () => {
			socket.emit(`unsub:${key}`)
			stopWatching()
		}
	}
	return createSubscriber(socket, token.key, open, { store })
}
