import { useLoadable, useSetter, useValue } from "@atom.io/react"
import { atom, atomFamily, type Loadable, setState } from "atom.io"
import type { ReactNode } from "react"

import { debounce } from "./helpers.ts"
import { type Product, searchProducts } from "./services.ts"
import { SearchForm } from "./views.tsx"

const settledQueryAtom = atom<string>({
	key: `settledQuery`,
	default: ``,
})
const queryAtom = atom<string>({
	key: `query`,
	default: ``,
	effects: [
		({ onSet }) => {
			const settle = debounce((query: string) => {
				setState(settledQueryAtom, query)
			}, 300)
			onSet(({ newValue }) => {
				settle(newValue)
			})
			return settle.cancel
		},
	],
})
const resultAtoms = atomFamily<Loadable<Product[]>, string, Error>({
	key: `result`,
	default: searchProducts,
	catch: [Error],
})
export function Search(): ReactNode {
	const query = useValue(queryAtom)
	const settledQuery = useValue(settledQueryAtom)
	const setQuery = useSetter(queryAtom)
	const results = useLoadable(resultAtoms, settledQuery, [])
	return (
		<SearchForm
			query={query}
			onChange={setQuery}
			results={results.value}
			failed={Boolean(results.error)}
		/>
	)
}
