import { StoreContext, useValue } from "@atom.io/react"
import * as RTC from "@atom.io/realtime/client"
import type * as AtomIO from "atom.io"
import type { Transceiver } from "atom.io/internal"
import * as React from "react"

import { useRealtimeService } from "./use-realtime-service.ts"

export function usePullMutable<T extends Transceiver<any, any, any>>(
	token: AtomIO.MutableAtomToken<T>,
): T {
	const store = React.useContext(StoreContext)
	useRealtimeService(`pull:${token.key}`, (socket) =>
		RTC.pullMutableAtom(store, socket, token),
	)
	return useValue(token)
}
