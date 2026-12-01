import type { disposeState } from "atom.io"
import { disposeFromStore } from "atom.io/internal"

import { useStore } from "./store-context.ts"

export function useDisposal(): typeof disposeState {
	const store = useStore()
	return disposeFromStore.bind(null, store) as typeof disposeState
}
