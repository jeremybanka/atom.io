import {
	StoreProvider,
	useGetter,
	useSetter,
	useTransaction,
} from "@atom.io/solid"
import { atom, transaction } from "atom.io"

const countAtom = atom<number>({ key: `count`, default: 0 })
const labelTransaction = transaction<(value: number) => string>({
	key: `label`,
	do: (_, value) => String(value),
})
const read: () => number = useGetter(countAtom)
const label = useTransaction(labelTransaction)
const result: string = label(1)
// @ts-expect-error Preserve the transaction argument type.
label(result)
const write = useSetter(countAtom)
write(read() + 1)
// @ts-expect-error The setter must reject a wrong value type.
write(`wrong`)
StoreProvider({ children: undefined })

type IsAny<T> = 0 extends 1 & T ? true : false
const typed: [IsAny<typeof StoreProvider>, IsAny<typeof useGetter>] = [
	false,
	false,
]
