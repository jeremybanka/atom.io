import type { disposeState } from "atom.io"
import { disposeFromStore } from "atom.io/internal"
import { useMemo } from "react"

import { useStore } from "./store-context.tsx"

export function useDisposal(): typeof disposeState {
	const store = useStore()
	return useMemo(
		() => disposeFromStore.bind(null, store) as typeof disposeState,
		[store],
	)
}
