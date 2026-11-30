import { inspectEcologyPage, mountEcology } from "@atom.io/devtools/ecology"
import { render, useGetter } from "@atom.io/spa"
import { jsx } from "@atom.io/spa/jsx-runtime"
import { Silo } from "atom.io"

const app = new Silo({
	name: `field supply`,
	lifespan: `ephemeral`,
	isProduction: true,
})
const quantityAtoms = app.atomFamily<number, string>({
	key: `quantity`,
	default: 1,
})
const giftAtom = app.atom<boolean>({ key: `gift`, default: false })
const giftQuantityAtom = app.atom<number>({ key: `giftQuantity`, default: 3 })
const subtotalSelector = app.selector<number>({
	key: `subtotal`,
	get: ({ get }) =>
		get(app.findState(quantityAtoms, `linen`)) * 18 +
		get(app.findState(quantityAtoms, `stoneware`)) * 32,
})
function CartRow({
	item,
	title,
	price,
}: {
	item: string
	title: string
	price: string
}) {
	const quantity = useGetter(quantityAtoms, item)
	const wrapped = useGetter(giftAtom)
	const wrappedQuantity = useGetter(giftQuantityAtom)
	return jsx(`article`, {
		children: [
			jsx(`b`, { children: title }),
			jsx(`span`, {
				children: () =>
					`Qty ${item === `stoneware` && wrapped() ? wrappedQuantity() : quantity()}`,
			}),
			jsx(`strong`, { children: price }),
		],
	})
}
function CartSummary() {
	const read = useGetter(subtotalSelector)
	return jsx(`footer`, {
		children: [
			jsx(`span`, { children: `Subtotal` }),
			jsx(`b`, { children: () => `$${read()}` }),
		],
	})
}
function Cart() {
	return jsx(`main`, {
		children: [
			jsx(`header`, {
				children: [
					jsx(`span`, { children: `Field Supply` }),
					jsx(`span`, { children: `Basket / 02` }),
				],
			}),
			jsx(`h1`, { children: `Your basket` }),
			jsx(CartRow, { item: `linen`, title: `Linen napkins`, price: `$18` }),
			jsx(CartRow, { item: `stoneware`, title: `Stoneware bowl`, price: `$32` }),
			jsx(CartSummary, {}),
		],
	})
}
const shop = document.getElementById(`shop`)
const inspector = document.getElementById(`inspector`)
if (!shop || !inspector) throw new Error(`Missing page fixture hosts`)
const root = render(() => jsx(Cart, {}), shop, {
	store: app.store,
	inspectPage: inspectEcologyPage,
})
mountEcology(inspector, { store: app.store })
Object.assign(window, {
	pageFixture: {
		gift() {
			app.setState(giftAtom, true)
		},
		dispose: root.dispose,
	},
})
