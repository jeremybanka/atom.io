/** @jsxImportSource @solidjs/web */
import { useGetter, useSetter } from "@atom.io/solid"
import type { JSX } from "@solidjs/web"
import { atom } from "atom.io"

const countAtom = atom<number>({ key: `count`, default: 0 })

export function Counter(): JSX.Element {
	const count = useGetter(countAtom)
	const setCount = useSetter(countAtom)
	return (
		<button
			type="button"
			onClick={() => {
				setCount((value) => value + 1)
			}}
		>
			Count: {count()}
		</button>
	)
}
