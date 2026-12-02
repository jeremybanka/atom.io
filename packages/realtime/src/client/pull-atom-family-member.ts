import { employSocket, type Socket } from "@atom.io/realtime"
import type * as AtomIO from "atom.io"
import type { Canonical } from "atom.io/foundations/canonical"
import { type Json, stringifyJson } from "atom.io/foundations/json"
import { findInStore, setIntoStore, type Store } from "atom.io/internal"

import {
	createSubscriber,
	type ReportSubscription,
	type SubscriptionHandle,
} from "./create-subscriber.ts"

export function pullAtomFamilyMember<
	J extends Json.Serializable,
	K extends Canonical,
>(
	store: Store,
	socket: Socket,
	family: AtomIO.AtomFamilyToken<J, K, any>,
	key: NoInfer<K>,
): SubscriptionHandle {
	const token = findInStore(store, family, key)
	const open = (_resource: string, report: ReportSubscription) => {
		const stopWatching = employSocket(
			socket,
			`serve:${token.key}`,
			(data: J) => {
				setIntoStore(store, token, data)
				report(`active`)
			},
		)
		const stopUnavailable = employSocket(
			socket,
			`unavailable:${family.key}`,
			(member) => {
				if (stringifyJson(member) === stringifyJson(key)) report(`rejected`)
			},
		)
		socket.emit(`sub:${family.key}`, key)
		return () => {
			socket.emit(`unsub:${token.key}`)
			stopWatching()
			stopUnavailable()
		}
	}
	return createSubscriber(socket, token.key, open, { store })
}
