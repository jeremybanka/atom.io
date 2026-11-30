import { useLoadable } from "@atom.io/react"
import { atom, type Loadable } from "atom.io"

import { delayedValue } from "../delayed-value.ts"

const myApiDataAtom = atom<Loadable<{ name: string }>>({
	key: `myApiData`,
	default: () => delayedValue({ name: `Ada Lovelace` }),
})

export default function AccountName(): React.JSX.Element {
	const myApiData = useLoadable(myApiDataAtom)
	if (myApiData === `LOADING`) {
		return <progress aria-label="Loading account" />
	}
	return (
		<div>
			<h1>{myApiData.value.name}</h1>
			{myApiData.loading && <progress aria-label="Refreshing account" />}
		</div>
	)
}
