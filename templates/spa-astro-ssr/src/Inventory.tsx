import type { SpaElement } from "@atom.io/spa"
import { useGetter, useId, useLoadable, useSetter, useStore } from "@atom.io/spa"
import { resetInStore } from "atom.io/internal"

import { api, type Product } from "./api.ts"
import {
	marketDayAtom,
	marketReserveAtom,
	productAtoms,
	productIds,
	purchaseOrderUnitsSelector,
	reorderUnitsSelectors,
	saveStatusAtoms,
} from "./state.ts"

function PurchaseOrder(): SpaElement {
	const total = useGetter(purchaseOrderUnitsSelector)
	const marketDay = useGetter(marketDayAtom)
	const setMarketDay = useSetter(marketDayAtom)
	const reserve = useGetter(marketReserveAtom)
	const setReserve = useSetter(marketReserveAtom)
	return (
		<section class="plan-summary" aria-label="Purchase order">
			<strong>
				Purchase order ·{` `}
				{total() === null ? `Awaiting counts` : `${total()} units`}
			</strong>
			<button
				type="button"
				aria-pressed={marketDay()}
				onClick={() => {
					setMarketDay(!marketDay())
				}}
			>
				Market day
			</button>
			{marketDay() ? (
				<label>
					Reserve per product · {reserve()} units{` `}
					<input
						type="range"
						min="0"
						max="24"
						step="1"
						value={reserve()}
						onInput={(event) => {
							setReserve(event.currentTarget.valueAsNumber)
						}}
					/>
				</label>
			) : null}
		</section>
	)
}

function OrderLine(props: { id: number }): SpaElement {
	const units = useGetter(reorderUnitsSelectors, props.id)
	return (
		<p class="order-line">
			{units() === null ? `Awaiting count` : `Order ${units()} units`}
		</p>
	)
}

function StockCard(props: { id: number }): SpaElement {
	const store = useStore()
	const label = useId()
	const fallback: Product = {
		id: props.id,
		sku: ``,
		name: `Loading product…`,
		stock: 0,
		revision: 1,
	}
	const product = useLoadable(productAtoms, props.id, fallback)
	const setProduct = useSetter(productAtoms, props.id)
	const status = useGetter(saveStatusAtoms, props.id)
	const setStatus = useSetter(saveStatusAtoms, props.id)
	async function save(): Promise<void> {
		if (status().saving || product().loading || product().error) return
		setStatus({ saving: true, message: `` })
		try {
			const { id, stock, revision } = product().value
			const saved = await api.inventory.setStock.mutate({ id, stock, revision })
			setProduct(saved)
			setStatus({ saving: false, message: `Stock saved` })
		} catch (error) {
			setStatus({
				saving: false,
				message: error instanceof Error ? error.message : `Could not save stock`,
			})
		}
	}
	return (
		<article
			class="product"
			data-product={props.id}
			aria-busy={product().loading || status().saving}
		>
			<header>
				<div>
					<p class="sku">{product().value.sku}</p>
					<h3>{product().value.name}</h3>
				</div>
				<span class="source">
					{product().loading
						? `Loading…`
						: product().value.stock > 0
							? `In stock`
							: `Out of stock`}
				</span>
			</header>
			<label for={label}>Units on hand</label>
			<input
				id={label}
				type="number"
				min="0"
				step="1"
				value={product().value.stock}
				disabled={product().loading || status().saving || !!product().error}
				onInput={(event) => {
					const stock = event.currentTarget.valueAsNumber
					if (Number.isSafeInteger(stock) && stock >= 0) {
						setProduct({ ...product().value, stock })
						setStatus({ saving: false, message: `Unsaved count` })
					}
				}}
			/>
			<p class="preview" data-preview>
				{product().value.stock} units available
			</p>
			<OrderLine id={props.id} />
			<p role="status">{product().error?.message ?? status().message}</p>
			<footer>
				<button
					disabled={status().saving || product().loading || !!product().error}
					onClick={save}
				>
					{status().saving ? `Saving…` : `Save stock`}
				</button>
				<button
					class="secondary"
					disabled={status().saving || product().loading}
					onClick={() => {
						setStatus({ saving: false, message: `` })
						resetInStore(store, productAtoms, props.id)
					}}
				>
					Reload from database
				</button>
				<output data-revision>{product().value.revision}</output>
			</footer>
		</article>
	)
}

export default function Inventory(props: { id: string }): SpaElement {
	return (
		<div data-island={props.id}>
			<PurchaseOrder />
			<div class="product-grid">
				{productIds.map((id) => (
					<StockCard key={id} id={id} />
				))}
			</div>
		</div>
	)
}
