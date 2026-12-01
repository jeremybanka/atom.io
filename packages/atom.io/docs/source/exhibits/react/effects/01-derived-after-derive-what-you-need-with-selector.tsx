import { useSetter, useValue } from "@atom.io/react"
import { atom, selector } from "atom.io"
import type { ReactNode } from "react"

import { type Product, sampleProducts } from "./services.ts"
import { SearchForm } from "./views.tsx"

export const productsAtom = atom<Product[]>({
	key: `products`,
	default: sampleProducts,
})
const queryAtom = atom<string>({ key: `query`, default: `` })
const matchesSelector = selector<Product[]>({
	key: `matches`,
	get: ({ get }) =>
		get(productsAtom).filter((product) => product.name.includes(get(queryAtom))),
})
export default function ProductSearch(): ReactNode {
	const query = useValue(queryAtom)
	const setQuery = useSetter(queryAtom)
	const matches = useValue(matchesSelector)
	return <SearchForm query={query} onChange={setQuery} results={matches} />
}
