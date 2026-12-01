import { StoreContext, useSetter, useValue } from "@atom.io/react"
import * as RT from "@atom.io/realtime"
import * as RTC from "@atom.io/realtime/client"
import type * as AtomIO from "atom.io"
import type { Json } from "atom.io/foundations/json"
import * as React from "react"

import { useRealtimeService } from "./use-realtime-service.ts"

export function usePushStatus<J extends Json.Serializable>(
	token: AtomIO.WritableToken<J>,
): RT.RealtimeLeaseStatus {
	RTC.preparePushStore(React.useContext(StoreContext))
	return useValue(RT.realtimeLeaseAtoms, token.key)
}

export function usePush<J extends Json.Serializable>(
	token: AtomIO.WritableToken<J>,
): (<New extends J>(next: New | ((old: J) => New)) => void) | null {
	const store = React.useContext(StoreContext)
	RTC.preparePushStore(store)
	useRealtimeService(`push:${token.key}`, (socket) =>
		RTC.pushState(store, socket, token),
	)
	const mutex = useValue(RT.mutexAtoms, token.key)
	const setter = useSetter(token)

	return mutex ? setter : null
}
