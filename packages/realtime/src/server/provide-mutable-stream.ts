import { isRigidRecord, type Socket } from "@atom.io/realtime"
import type { MutableAtomToken } from "atom.io"
import type { Json } from "atom.io/foundations/json"
import {
	getFromStore,
	getJsonTokenFromStore,
	getUpdateToken,
	type Store,
	subscribeToState,
	type Transceiver,
} from "atom.io/internal"

export type MutableStream = (() => void) & {
	readonly active: boolean
	resnapshot(): void
}

/** Raw clients and versioned clients can coexist on different connections. */
export function provideMutableStream(
	store: Store,
	socket: Socket,
	token: MutableAtomToken<
		Transceiver<any, Json.Serializable, Json.Serializable>
	>,
	metadata: unknown,
): MutableStream {
	const subscription =
		isRigidRecord(metadata) &&
		metadata[`protocol`] === `rigid-mutable-v1` &&
		typeof metadata[`subscription`] === `string` &&
		metadata[`subscription`].length <= 256
			? metadata[`subscription`]
			: null
	const epoch = crypto.randomUUID()
	let revision = 0
	const jsonToken = getJsonTokenFromStore(store, token)
	const send = (event: `init` | `next`, value: Json.Serializable): void => {
		socket.emit(
			`${event}:${token.key}`,
			subscription === null
				? value
				: { protocol: `rigid-mutable-v1`, subscription, epoch, revision, value },
		)
	}
	let active = true
	const fail = (error: unknown): void => {
		dispose()
		try {
			store.logger.error(
				`📡`,
				`socket`,
				token.key,
				`Mutable stream delivery failed`,
				error,
			)
		} catch {
			/* An observer cannot interrupt the store notification. */
		}
		try {
			socket.emit(`stream-error:${token.key}`, subscription)
		} catch {
			/* The peer may have disconnected. */
		}
	}
	const stop = subscribeToState(
		store,
		getUpdateToken(token),
		`mutable-stream:${socket.id}:${epoch}`,
		({ newValue }) => {
			if (!active) return
			revision++
			try {
				send(`next`, newValue)
			} catch (error) {
				fail(error)
			}
		},
	)
	const dispose = (): void => {
		if (!active) return
		active = false
		stop()
	}
	const resnapshot = (): void => {
		if (!active) return
		try {
			send(`init`, getFromStore(store, jsonToken))
		} catch (error) {
			fail(error)
		}
	}
	resnapshot()
	return Object.defineProperty(
		Object.assign(dispose, { resnapshot }),
		`active`,
		{ get: () => active },
	) as MutableStream
}
