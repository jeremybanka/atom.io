import type { Children, SpaElement } from "@atom.io/spa"
import { mapChildren } from "@atom.io/spa/children"

export function ItemList(props: { children?: Children }): SpaElement {
	let list: HTMLUListElement | null = null
	const items = mapChildren(
		() => props.children,
		(child, index, key) => (
			<li key={key} data-index={index}>
				{child}
			</li>
		),
	)

	return (
		<>
			<button
				type="button"
				onClick={() => list?.children.item(0)?.scrollIntoView()}
			>
				Scroll to first item
			</button>
			<ul
				ref={(element) => {
					list = element
				}}
			>
				{items()}
			</ul>
		</>
	)
}

export function Accounts(props: { showCalendar: boolean }): SpaElement {
	return (
		<ItemList>
			<span key="mail">Mail</span>
			{props.showCalendar && <span key="calendar">Calendar</span>}
		</ItemList>
	)
}
