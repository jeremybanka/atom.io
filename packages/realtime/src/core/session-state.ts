import { atom, type RegularAtomToken } from "atom.io"

import type { SocketKey, UserKey } from "./realtime-key-types.ts"

export const mySocketKeyAtom: RegularAtomToken<SocketKey | undefined> = atom({
	key: `mySocketKey`,
	default: undefined,
})

export const myUserKeyAtom: RegularAtomToken<UserKey | null> = atom({
	key: `myUserKey`,
	default: null,
	effects: [
		async (userKey) => {
			if (typeof window !== `undefined`) {
				const { storageSync } = await import(`atom.io/web`)
				await storageSync(globalThis.localStorage, JSON, `myUserKey`)(userKey)
			}
		},
	],
})

/**
 * Authenticated connection identity served to its Socket.IO consumer.
 * Use a public session identifier. Credentials never belong in this atom.
 */
export const myRealtimeSessionAtom: RegularAtomToken<{
	actor: string
	session: string
	connection: string
} | null> = atom({
	key: `myRealtimeSession`,
	default: null,
})
