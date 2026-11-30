import { useSetter, useValue } from "@atom.io/react"
import { atom, atomFamily, runTransaction, selector, transaction } from "atom.io"
import type { JSX } from "react/jsx-runtime"

type CartProduct = {
	id: string
	name: string
	price: number
}

type CartItem = CartProduct & {
	quantity: number
}

const FEATURED_PRODUCT: CartProduct = {
	id: `notebook`,
	name: `Notebook`,
	price: 18,
}

const cartItemsKeysAtom = atom<string[]>({
	key: `cartItemsKeys`,
	default: [],
})

const cartItemAtoms = atomFamily<CartItem, string>({
	key: `cartItem`,
	default: (id) => ({
		id,
		name: id,
		price: 0,
		quantity: 0,
	}),
})

const couponCodeAtom = atom<string>({
	key: `couponCode`,
	default: ``,
})

const cartItemCountSelector = selector<number>({
	key: `cartItemCount`,
	get: ({ get }) =>
		get(cartItemsKeysAtom).reduce(
			(total, id) => total + get(cartItemAtoms, id).quantity,
			0,
		),
})

const cartSubtotalSelector = selector<number>({
	key: `cartSubtotal`,
	get: ({ get }) =>
		get(cartItemsKeysAtom).reduce((total, id) => {
			const item = get(cartItemAtoms, id)
			return total + item.price * item.quantity
		}, 0),
})

const cartItemsSelector = selector<CartItem[]>({
	key: `cartItems`,
	get: ({ get }) => get(cartItemsKeysAtom).map((id) => get(cartItemAtoms, id)),
})

const cartTotalSelector = selector<number>({
	key: `cartTotal`,
	get: ({ get }) => {
		const subtotal = get(cartSubtotalSelector)
		const couponCode = get(couponCodeAtom)
		const discount = couponCode === `SAVE10` ? subtotal * 0.1 : 0
		return subtotal - discount
	},
})

const addCartItemTransaction = transaction<(product: CartProduct) => void>({
	key: `addCartItem`,
	do: ({ get, set }, product) => {
		const itemKeys = get(cartItemsKeysAtom)
		if (itemKeys.includes(product.id)) {
			set(cartItemAtoms, product.id, (item) => ({
				...item,
				quantity: item.quantity + 1,
			}))
			return
		}
		set(cartItemsKeysAtom, [...itemKeys, product.id])
		set(cartItemAtoms, product.id, { ...product, quantity: 1 })
	},
})

const addCartItem = runTransaction(addCartItemTransaction)

const removeCartItemTransaction = transaction<(id: string) => void>({
	key: `removeCartItem`,
	do: ({ dispose, get, set }, id) => {
		const itemKeys = get(cartItemsKeysAtom)
		if (!itemKeys.includes(id)) return

		set(
			cartItemsKeysAtom,
			itemKeys.filter((itemId) => itemId !== id),
		)
		dispose(cartItemAtoms, id)
	},
})

const removeCartItem = runTransaction(removeCartItemTransaction)

function AddToCartButton(): JSX.Element {
	const itemCount = useValue(cartItemCountSelector)

	return (
		<button
			type="button"
			onClick={() => {
				addCartItem(FEATURED_PRODUCT)
			}}
		>
			Add notebook ({itemCount})
		</button>
	)
}

function CartItems(): JSX.Element {
	const items = useValue(cartItemsSelector)

	if (items.length === 0) {
		return <p>Your cart is empty.</p>
	}

	return (
		<ul>
			{items.map((item) => (
				<li key={item.id}>
					<span>
						{item.name} × {item.quantity}
					</span>
					<button
						type="button"
						onClick={() => {
							removeCartItem(item.id)
						}}
					>
						Remove
					</button>
				</li>
			))}
		</ul>
	)
}

function CouponInput(): JSX.Element {
	const couponCode = useValue(couponCodeAtom)
	const setCouponCode = useSetter(couponCodeAtom)

	return (
		<label>
			Coupon
			<input
				value={couponCode}
				onChange={(event) => {
					setCouponCode(event.currentTarget.value)
				}}
			/>
		</label>
	)
}

function CartSummary(): JSX.Element {
	const total = useValue(cartTotalSelector)

	return <p>Total: ${total.toFixed(2)}</p>
}

export default function ShoppingCart(): JSX.Element {
	return (
		<section>
			<AddToCartButton />
			<CartItems />
			<CouponInput />
			<CartSummary />
		</section>
	)
}
