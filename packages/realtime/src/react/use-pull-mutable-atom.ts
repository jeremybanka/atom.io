import { StoreContext, useValue } from "@atom.io/react"
import type { VersionedMutablePullOptions } from "@atom.io/realtime"
import * as RTC from "@atom.io/realtime/client"
import type * as AtomIO from "atom.io"
import type { AsJSON, SignalFrom, Transceiver } from "atom.io/internal"
import * as React from "react"

import { useMutablePullService } from "./use-mutable-pull-service.ts"

export function usePullMutable<T extends Transceiver<any, any, any>>(
	token: AtomIO.MutableAtomToken<T>,
	options?: VersionedMutablePullOptions<AsJSON<T>, SignalFrom<T>>,
): T {
	const store = React.useContext(StoreContext)
	useMutablePullService(
		store,
		token.key,
		(socket, pullOptions) =>
			RTC.pullMutableAtom(store, socket, token, pullOptions),
		options,
	)
	return useValue(token)
}
