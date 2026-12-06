import { Silo } from "atom.io"
import { getFromStore, IMPLICIT } from "atom.io/internal"
import { afterEach, describe, expect, it, vi } from "vitest"

import type { SpaRoot } from "../src/index.ts"
import {
	hydrate,
	onCleanup,
	onMount,
	render,
	useGetter,
	useId,
	useRef,
	useSetter,
	useStore,
	useTimeline,
	useTransaction,
} from "../src/index.ts"
import type { JSX } from "../src/jsx-runtime.ts"
import { renderToString } from "../src/server.ts"

const roots: SpaRoot[] = []
afterEach(() => {
	for (const root of roots.splice(0)) root.dispose()
	document.body.replaceChildren()
})
function fixture() {
	const silo = new Silo({
		name: `spa-test`,
		lifespan: `ephemeral`,
		isProduction: true,
	})
	const countAtom = silo.atom<number>({ key: `count`, default: 0 })
	const host = document.createElement(`div`)
	document.body.append(host)
	const mount = (setup: Parameters<typeof render>[0]) => {
		const root = render(setup, host, { store: silo.store, idPrefix: `test` })
		roots.push(root)
		return root
	}
	return { silo, countAtom, host, mount }
}
describe(`spa compiled DOM`, () => {
	it(`tracks interpolated templates in text, attributes, and live component props`, () => {
		const { silo, countAtom, host, mount } = fixture()
		const setups = vi.fn()
		function Label(props: { text: string }) {
			return <span>{props.text}</span>
		}
		function Counter() {
			setups()
			const getCount = useGetter(countAtom)
			return (
				<article
					style={{ opacity: getCount() / 10 }}
					title={`count ${getCount()}`}
				>
					{`value ${getCount()}`}
					<Label text={`label ${getCount()}`} />
				</article>
			)
		}
		const root = mount(() => <Counter />)
		const article = host.querySelector(`article`)!
		expect(article.style.opacity).toBe(`0`)
		silo.setState(countAtom, 5)
		root.flush()
		expect(article.style.opacity).toBe(`0.5`)
		expect(article.title).toBe(`count 5`)
		expect(article.textContent).toBe(`value 5label 5`)
		expect(setups).toHaveBeenCalledTimes(1)
	})

	it(`keeps typed text children and render callbacks live through component wrappers`, () => {
		const { silo, countAtom, host, mount } = fixture()
		const setups = vi.fn()
		function Label(props: { children: string }) {
			setups()
			expect(typeof props.children).toBe(`string`)
			return <span>{props.children.toUpperCase()}</span>
		}
		function Wrapper(props: { children: string }) {
			return <Label>{props.children}</Label>
		}
		function Pair(props: { children: string[] }) {
			return <span>{props.children.join(`|`).toUpperCase()}</span>
		}
		function Callback(props: { children: (prefix: string) => string }) {
			return <span>{props.children(`callback `)}</span>
		}
		function App() {
			const getCount = useGetter(countAtom)
			const callback = (prefix: string) => `${prefix}${getCount()}`
			return (
				<>
					<Label>literal</Label>
					<Label>{`expression ${getCount()}`}</Label>
					<Label children={`explicit ${getCount()}`} />
					<Wrapper>{`wrapped ${getCount()}`}</Wrapper>
					<Pair>
						{`pair ${getCount()}`}
						{`second ${getCount()}`}
					</Pair>
					<Callback>{callback}</Callback>
					<Callback>{(prefix) => `${prefix}${getCount()}`}</Callback>
				</>
			)
		}
		const root = mount(() => <App />)
		const texts = () =>
			[...host.querySelectorAll(`span`)].map((span) => span.textContent)
		expect(texts()).toEqual([
			`LITERAL`,
			`EXPRESSION 0`,
			`EXPLICIT 0`,
			`WRAPPED 0`,
			`PAIR 0|SECOND 0`,
			`callback 0`,
			`callback 0`,
		])
		silo.setState(countAtom, 1)
		root.flush()
		expect(texts()).toEqual([
			`LITERAL`,
			`EXPRESSION 1`,
			`EXPLICIT 1`,
			`WRAPPED 1`,
			`PAIR 1|SECOND 1`,
			`callback 1`,
			`callback 1`,
		])
		expect(setups).toHaveBeenCalledTimes(4)
	})

	it(`keeps explicit numeric keys distinct from unkeyed positions`, () => {
		const host = document.createElement(`section`)
		const setup = () => (
			<article>
				{[null, <span key={0}>zero</span>, `text`, <span key={2}>two</span>]}
			</article>
		)
		host.innerHTML = renderToString(setup)
		const root = hydrate(setup, host)
		roots.push(root)
		expect(host.textContent).toBe(`zerotexttwo`)
	})

	it(`runs setup once and tracks JSX calls, including helper functions`, async () => {
		const { silo, countAtom, host, mount } = fixture()
		const setup = vi.fn()
		function Counter() {
			setup()
			const getCount = useGetter(countAtom)
			const setCount = useSetter(countAtom)
			const label = () => `Count ${getCount()}`
			return (
				<button
					disabled={getCount() >= 2}
					onClick={() => {
						setCount((n) => n + 1)
					}}
				>
					{label()}
				</button>
			)
		}
		mount(() => <Counter />)
		const button = host.querySelector(`button`)!
		const text = [...button.childNodes].find((node) => node.nodeType === 3)!
		button.click()
		button.click()
		await Promise.resolve()
		expect(button.textContent).toBe(`Count 2`)
		expect(button.disabled).toBe(true)
		expect(text.nodeValue).toBe(`Count 2`)
		expect(setup).toHaveBeenCalledOnce()
		expect(silo.getState(countAtom)).toBe(2)
	})
	it(`distinguishes pointer capture events from capture-phase handlers`, () => {
		const { host, mount } = fixture()
		const phases: string[] = []
		const root = mount(() => (
			<section
				onGotPointerCapture={() => phases.push(`got bubble`)}
				onGotPointerCaptureCapture={() => phases.push(`got capture`)}
				onLostPointerCapture={() => phases.push(`lost bubble`)}
				onLostPointerCaptureCapture={() => phases.push(`lost capture`)}
			>
				<button
					onGotPointerCapture={() => phases.push(`got target`)}
					onLostPointerCapture={() => phases.push(`lost target`)}
				/>
			</section>
		))
		const button = host.querySelector(`button`)!
		const dispatch = () => {
			button.dispatchEvent(
				new PointerEvent(`gotpointercapture`, { bubbles: true }),
			)
			button.dispatchEvent(
				new PointerEvent(`lostpointercapture`, { bubbles: true }),
			)
		}
		dispatch()
		expect(phases).toEqual([
			`got capture`,
			`got target`,
			`got bubble`,
			`lost capture`,
			`lost target`,
			`lost bubble`,
		])
		root.dispose()
		phases.length = 0
		dispatch()
		expect(phases).toEqual([])
	})

	it(`keeps inline event closures attached while unrelated attributes update`, () => {
		const { silo, countAtom, host, mount } = fixture()
		const add = vi.spyOn(HTMLButtonElement.prototype, `addEventListener`)
		try {
			function Button() {
				const getCount = useGetter(countAtom)
				const setCount = useSetter(countAtom)
				return (
					<button
						title={String(getCount())}
						onClick={() => {
							setCount((n) => n + 1)
						}}
					>
						Add
					</button>
				)
			}
			const root = mount(() => <Button />)
			silo.setState(countAtom, 1)
			root.flush()
			host.querySelector(`button`)!.click()
			root.flush()
			expect(silo.getState(countAtom)).toBe(2)
			expect(add.mock.calls.filter(([event]) => event === `click`)).toHaveLength(
				1,
			)
		} finally {
			add.mockRestore()
		}
	})

	it(`exposes each root store during setup and mounting and restores the outer context`, () => {
		const first = fixture()
		const second = fixture()
		const mounted = vi.fn()
		function Probe(props: { expected: Silo[`store`] }) {
			const store = useStore()
			expect(store).toBe(props.expected)
			onMount(() => {
				expect(useStore()).toBe(store)
				mounted(store)
			})
			return <span />
		}
		first.mount(() => {
			expect(useStore()).toBe(first.silo.store)
			second.mount(() => <Probe expected={second.silo.store} />)
			expect(useStore()).toBe(first.silo.store)
			return <Probe expected={first.silo.store} />
		})
		expect(mounted.mock.calls).toEqual([[second.silo.store], [first.silo.store]])
	})
	it(`exposes the default store and request-specific server stores without subscribing`, () => {
		const { silo, countAtom, host } = fixture()
		const root = render(() => {
			expect(useStore()).toBe(IMPLICIT.STORE)
			return null
		}, host)
		roots.push(root)
		renderToString(() => {
			expect(useStore()).toBe(IMPLICIT.STORE)
			return null
		})
		const html = renderToString(
			() => {
				const store = useStore()
				expect(store).toBe(silo.store)
				return <output>{getFromStore(store, countAtom)}</output>
			},
			{ store: silo.store },
		)
		host.innerHTML = html
		expect(host.textContent).toBe(`0`)
		expect(silo.store.atoms.get(countAtom.key)!.subject.subscribers.size).toBe(0)
	})

	it(`reconciles conditional dependencies and permits untracked reads`, () => {
		const { silo, countAtom, host, mount } = fixture()
		const toggleAtom = silo.atom<boolean>({ key: `toggle`, default: true })
		const otherAtom = silo.atom<number>({ key: `other`, default: 9 })
		function Choice() {
			const store = useStore()
			const getToggle = useGetter(toggleAtom)
			const getCount = useGetter(countAtom)
			const getOther = useGetter(otherAtom)
			return (
				<output>
					{getToggle() ? getCount() : getOther()}:
					{getFromStore(store, countAtom)}
				</output>
			)
		}
		const root = mount(() => <Choice />)
		expect(host.textContent).toBe(`0:0`)
		silo.setState(countAtom, 1)
		root.flush()
		expect(host.textContent).toBe(`1:0`)
		silo.setState(toggleAtom, false)
		root.flush()
		expect(host.textContent).toBe(`9:0`)
		expect(silo.store.atoms.get(countAtom.key)!.subject.subscribers.size).toBe(0)
		silo.setState(otherAtom, 10)
		root.flush()
		expect(host.textContent).toBe(`10:0`)
	})
	it(`preserves keyed component instances, focused inputs, and live props during reorder`, () => {
		const { silo, host, mount } = fixture()
		const rowsAtom = silo.atom<{ id: string; label: string }[]>({
			key: `rows`,
			default: [
				{ id: `a`, label: `A` },
				{ id: `b`, label: `B` },
			],
		})
		const setup = vi.fn()
		const cleanup = vi.fn()
		function Row(props: { item: { id: string; label: string } }) {
			setup(props.item.id)
			const id = useId()
			onCleanup(() => cleanup(id))
			return <input id={id} data-key={props.item.id} value={props.item.label} />
		}
		function List() {
			const getRows = useGetter(rowsAtom)
			return (
				<section>
					{getRows().map((item) => (
						<Row key={item.id} item={item} />
					))}
				</section>
			)
		}
		const root = mount(() => <List />)
		const a = host.querySelector<HTMLInputElement>(`[data-key="a"]`)!
		const b = host.querySelector<HTMLInputElement>(`[data-key="b"]`)!
		a.focus()
		a.setSelectionRange(1, 1)
		silo.setState(rowsAtom, [
			{ id: `b`, label: `Bee` },
			{ id: `a`, label: `A` },
		])
		root.flush()
		expect([...host.querySelectorAll(`input`)]).toEqual([b, a])
		expect(b.value).toBe(`Bee`)
		expect(document.activeElement).toBe(a)
		expect(a.selectionStart).toBe(1)
		expect(setup).toHaveBeenCalledTimes(2)
		expect(cleanup).not.toHaveBeenCalled()
		silo.setState(rowsAtom, [{ id: `a`, label: `A` }])
		root.flush()
		expect(cleanup).toHaveBeenCalledTimes(1)
		root.dispose()
		expect(cleanup).toHaveBeenCalledTimes(2)
	})
	it(`replaces keyed component ownership when its token changes`, () => {
		const { silo, countAtom, host, mount } = fixture()
		const otherAtom = silo.atom<number>({ key: `other`, default: 20 })
		const toggleAtom = silo.atom<boolean>({ key: `toggle`, default: true })
		function Child(props: { token: typeof countAtom }) {
			const getValue = useGetter(props.token)
			return <output>{getValue()}</output>
		}
		function Parent() {
			const getToggle = useGetter(toggleAtom)
			return (
				<>
					{getToggle() ? (
						<Child key="count" token={countAtom} />
					) : (
						<Child key="other" token={otherAtom} />
					)}
				</>
			)
		}
		const root = mount(() => <Parent />)
		silo.setState(toggleAtom, false)
		root.flush()
		expect(host.textContent).toBe(`20`)
		expect(silo.store.atoms.get(countAtom.key)!.subject.subscribers.size).toBe(0)
		silo.setState(otherAtom, 21)
		root.flush()
		expect(host.textContent).toBe(`21`)
	})
	it.each([
		[`render`, false],
		[`render`, true],
		[`hydrate`, false],
		[`hydrate`, true],
	] as const)(
		`%s preserves SVG focusable=%s through updates`,
		(mode, initial) => {
			const { silo, host, mount } = fixture()
			type Focusable = boolean | `true` | `false` | `auto` | null | undefined
			const focusableAtom = silo.atom<Focusable>({
				key: `focusable`,
				default: initial,
			})
			function App() {
				const getFocusable = useGetter(focusableAtom)
				return <svg focusable={getFocusable()} />
			}
			let serverNode: SVGSVGElement | null = null
			if (mode === `hydrate`) {
				host.innerHTML = renderToString(() => <App />, { store: silo.store })
				serverNode = host.querySelector(`svg`)!
				expect(serverNode.getAttribute(`focusable`)).toBe(String(initial))
			}
			const root =
				mode === `render`
					? mount(() => <App />)
					: hydrate(() => <App />, host, { store: silo.store })
			if (mode === `hydrate`) roots.push(root)
			const svg = host.querySelector(`svg`)!
			if (serverNode) expect(svg).toBe(serverNode)
			for (const value of [
				initial,
				true,
				false,
				`true`,
				`false`,
				`auto`,
				null,
				undefined,
			] as const) {
				silo.setState(focusableAtom, value)
				root.flush()
				expect(svg.getAttribute(`focusable`)).toBe(
					value == null ? null : String(value),
				)
			}
		},
	)
	it(`preserves SVG and HTML defaults through reactive component prop forwarding`, () => {
		const { silo, host, mount } = fixture()
		type Props = { viewBox?: string | undefined; title?: string | undefined }
		const propsAtom = silo.atom<Props>({ key: `props`, default: {} })
		function Logo(props: Props) {
			return <svg viewBox="0 0 500 101" {...props} />
		}
		function Button(props: Props) {
			return <button title="default" {...props} />
		}
		function Wrapper(props: Props) {
			return (
				<>
					<Logo {...props} />
					<Button {...props} />
				</>
			)
		}
		function App() {
			const getProps = useGetter(propsAtom)
			return <Wrapper {...getProps()} />
		}
		const root = mount(() => <App />)
		const svg = host.querySelector(`svg`)!
		const button = host.querySelector(`button`)!
		expect(svg.getAttribute(`viewBox`)).toBe(`0 0 500 101`)
		expect(button.title).toBe(`default`)
		silo.setState(propsAtom, { title: `override` })
		root.flush()
		expect(svg.getAttribute(`viewBox`)).toBe(`0 0 500 101`)
		expect(button.title).toBe(`override`)
		silo.setState(propsAtom, { viewBox: undefined, title: undefined })
		root.flush()
		expect(svg.hasAttribute(`viewBox`)).toBe(false)
		expect(button.title).toBe(``)
		silo.setState(propsAtom, {})
		root.flush()
		expect(svg.getAttribute(`viewBox`)).toBe(`0 0 500 101`)
		expect(button.title).toBe(`default`)
	})
	it(`updates spread keys, styles, boolean attributes and event handlers`, () => {
		const { silo, host, mount } = fixture()
		const first = vi.fn()
		const second = vi.fn()
		const propsAtom = silo.atom<Record<string, unknown>>({
			key: `props`,
			default: {
				title: `first`,
				onClick: first,
				style: { color: `red` },
				"aria-disabled": false,
			},
		})
		function Button() {
			const getProps = useGetter(propsAtom)
			return <button {...getProps()}>Press</button>
		}
		const root = mount(() => <Button />)
		const button = host.querySelector(`button`)!
		button.click()
		expect(first).toHaveBeenCalledOnce()
		expect(button.getAttribute(`aria-disabled`)).toBe(`false`)
		silo.setState(propsAtom, {
			onClick: second,
			disabled: false,
			style: { "background-color": `blue` },
			"data-next": `yes`,
		})
		root.flush()
		button.click()
		expect(second).toHaveBeenCalledOnce()
		expect(first).toHaveBeenCalledOnce()
		expect(button.title).toBe(``)
		expect(button.style.color).toBe(``)
		expect(button.style.backgroundColor).toBe(`blue`)
		expect(button.dataset[`next`]).toBe(`yes`)
		root.dispose()
		button.click()
		expect(second).toHaveBeenCalledOnce()
	})
	it.each([
		[`element`, `render`],
		[`element`, `hydrate`],
		[`component`, `render`],
		[`component`, `hydrate`],
	] as const)(
		`preserves a lone spread on a self-closing %s during %s`,
		(kind, mode) => {
			const { silo, host, mount } = fixture()
			const first = vi.fn()
			const second = vi.fn()
			const ref = vi.fn<(element: HTMLInputElement | null) => void>()
			const setups = vi.fn()
			const propsAtom = silo.atom<Omit<JSX.IntrinsicElements[`input`], `key`>>({
				key: `props`,
				default: { title: `first`, value: `initial`, onInput: first, ref },
			})
			function Input(props: Omit<JSX.IntrinsicElements[`input`], `key`>) {
				setups()
				return <input {...props} />
			}
			function App() {
				const getProps = useGetter(propsAtom)
				return kind === `element` ? (
					<input {...getProps()} />
				) : (
					<Input {...getProps()} />
				)
			}
			let root: SpaRoot
			if (mode === `hydrate`) {
				host.innerHTML = renderToString(() => <App />, { store: silo.store })
				const serverInput = host.querySelector(`input`)!
				expect(serverInput.getAttribute(`title`)).toBe(`first`)
				expect(serverInput.getAttribute(`value`)).toBe(`initial`)
				expect(ref).not.toHaveBeenCalled()
				setups.mockClear()
				root = hydrate(() => <App />, host, { store: silo.store })
				roots.push(root)
				expect(host.querySelector(`input`)).toBe(serverInput)
			} else root = mount(() => <App />)
			const input = host.querySelector(`input`)!
			expect(input.title).toBe(`first`)
			expect(input.value).toBe(`initial`)
			expect(ref).toHaveBeenCalledExactlyOnceWith(input)
			input.dispatchEvent(new Event(`input`))
			expect(first).toHaveBeenCalledOnce()
			silo.setState(propsAtom, {
				value: `updated`,
				disabled: true,
				"data-next": `yes`,
				onInput: second,
				ref,
			})
			root.flush()
			expect(host.querySelector(`input`)).toBe(input)
			expect(input.title).toBe(``)
			expect(input.value).toBe(`updated`)
			expect(input.disabled).toBe(true)
			expect(input.dataset[`next`]).toBe(`yes`)
			input.dispatchEvent(new Event(`input`))
			expect(first).toHaveBeenCalledOnce()
			expect(second).toHaveBeenCalledOnce()
			expect(setups).toHaveBeenCalledTimes(kind === `component` ? 1 : 0)
			root.dispose()
			expect(ref).toHaveBeenCalledTimes(2)
			expect(ref).toHaveBeenLastCalledWith(null)
			input.dispatchEvent(new Event(`input`))
			expect(second).toHaveBeenCalledOnce()
		},
	)
	it(`preserves component identity when keys come from a lone spread`, () => {
		const { silo, host, mount } = fixture()
		const orderAtom = silo.atom<string[]>({
			key: `order`,
			default: [`a`, `b`],
		})
		const setups = vi.fn()
		function Row(props: { id: string }) {
			setups(props.id)
			return <input {...{ value: props.id }} />
		}
		function List() {
			const getOrder = useGetter(orderAtom)
			return (
				<section>
					{getOrder().map((id) => (
						<Row {...{ key: id, id }} />
					))}
				</section>
			)
		}
		const root = mount(() => <List />)
		const original = [...host.querySelectorAll(`input`)]
		expect(original.map((input) => input.value)).toEqual([`a`, `b`])
		silo.setState(orderAtom, [`b`, `a`])
		root.flush()
		expect([...host.querySelectorAll(`input`)]).toEqual([
			original[1],
			original[0],
		])
		expect(setups).toHaveBeenCalledTimes(2)
	})
	it(`publishes refs after attachment, runs mount once, and guards competing owners`, () => {
		const { silo, host, mount } = fixture()
		const elementAtom = silo.atom<HTMLButtonElement | null>({
			key: `element`,
			default: null,
		})
		const mounted = vi.fn()
		function Button() {
			const ref = useRef(elementAtom)
			onMount(() => mounted(silo.getState(elementAtom)))
			return <button ref={ref} />
		}
		const a = mount(() => <Button />)
		const buttonA = host.querySelector(`button`)!
		expect(silo.getState(elementAtom)).toBe(buttonA)
		expect(mounted).toHaveBeenCalledWith(buttonA)
		const b = mount(() => <Button />)
		const buttonB = host.querySelectorAll(`button`)[1]
		a.dispose()
		expect(silo.getState(elementAtom)).toBe(buttonB)
		b.dispose()
		expect(silo.getState(elementAtom)).toBe(null)
	})
	it(`cancels removed child updates and unsubscribes on disposal`, () => {
		const { silo, countAtom, host, mount } = fixture()
		const visibleAtom = silo.atom<boolean>({ key: `visible`, default: true })
		const cleanup = vi.fn()
		const computed = vi.fn()
		function Detail() {
			const getCount = useGetter(countAtom)
			onCleanup(cleanup)
			const read = () => {
				computed()
				return getCount()
			}
			return <span>{read()}</span>
		}
		function App() {
			const getVisible = useGetter(visibleAtom)
			return <>{getVisible() ? <Detail /> : `hidden`}</>
		}
		const root = mount(() => <App />)
		silo.setState(visibleAtom, false)
		silo.setState(countAtom, 1)
		root.flush()
		expect(host.textContent).toBe(`hidden`)
		expect(cleanup).toHaveBeenCalledOnce()
		expect(computed).toHaveBeenCalledOnce()
		expect(silo.store.atoms.get(countAtom.key)!.subject.subscribers.size).toBe(0)
	})
	it(`binds transactions and timelines to the supplied store`, () => {
		const { silo, countAtom, host, mount } = fixture()
		const historyTimeline = silo.timeline({ key: `history`, scope: [countAtom] })
		const incrementTransaction = silo.transaction<(amount: number) => number>({
			key: `increment`,
			do: ({ get, set }, amount) => {
				set(countAtom, get(countAtom) + amount)
				return get(countAtom)
			},
		})
		function Controls() {
			const getCount = useGetter(countAtom)
			const history = useTimeline(historyTimeline)
			const increment = useTransaction(incrementTransaction)
			return (
				<>
					<output>
						{getCount()}:{history.getCursor()}/{history.getLength()}
					</output>
					<button
						onClick={() => {
							expect(increment(2)).toBe(2)
						}}
					>
						Add
					</button>
					<button
						onClick={() => {
							history.undo()
						}}
					>
						Undo
					</button>
				</>
			)
		}
		const root = mount(() => <Controls />)
		host.querySelectorAll(`button`)[0].click()
		root.flush()
		expect(host.textContent).toContain(`2:`)
		host.querySelectorAll(`button`)[1].click()
		root.flush()
		expect(host.textContent).toContain(`0:`)
	})
	it(`removes listeners attached before a later property fails`, () => {
		const { mount } = fixture()
		const clicked = vi.fn()
		const add = vi.spyOn(HTMLButtonElement.prototype, `addEventListener`)
		try {
			expect(() =>
				// @ts-expect-error Exercise runtime rejection for untyped callers.
				mount(() => <button onClick={clicked} innerHTML="invalid" />),
			).toThrow()
			const button = add.mock.contexts[0] as HTMLButtonElement
			button.click()
			expect(clicked).not.toHaveBeenCalled()
		} finally {
			add.mockRestore()
		}
	})

	it(`cleans failed setup, invalid children, and throwing cleanup`, () => {
		const { silo, countAtom, host, mount } = fixture()
		function Broken() {
			const getCount = useGetter(countAtom)
			onCleanup(() => {
				throw new Error(`cleanup`)
			})
			return (
				<>
					{getCount()}
					{Promise.resolve(1) as any}
				</>
			)
		}
		expect(() => mount(() => <Broken />)).toThrow(AggregateError)
		expect(host.childNodes.length).toBe(0)
		expect(silo.store.atoms.get(countAtom.key)!.subject.subscribers.size).toBe(0)
		expect(() => useId()).toThrow()
	})
})

