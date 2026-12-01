import { StoreContext, useValue } from "@atom.io/react"
import * as RTC from "@atom.io/realtime/client"
import type * as AtomIO from "atom.io"
import * as React from "react"

import { useRealtimeService } from "./use-realtime-service.ts"

export function usePullSelector<T>(
	token: AtomIO.SelectorToken<T>,
): AtomIO.ViewOf<T> {
	const store = React.useContext(StoreContext)
	useRealtimeService(`pull:${token.key}`, (socket) =>
		RTC.pullSelector(store, socket, token),
	)
	return useValue(token)
}
