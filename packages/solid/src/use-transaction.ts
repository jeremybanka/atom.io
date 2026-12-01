import type { TransactionToken } from "atom.io"
import { actUponStore, arbitrary } from "atom.io/internal"

import { useStore } from "./store-context.ts"

export function useTransaction<F extends (...args: any[]) => any>(
	token: TransactionToken<F>,
): (...args: Parameters<F>) => ReturnType<F> {
	const store = useStore()
	return actUponStore(store, token, arbitrary())
}
