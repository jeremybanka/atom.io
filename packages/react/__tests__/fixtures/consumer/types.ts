import {
	StoreContext,
	StoreProvider,
	useSetter,
	useTransaction,
	useValue,
} from "@atom.io/react"
import { atom, transaction } from "atom.io"
import { createElement, useContext } from "react"

const countAtom = atom<number>({ key: `count`, default: 0 })
const labelTransaction = transaction<(value: number) => string>({
	key: `label`,
	do: (_, value) => String(value),
})
function Counter() {
	const store = useContext(StoreContext)
	// @ts-expect-error The context must retain its declaration.
	store.nonexistent
	const value: number = useValue(countAtom)
	const label = useTransaction(labelTransaction)
	const result: string = label(1)
	// @ts-expect-error Preserve the transaction argument type.
	label(result)
	const update = useSetter(countAtom)
	update(value + 1)
	// @ts-expect-error The setter must reject a wrong value type.
	update(`wrong`)
	return createElement(`span`, null, value)
}
createElement(StoreProvider, null, createElement(Counter))
