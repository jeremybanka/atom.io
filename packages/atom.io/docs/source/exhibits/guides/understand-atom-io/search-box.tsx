import { useSetter, useValue } from "@atom.io/react"
import { atom } from "atom.io"
import type { JSX } from "react/jsx-runtime"

const searchBoxDraftAtom = atom<string>({
	key: `searchBoxDraft`,
	default: ``,
})

export default function SearchBox(): JSX.Element {
	const draft = useValue(searchBoxDraftAtom)
	const setDraft = useSetter(searchBoxDraftAtom)

	return (
		<input
			value={draft}
			onInput={(event) => {
				setDraft(event.currentTarget.value)
			}}
			placeholder="Filter results"
		/>
	)
}
