/** @jsxImportSource @atom.io/spa */
import type { SpaElement } from "@atom.io/spa"

import type { EcologyPageSource } from "./ecology-page-source.ts"
import { EcologySearch } from "./EcologySearch.tsx"
import css from "./EcologyToolbar.module.css"
import type { EcologyPresentation } from "./EcologyView.tsx"

export function EcologyToolbar(props: {
	pages: EcologyPageSource[]
	page: EcologyPageSource | null
	onPage(page: EcologyPageSource | null): void
	marker: string
	state: EcologyPresentation
}): SpaElement {
	return (
		<ecology-toolbar class={css.class}>
			<EcologySearch marker={props.marker} state={props.state} />
			<button
				type="button"
				data-action="search"
				data-filtered={props.state.filtered}
				aria-label={
					props.state.filtered
						? `Search ecology (filter active)`
						: `Search ecology`
				}
				title={
					props.state.filtered
						? `Search ecology — filter active`
						: `Search ecology`
				}
				aria-haspopup="dialog"
				aria-controls={`${props.marker}-search`}
				aria-expanded={props.state.dialog === `search`}
			>
				<svg
					viewBox="0 0 16 16"
					width="16"
					height="16"
					fill="none"
					stroke="currentColor"
					stroke-width="1.5"
					stroke-linecap="round"
					aria-hidden="true"
				>
					<circle cx="7" cy="7" r="4.5" />
					<path d="m10.5 10.5 3.5 3.5" />
				</svg>
			</button>
			{props.pages.length ? (
				<ecology-modes role="group" aria-label="Ecology view">
					<button
						type="button"
						aria-pressed={props.page === null}
						onClick={() => {
							props.onPage(null)
						}}
					>
						Graph
					</button>
					{props.pages.map((source, index) => (
						<button
							key={source.id}
							type="button"
							aria-pressed={props.page === source}
							onClick={() => {
								props.onPage(source)
							}}
						>
							{props.pages.length === 1
								? `Page`
								: `Page · ${source.host.id || index + 1}`}
						</button>
					))}
				</ecology-modes>
			) : null}
			<ecology-actions role="group" aria-label="Ecology actions">
				{[
					[`reset`, `Reset view`, `m2 7 6-5 6 5M4 6v8h8V6`],
					[
						`guide`,
						`Ecology guide`,
						`M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12M8 7v4M8 4.5v.1`,
					],
				].map(([action, label, path]) => (
					<button
						key={action}
						type="button"
						hidden={action === `reset` && props.page !== null}
						data-action={action}
						aria-label={label}
						title={label}
						aria-haspopup={action === `guide` ? `dialog` : undefined}
						aria-controls={
							action === `guide` ? `${props.marker}-guide` : undefined
						}
						aria-expanded={
							action === `guide` ? props.state.dialog === `guide` : undefined
						}
					>
						<svg
							viewBox="0 0 16 16"
							width="16"
							height="16"
							fill="none"
							stroke="currentColor"
							stroke-width="1.5"
							stroke-linecap="round"
							stroke-linejoin="round"
							aria-hidden="true"
						>
							<path d={path} />
						</svg>
					</button>
				))}
			</ecology-actions>
		</ecology-toolbar>
	)
}
