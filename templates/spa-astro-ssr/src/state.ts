import {
	atom,
	atomFamily,
	type Loadable,
	selector,
	selectorFamily,
} from "atom.io"
import { resumable } from "resumability"

import { api, type Product } from "./api.ts"

export const productIds = [1, 2] as const

export const productAtoms = atomFamily<Loadable<Product>, number, Error>({
	key: `product`,
	default: (id) =>
		resumable({
			key: [`product`, id],
			server: async ({ signal }) => {
				const { readProduct } = await import(`./server/inventory.ts`)
				signal.throwIfAborted()
				return readProduct(id)
			},
			client: ({ signal }) => api.inventory.get.query({ id }, { signal }),
		}),
	catch: [Error],
})

export const saveStatusAtoms = atomFamily<
	{ saving: boolean; message: string },
	number
>({
	key: `saveStatus`,
	default: { saving: false, message: `` },
})

export const marketDayAtom = atom<boolean>({ key: `marketDay`, default: false })
export const marketReserveAtom = atom<number>({
	key: `marketReserve`,
	default: 12,
})
const shelfTargetAtoms = atomFamily<number, number>({
	key: `shelfTarget`,
	default: (id) => (id === 1 ? 30 : 20),
})
const targetStockSelectors = selectorFamily<number, number>({
	key: `targetStock`,
	get:
		(id) =>
		({ get }) =>
			get(shelfTargetAtoms, id) +
			(get(marketDayAtom) ? get(marketReserveAtom) : 0),
})
export const reorderUnitsSelectors = selectorFamily<number | null, number>({
	key: `reorderUnits`,
	get:
		(id) =>
		({ get }) => {
			const product = get(productAtoms, id)
			if (product instanceof Promise || product instanceof Error) return null
			return Math.max(0, get(targetStockSelectors, id) - product.stock)
		},
})
export const purchaseOrderUnitsSelector = selector<number | null>({
	key: `purchaseOrderUnits`,
	get: ({ get }) => {
		const quantities = productIds.map((id) => get(reorderUnitsSelectors, id))
		return quantities.reduce<number | null>(
			(total, units) =>
				total === null || units === null ? null : total + units,
			0,
		)
	},
})
