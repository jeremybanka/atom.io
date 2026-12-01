import { useSetter, useValue } from "@atom.io/react"
import { atom } from "atom.io"
import type { ReactNode } from "react"

const countAtom = atom<number>({ key: `count`, default: 0 })

export function Counter(): ReactNode {
	const count = useValue(countAtom)
	const setCount = useSetter(countAtom)
	return (
		<button
			type="button"
			onClick={() => {
				setCount((value) => value + 1)
			}}
		>
			Count: {count}
		</button>
	)
}