describe(`server rendering and hydration`, () => {
	it(`hydrates the same nodes, restores subscriptions and preserves server IDs`, () => {
		const { silo, countAtom, host } = fixture()
		const cleanup = vi.fn()
		function App() {
			const id = useId()
			const getCount = useGetter(countAtom)
			const setCount = useSetter(countAtom)
			onCleanup(cleanup)
			return (
				<>
					<label htmlFor={id}>Count</label>
					<input id={id} value={getCount()} />
					<button
						onClick={() => {
							setCount((n) => n + 1)
						}}
					>
						{getCount()}
					</button>
				</>
			)
		}
		const setup = () => <App />
		host.innerHTML = renderToString(setup, {
			store: silo.store,
			idPrefix: `island`,
		})
		expect(cleanup).toHaveBeenCalledOnce()
		expect(silo.store.atoms.get(countAtom.key)!.subject.subscribers.size).toBe(0)
		const input = host.querySelector(`input`)!
		const button = host.querySelector(`button`)!
		const root = hydrate(setup, host, { store: silo.store })
		roots.push(root)
		expect(host.querySelector(`input`)).toBe(input)
		expect(input.id).toBe(`island-0`)
		button.click()
		root.flush()
		expect(input.value).toBe(`1`)
		expect(button.textContent).toBe(`1`)
		root.dispose()
		expect(cleanup).toHaveBeenCalledTimes(2)
	})
	it(`escapes content, handles SVG and repairs mismatches while preserving subscriptions`, () => {
		const { silo, countAtom, host } = fixture()
		function App() {
			const getCount = useGetter(countAtom)
			return (
				<svg viewBox="0 0 10 10">
					<text aria-label={`"<script>`}>
						{`<&`}
						{getCount()}HTML
					</text>
				</svg>
			)
		}
		const setup = () => <App />
		const html = renderToString(setup, { store: silo.store, idPrefix: `svg` })
		expect(html).toContain(`&lt;&amp;`)
		host.innerHTML = html
		const root = hydrate(setup, host, { store: silo.store })
		roots.push(root)
		expect(host.querySelector(`svg`)!.namespaceURI).toBe(
			`http://www.w3.org/2000/svg`,
		)
		root.dispose()
		host.innerHTML = html.replace(`HTML`, `mismatch`)
		const warning = vi.spyOn(console, `warn`).mockImplementation(() => {})
		const repaired = hydrate(setup, host, { store: silo.store })
		expect(host.textContent).toBe(`<&0HTML`)
		expect(warning).toHaveBeenCalledOnce()
		repaired.dispose()
		expect(silo.store.atoms.get(countAtom.key)!.subject.subscribers.size).toBe(0)
		warning.mockRestore()
	})
})

