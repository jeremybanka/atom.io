import { useLoadable } from "@atom.io/react"
import { atom, type Loadable } from "atom.io"

import { delayedValue } from "../delayed-value.ts"

const myApiDataAtom = atom<Loadable<{ name: string }>, Error>({
	key: `myApiData`,
	default: () => delayedValue({ name: `Ada Lovelace` }),
	catch: [Error],
})

export default function AccountName(): React.JSX.Element {
	const myApiData = useLoadable(myApiDataAtom, { name: `Guest` })
	return (
		<div>
			<h1>
				{myApiData.value.name}
				{myApiData.loading ? ` ⌛` : ``}
			</h1>
			{myApiData.error ? <p>{myApiData.error.message}</p> : null}
		</div>
	)
}
