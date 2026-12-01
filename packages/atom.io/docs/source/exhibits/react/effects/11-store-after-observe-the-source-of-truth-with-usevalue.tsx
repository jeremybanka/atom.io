import { useSetter, useValue } from "@atom.io/react"
import { atom } from "atom.io"
import type { ReactNode } from "react"

// If this is application-owned state, make the atom its source of truth.
const countAtom = atom<number>({ key: `count`, default: 0 })
export default function Counter(): ReactNode {
	const count = useValue(countAtom)
	const setCount = useSetter(countAtom)
	return (
		<button
			type="button"
			onClick={() => {
				setCount((value) => value + 1)
			}}
		>
			{count}
		</button>
	)
}