it(`reports DOM ownership and active reads for each inspected component lifetime`, () => {
	const { silo, countAtom, host } = fixture()
	const stopRead = vi.fn(),
		dispose = vi.fn()
	const region = {
		component: vi.fn(),
		node: vi.fn(),
		subscribe: vi.fn(() => stopRead),
	}
	const component = vi.fn(() => region)
	const inspectPage = vi.fn(() => ({
		component,
		node: vi.fn(),
		subscribe: vi.fn(),
		dispose,
	}))
	function Counter() {
		const read = useGetter(countAtom)
		return <strong>{read()}</strong>
	}
	// Anonymous render functions still receive a usable inspection label.
	const Anonymous = () => <i />
	Object.defineProperty(Anonymous, `name`, { value: `` })
	const root = render(
		() => (
			<>
				<Counter />
				<Anonymous />
			</>
		),
		host,
		{ store: silo.store, inspectPage },
	)
	expect(inspectPage).toHaveBeenCalledWith(host, silo.store)
	expect(component).toHaveBeenCalledWith(`Component`)
	expect(component).toHaveBeenCalledWith(`Counter`)
	expect(region.node).toHaveBeenCalledWith(host.querySelector(`strong`))
	expect(region.subscribe).toHaveBeenCalledWith(silo.store, countAtom.key)
	root.dispose()
	expect(stopRead).toHaveBeenCalledTimes(1)
	expect(dispose).toHaveBeenCalledTimes(1)
})
