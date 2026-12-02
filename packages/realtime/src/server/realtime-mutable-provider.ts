import { employSocket, isRigidRecord } from "@atom.io/realtime"
import type * as AtomIO from "atom.io"
import type { Json } from "atom.io/foundations/json"
import { IMPLICIT, type Transceiver } from "atom.io/internal"

import {
	type MutableStream,
	provideMutableStream,
} from "./provide-mutable-stream.ts"
import type { ServerConfig } from "./server-connection-types.ts"

export type MutableProvider = ReturnType<typeof realtimeMutableProvider>
export function realtimeMutableProvider({
	socket,
	store = IMPLICIT.STORE,
}: ServerConfig) {
	return function mutableProvider<
		Core extends Transceiver<any, Json.Serializable, Json.Serializable>,
	>(token: AtomIO.MutableAtomToken<Core>): () => void {
		let stream: MutableStream | undefined
		let subscription: string | null = null
		const stopSub = employSocket(socket, `sub:${token.key}`, (metadata) => {
			const nextSubscription =
				isRigidRecord(metadata) &&
				metadata[`protocol`] === `rigid-mutable-v1` &&
				typeof metadata[`subscription`] === `string`
					? metadata[`subscription`]
					: null
			if (stream?.active && nextSubscription === subscription) {
				stream.resnapshot()
				return
			}
			subscription = nextSubscription
			stream?.()
			stream = provideMutableStream(store, socket, token, metadata)
		})
		const stopUnsub = employSocket(socket, `unsub:${token.key}`, () => {
			subscription = null
			stream?.()
			stream = undefined
		})
		return () => {
			stopSub()
			stopUnsub()
			stream?.()
		}
	}
}
