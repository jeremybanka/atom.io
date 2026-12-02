import { employSocket, type Socket } from "@atom.io/realtime"
import type * as AtomIO from "atom.io"
import type { Json } from "atom.io/foundations/json"
import { setIntoStore, type Store } from "atom.io/internal"

import {
	createSubscriber,
	type ReportSubscription,
	type SubscriptionHandle,
} from "./create-subscriber.ts"

export function pullAtom<J extends Json.Serializable>(
	store: Store,
	socket: Socket,
	token: AtomIO.RegularAtomToken<J, any, any>,
): SubscriptionHandle {
	const open = (key: string, report: ReportSubscription) => {
		const stopWatching = employSocket(socket, `serve:${key}`, (data: J) => {
			setIntoStore(store, token, data)
			report(`active`)
		})
		socket.emit(`sub:${token.key}`)
		return () => {
			socket.emit(`unsub:${key}`)
			stopWatching()
		}
	}
	return createSubscriber(socket, token.key, open, { store })
}
