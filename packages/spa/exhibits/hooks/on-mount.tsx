import type { SpaElement } from "@atom.io/spa"
import { onMount, useGetter, useSetter } from "@atom.io/spa"
import { atom } from "atom.io"

function SearchField(): SpaElement {
	let input: HTMLInputElement | null = null
	onMount(() => input?.focus())
	return (
		<input
			aria-label="Search products"
			placeholder="Search products"
			ref={(element) => {
				input = element
			}}
		/>
	)
}

const searchOpenAtom = atom<boolean>({ key: `searchOpen`, default: false })

export default function SearchDialog(): SpaElement {
	const getOpen = useGetter(searchOpenAtom)
	const setOpen = useSetter(searchOpenAtom)
	return (
		<>
			<button
				aria-expanded={getOpen()}
				onClick={() => {
					setOpen((open) => !open)
				}}
			>
				{getOpen() ? `Close search` : `Open search`}
			</button>
			{getOpen() && <SearchField />}
		</>
	)
}
