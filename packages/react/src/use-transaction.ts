import type { TransactionToken } from "atom.io"
import { actUponStore } from "atom.io/internal"
import { useId, useMemo } from "react"

import { useStore } from "./store-context.tsx"

export function useTransaction<F extends (...args: any[]) => any>(
	token: TransactionToken<F>,
): (...args: Parameters<F>) => ReturnType<F> {
	const store = useStore()
	const id = useId()
	return useMemo(() => actUponStore(store, token, id), [store, token, id])
}
