import { mapChildren } from "@atom.io/spa/children"
import { Silo } from "atom.io"
import { expect, it, vi } from "vitest"

import type { Children } from "../src/index.ts"
import {
	Fragment,
	hydrate,
	onCleanup,
	onMount,
	render,
	useGetter,
} from "../src/index.ts"
import { renderToString } from "../src/server.ts"

it.each([render, hydrate])(
	`wraps reactive children and preserves keyed instances through %s`,
	(mount) => {
		const silo = new Silo({
			name: `mapped children`,
			lifespan: `ephemeral`,
			isProduction: true,
		})
		const reorderAtom = silo.atom<boolean>({ key: `reorder`, default: false })
		const showAtom = silo.atom<boolean>({ key: `show`, default: true })
		const labelAtom = silo.atom<string>({ key: `label`, default: `B` })
		const setup = vi.fn()
		const mounted = vi.fn()
		const cleanup = vi.fn()
		function Row(props: { label: string }) {
			setup()
			onMount(mounted)
			onCleanup(cleanup)
			return <span>{props.label}</span>
		}
		function Wrap(props: { children?: Children }) {
			const items = mapChildren(
				() => props.children,
				(child, index, key) => (
					<li key={key} data-index={index}>
						{child}
					</li>
				),
			)
			return <ul>{items()}</ul>
		}
		function App() {
			const getReorder = useGetter(reorderAtom)
			const getShow = useGetter(showAtom)
			const getLabel = useGetter(labelAtom)
			const rows = () => {
				const values = [
					<Row key={null} label="A" />,
					<Row key={[1, `B`]} label={getLabel()} />,
				]
				return getReorder() ? values.reverse() : values
			}
			return (
				<Wrap>
					<>
						{[rows(), [false, null, undefined]]}
						{getShow() && (
							<Fragment key={false}>
								<i>C</i>
								<i>D</i>
							</Fragment>
						)}
					</>
				</Wrap>
			)
		}

		const host = document.createElement(`div`)
		const options = { store: silo.store }
		const items = () => [...host.querySelectorAll(`li`)]
		if (mount === hydrate) host.innerHTML = renderToString(App, options)
		const serverItems = items()
		setup.mockClear()
		cleanup.mockClear()
		const root = mount(App, host, options)
		try {
			const before = items()
			expect(before.map((item) => item.textContent)).toEqual([`A`, `B`, `CD`])
			if (mount === hydrate)
				for (const [index, item] of before.entries())
					expect(item).toBe(serverItems[index])
			expect(setup).toHaveBeenCalledTimes(2)
			expect(mounted).toHaveBeenCalledTimes(2)

			const a = before[0].firstElementChild
			const b = before[1].firstElementChild
			silo.setState(reorderAtom, true)
			silo.setState(labelAtom, `updated`)
			silo.setState(showAtom, false)
			root.flush()

			const after = items()
			expect(after.map((item) => item.textContent)).toEqual([`updated`, `A`])
			expect(after.map((item) => item.dataset[`index`])).toEqual([`0`, `1`])
			expect(after[0]).toBe(before[1])
			expect(after[1]).toBe(before[0])
			expect(after[0].firstElementChild).toBe(b)
			expect(after[1].firstElementChild).toBe(a)
			expect(before[2].parentNode).toBeNull()
			expect(setup).toHaveBeenCalledTimes(2)
			expect(mounted).toHaveBeenCalledTimes(2)
			expect(cleanup).not.toHaveBeenCalled()
		} finally {
			root.dispose()
		}
		expect(cleanup).toHaveBeenCalledTimes(2)
	},
)

it(`maps lazy renderable text leaves only when the returned accessor is read`, () => {
	const read = vi.fn(() => [0, () => [`x`, () => 2n, [true, undefined]], ``])
	const map = vi.fn((child: Children) => child)
	const items = mapChildren(read, map)
	expect(read).not.toHaveBeenCalled()
	expect(items()).toEqual([0, `x`, 2n, true, undefined, ``])
	expect(map.mock.calls.map((call) => [...call])).toEqual([
		[0, 0, undefined],
		[`x`, 1, undefined],
		[2n, 2, undefined],
		[``, 3, undefined],
	])
})

it(`preserves unkeyed wrappers after a conditional toggles between one item and a hole`, () => {
	const silo = new Silo({
		name: `positional children`,
		lifespan: `ephemeral`,
		isProduction: true,
	})
	const showAtom = silo.atom<boolean>({ key: `show`, default: false })
	const setup = vi.fn<(title: string) => void>()
	function Row(props: { title: string }) {
		setup(props.title)
		return <input defaultValue={props.title} />
	}
	function List(props: { children: Children }) {
		const items = mapChildren(
			() => props.children,
			(child, index) => <li data-index={index}>{child}</li>,
		)
		return <ul>{items()}</ul>
	}
	function App() {
		const show = useGetter(showAtom)
		return (
			<List>
				<Row title="Mail" />
				{show() && <Row title="Calendar" />}
				<Row title="Contacts" />
			</List>
		)
	}

	const host = document.createElement(`div`)
	const root = render(App, host, { store: silo.store })
	try {
		const contacts = host.querySelectorAll(`li`)[1]
		const input = contacts.querySelector(`input`)!
		input.value = `My contacts`
		for (const shown of [true, false]) {
			silo.setState(showAtom, shown)
			root.flush()
			const rows = [...host.querySelectorAll(`li`)]
			expect(rows.at(-1)).toBe(contacts)
			expect(contacts.querySelector(`input`)).toBe(input)
			expect(input.value).toBe(`My contacts`)
			expect(rows.map((row) => Number(row.dataset[`index`]))).toEqual(
				shown ? [0, 1, 2] : [0, 1],
			)
		}
		expect(setup.mock.calls).toEqual([[`Mail`], [`Contacts`], [`Calendar`]])
	} finally {
		root.dispose()
	}
})

it(`maps through an explicitly named unkeyed Fragment`, () => {
	const first = <span key="first" />
	const last = <span key="last" />
	const items = mapChildren(
		() => (
			<Fragment>
				{first}
				{last}
			</Fragment>
		),
		(child) => child,
	)
	expect(items()).toEqual([first, last])
})
