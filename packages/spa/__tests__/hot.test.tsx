import { atom, atomFamily, Silo, timeline } from "atom.io"
import { expect, it, vi } from "vitest"

import astroClient from "../src/astro-client.ts"
import type { AstroStoreContext, Island } from "../src/astro-shared.ts"
import { island } from "../src/astro-shared.ts"
import { createRoot, dispose, within } from "../src/core.ts"
import {
	onRootDispose,
	queueBunRefresh,
	queueBunState,
	refresh,
	registerComponent,
	trackRoot,
} from "../src/hot.ts"
import {
	hydrate,
	onCleanup,
	onMount,
	render,
	useGetter,
	useId,
	useRef,
	useSetter,
	useTimeline,
} from "../src/index.ts"
import { jsx } from "../src/jsx-runtime.ts"
import { createSceneRenderer } from "../src/renderer.ts"
import { renderToString } from "../src/server.ts"

it.each([`load`, `only`])(
	`preserves Astro %s island props, slots and resources through repeated hot updates`,
	async (client) => {
		const silo = new Silo({
			name: `hot-astro-${client}`,
			lifespan: `ephemeral`,
			isProduction: true,
		})
		const countAtom = silo.atom<number>({ key: `count`, default: 7 })
		const preparedCleanup = vi.fn(),
			viewCleanup = vi.fn()
		let context!: AstroStoreContext
		const implementation = (version: string) => (props: any) => {
			const getCount = useGetter(countAtom)
			onCleanup(viewCleanup)
			return (
				<p>
					{version}:{props.label}:{getCount()}:{props.children}
				</p>
			)
		}
		const id = `astro-${client}`
		const App: Island = registerComponent(id, `default`, implementation(`v1`))
		App.createStore = vi.fn((_, next) => {
			context = next
			next.onCleanup(preparedCleanup)
			return silo.store
		})
		const host = document.createElement(`main`)
		const props = { label: `initial` },
			slots = { default: `<b>slot</b>` }
		if (client === `load`) {
			host.innerHTML = renderToString(() => () => island(App, props, slots), {
				store: silo.store,
			})
			viewCleanup.mockClear()
		}
		const hydrateIsland = astroClient(host)
		await hydrateIsland(App, props, slots, { client })
		const subscribers = silo.store.atoms.get(countAtom.key)!.subject.subscribers
			.size
		try {
			registerComponent(id, `default`, implementation(`v2`))
			refresh(id)
			expect(host.textContent).toBe(`v2:initial:7:slot`)
			expect(context.signal.aborted).toBe(false)
			expect(preparedCleanup).not.toHaveBeenCalled()
			await hydrateIsland(
				App,
				{ label: `updated` },
				{ default: `<i>new slot</i>` },
				{ client },
			)
			silo.setState(countAtom, 9)
			registerComponent(id, `default`, implementation(`v3`))
			refresh(id)
			expect(host.textContent).toBe(`v3:updated:9:new slot`)
			expect(App.createStore).toHaveBeenCalledOnce()
			expect(viewCleanup).toHaveBeenCalledTimes(2)
			expect(preparedCleanup).not.toHaveBeenCalled()
			expect(silo.store.atoms.get(countAtom.key)!.subject.subscribers.size).toBe(
				subscribers,
			)
		} finally {
			host.dispatchEvent(new Event(`astro:unmount`))
		}
		expect(context.signal.aborted).toBe(true)
		expect(preparedCleanup).toHaveBeenCalledOnce()
		expect(viewCleanup).toHaveBeenCalledTimes(3)
		expect(host.childNodes).toHaveLength(0)
		expect(silo.store.atoms.get(countAtom.key)!.subject.subscribers.size).toBe(0)
		expect(
			[...silo.store.atoms.keys()].some((key) =>
				key.startsWith(`🔍 spa islands`),
			),
		).toBe(false)
		refresh(id)
		expect(host.childNodes).toHaveLength(0)
	},
)

it(`retains Astro preparation through a failed hot setup and releases it after recovery`, async () => {
	const silo = new Silo({
		name: `hot-astro-recovery`,
		lifespan: `ephemeral`,
		isProduction: true,
	})
	const cleaned = vi.fn()
	let context!: AstroStoreContext
	const App: Island = registerComponent(`astro-recovery`, `default`, () => (
		<p>ready</p>
	))
	App.createStore = (_, next) => {
		context = next
		next.onCleanup(cleaned)
		return silo.store
	}
	const host = document.createElement(`main`)
	await astroClient(host)(App, {}, {}, { client: `only` })
	try {
		registerComponent(`astro-recovery`, `default`, () => {
			throw new Error(`broken island edit`)
		})
		refresh(`astro-recovery`)
		expect(host.querySelector(`[data-spa-hot-error]`)!.textContent).toContain(
			`broken island edit`,
		)
		expect(context.signal.aborted).toBe(false)
		expect(cleaned).not.toHaveBeenCalled()
		registerComponent(`astro-recovery`, `default`, () => <p>recovered</p>)
		refresh(`astro-recovery`)
		expect(host.textContent).toBe(`recovered`)
	} finally {
		host.dispatchEvent(new Event(`astro:unmount`))
	}
	expect(cleaned).toHaveBeenCalledOnce()
	expect(host.childNodes).toHaveLength(0)
})

it(`refreshes separate roots against their original stores, preserving families, history, IDs and subscriber counts`, () => {
	const first = new Silo({
		name: `hot-first`,
		lifespan: `ephemeral`,
		isProduction: true,
	})
	const second = new Silo({
		name: `hot-second`,
		lifespan: `ephemeral`,
		isProduction: true,
	})
	const countAtom = atom<number>({ key: `count`, default: 0 })
	const memberAtoms = atomFamily<number, string>({
		key: `member`,
		default: 5,
	})
	const buttonAtom = atom<HTMLButtonElement | null>({
		key: `button`,
		default: null,
	})
	const historyTimeline = timeline({ key: `history`, scope: [countAtom] })
	first.install([countAtom, memberAtoms, buttonAtom, historyTimeline])
	second.install([countAtom, memberAtoms, buttonAtom, historyTimeline])
	second.setState(countAtom, 10)
	first.inspectTimeline(historyTimeline)
	const persistentSubscribers = first.store.atoms.get(countAtom.key)!.subject
		.subscribers.size
	const cleanup = vi.fn()
	const histories = new Map<string, ReturnType<typeof useTimeline>>()
	const implementation =
		(version: string, step: number) => (props: { label: string }) => {
			const getCount = useGetter(countAtom),
				setCount = useSetter(countAtom)
			const getMember = useGetter(memberAtoms, `keep`)
			const ref = useRef(buttonAtom),
				history = useTimeline(historyTimeline)
			const id = useId()
			histories.set(props.label, history)
			onCleanup(() => {
				cleanup(props.label)
			})
			return (
				<button
					id={id}
					ref={ref}
					onClick={() => {
						setCount((value) => value + step)
					}}
				>
					{version}:{props.label}:{getCount()}:{getMember()}:
					{history.getCursor()}
				</button>
			)
		}
	const App = registerComponent(`stores`, `default`, implementation(`old`, 1))
	const host = document.createElement(`main`)
	const a = render(() => <App label="a" />, host, { store: first.store })
	const divider = document.createElement(`hr`)
	host.append(divider)
	const b = render(() => <App label="b" />, host, { store: second.store })
	const old = [...host.querySelectorAll(`button`)]
	try {
		old[0].click()
		a.flush()
		first.setState(memberAtoms, `keep`, 9)
		a.flush()
		const cursors = [...histories.values()].map((history) => history.getCursor())
		const subscribers = [first, second].map(
			(silo) => silo.store.atoms.get(countAtom.key)!.subject.subscribers.size,
		)
		expect(
			registerComponent(`stores`, `default`, implementation(`new`, 2)),
		).toBe(App)
		refresh(`unrelated`)
		expect(cleanup).not.toHaveBeenCalled()
		refresh(`stores`)
		const buttons = [...host.querySelectorAll(`button`)]
		expect([...host.children]).toEqual([buttons[0], divider, buttons[1]])
		expect(buttons.map((button) => button.id)).toEqual(
			old.map((button) => button.id),
		)
		expect(buttons[0].textContent).toBe(`new:a:1:9:${cursors[0]}`)
		expect(buttons[1].textContent).toBe(`new:b:10:5:${cursors[1]}`)
		expect(cleanup.mock.calls).toEqual([[`a`], [`b`]])
		expect(
			[first, second].map(
				(silo) => silo.store.atoms.get(countAtom.key)!.subject.subscribers.size,
			),
		).toEqual(subscribers)
		expect(first.getState(buttonAtom)).toBe(buttons[0])
		old[0].click()
		a.flush()
		expect(first.getState(countAtom)).toBe(1)
		buttons[0].click()
		a.flush()
		expect(first.getState(countAtom)).toBe(3)
		histories.get(`a`)!.undo()
		a.flush()
		expect(first.getState(countAtom)).toBe(1)
	} finally {
		a.dispose()
		a.dispose()
		b.dispose()
	}
	refresh(`stores`)
	expect(first.getState(buttonAtom)).toBeNull()
	expect(first.store.atoms.get(countAtom.key)!.subject.subscribers.size).toBe(
		persistentSubscribers,
	)
	expect(cleanup).toHaveBeenCalledTimes(4)
})

it(`retains an implicit store and refreshes hydrated roots without hydrating again`, () => {
	const hotCountAtom = atom<number>({ key: `hotCount`, default: 0 })
	const component = (version: string) => () => {
		const getHotCount = useGetter(hotCountAtom),
			setHotCount = useSetter(hotCountAtom)
		return (
			<button
				onClick={() => {
					setHotCount((value) => value + 1)
				}}
			>
				{version}:{getHotCount()}
			</button>
		)
	}
	const App = registerComponent(`hydrated`, `default`, component(`old`))
	const host = document.createElement(`main`)
	host.innerHTML = renderToString(() => <App />)
	const original = host.querySelector(`button`)
	const root = hydrate(() => <App />, host)
	try {
		expect(host.querySelector(`button`)).toBe(original)
		original!.click()
		root.flush()
		registerComponent(`hydrated`, `default`, component(`new`))
		refresh(`hydrated`)
		expect(host.textContent).toBe(`new:1`)
	} finally {
		root.dispose()
	}
	expect(host.childNodes).toHaveLength(0)
})

it(`tracks components mounted after setup and keeps later siblings in place`, () => {
	const silo = new Silo({
		name: `late`,
		lifespan: `ephemeral`,
		isProduction: true,
	})
	const showAtom = silo.atom<boolean>({ key: `show`, default: false })
	const App = registerComponent(`late`, `App`, () => <span>old</span>)
	const host = document.createElement(`main`)
	const root = render(
		() => {
			const getShow = useGetter(showAtom)
			return <div>{getShow() && <App />}</div>
		},
		host,
		{ store: silo.store },
	)
	const sibling = document.createElement(`hr`)
	host.append(sibling)
	try {
		silo.setState(showAtom, true)
		root.flush()
		registerComponent(`late`, `App`, () => <span>new</span>)
		refresh(`late`)
		expect(host.textContent).toBe(`new`)
		expect(host.lastElementChild).toBe(sibling)
	} finally {
		root.dispose()
	}
})

it(`refreshes nested roots once when a parent replaces the child root`, () => {
	const childCleanup = vi.fn(),
		parentCleanup = vi.fn()
	const Child = registerComponent(`nested`, `Child`, () => {
		onCleanup(childCleanup)
		return <b>child</b>
	})
	const Parent = registerComponent(`nested`, `Parent`, () => {
		let host!: HTMLElement
		onCleanup(parentCleanup)
		onMount(() => {
			const child = render(() => <Child />, host)
			onCleanup(child.dispose)
		})
		return (
			<section
				ref={(element) => {
					if (element) host = element
				}}
			/>
		)
	})
	const host = document.createElement(`main`)
	const root = render(() => <Parent />, host)
	try {
		refresh(`nested`)
		expect(childCleanup).toHaveBeenCalledOnce()
		expect(parentCleanup).toHaveBeenCalledOnce()
		expect(host.textContent).toBe(`child`)
	} finally {
		root.dispose()
	}
	expect(childCleanup).toHaveBeenCalledTimes(2)
})

it(`shows failed hot setup without losing the store and recovers on the next edit`, () => {
	const silo = new Silo({
		name: `recovery`,
		lifespan: `ephemeral`,
		isProduction: true,
	})
	const countAtom = silo.atom<number>({ key: `count`, default: 7 })
	const onError = vi.fn(),
		cleanup = vi.fn()
	const good = () => {
		const getCount = useGetter(countAtom)
		onCleanup(cleanup)
		return <p>{getCount()}</p>
	}
	const App = registerComponent(`recovery`, `default`, good)
	const host = document.createElement(`main`)
	const root = render(() => <App />, host, { store: silo.store, onError })
	try {
		registerComponent(`recovery`, `default`, () => {
			throw new Error(`broken edit`)
		})
		refresh(`recovery`)
		expect(cleanup).toHaveBeenCalledOnce()
		expect(host.querySelector(`[data-spa-hot-error]`)!.textContent).toContain(
			`broken edit`,
		)
		expect(onError).toHaveBeenCalledOnce()
		registerComponent(`recovery`, `default`, good)
		refresh(`recovery`)
		expect(host.textContent).toBe(`7`)
		expect(silo.store.atoms.get(countAtom.key)!.subject.subscribers.size).toBe(1)
	} finally {
		root.dispose()
	}
})

it(`refreshes standalone scene roots, reports failures without a DOM, and cleans old nodes`, () => {
	type SceneNode = { children: SceneNode[]; x?: number }
	const silo = new Silo({
		name: `hot-scene`,
		lifespan: `ephemeral`,
		isProduction: true,
	})
	const countAtom = silo.atom<number>({ key: `count`, default: 3 })
	const destroyed = vi.fn(),
		onError = vi.fn()
	const renderer = createSceneRenderer<SceneNode>({
		create: () => ({ children: [] }),
		update(node, props) {
			node.x = props[`x`]
		},
		children(parent, children) {
			parent.children = children
		},
		destroy: destroyed,
	})
	const view = (scale: number) => () => {
		const getCount = useGetter(countAtom)
		return jsx(`group`, {
			get x() {
				return getCount() * scale
			},
		})
	}
	const App = registerComponent(`scene`, `default`, view(1))
	const parent: SceneNode = { children: [] }
	const root = renderer.render(() => <App />, parent, {
		store: silo.store,
		onError,
	})
	try {
		registerComponent(`scene`, `default`, view(2))
		refresh(`scene`)
		expect(parent.children[0].x).toBe(6)
		expect(destroyed).toHaveBeenCalledOnce()
		registerComponent(`scene`, `default`, () => {
			throw new Error(`scene edit`)
		})
		refresh(`scene`)
		expect(
			document.querySelector(`[data-spa-hot-error]`)!.textContent,
		).toContain(`scene edit`)
		vi.stubGlobal(`document`, undefined)
		try {
			refresh(`scene`)
		} finally {
			vi.unstubAllGlobals()
		}
		expect(onError).toHaveBeenCalledTimes(2)
		registerComponent(`scene`, `default`, view(3))
		refresh(`scene`)
		expect(parent.children[0].x).toBe(9)
	} finally {
		root.dispose()
	}
})

it(`keeps ordinary component calls usable outside a managed root and unregisters failed initial mounts`, () => {
	const App = registerComponent(`ordinary`, `default`, () => <p>ordinary</p>)
	expect(App().type).toBe(`p`)
	const root = createRoot()
	trackRoot(root)
	const cleanup = vi.fn()
	within(root, () => {
		onRootDispose(cleanup)
	})
	expect(within(root, App).type).toBe(`p`)
	dispose(root)
	expect(cleanup).toHaveBeenCalledOnce()
	const failed = registerComponent(`initial-failure`, `default`, () => {
		throw new Error(`initial`)
	})
	expect(() =>
		render(() => jsx(failed, {}), document.createElement(`main`)),
	).toThrow(`initial`)
	expect(() => {
		refresh(`initial-failure`)
	}).not.toThrow()
})

it(`recovers a view when its host content was removed externally`, () => {
	const App = registerComponent(`external`, `default`, () => <p>restored</p>)
	const host = document.createElement(`main`)
	const root = render(() => <App />, host)
	try {
		host.replaceChildren()
		refresh(`external`)
		expect(host.textContent).toBe(`restored`)
	} finally {
		root.dispose()
	}
})

it(`keeps standalone production scene rendering free of the hot manager`, () => {
	vi.stubEnv(`DEV`, false)
	try {
		type Node = { children: Node[] }
		const renderer = createSceneRenderer<Node>({
			create: () => ({ children: [] }),
			update() {},
			children(parent, children) {
				parent.children = children
			},
			destroy() {},
		})
		const parent: Node = { children: [] }
		const mounted: Node = { children: [] }
		const root = renderer.render(() => {
			renderer.mount(() => jsx(`child`, {}), mounted)
			expect(() => {
				renderer.mount(() => {
					throw new Error(`setup`)
				}, mounted)
			}).toThrow(`setup`)
			return jsx(`group`, {})
		}, parent)
		expect(mounted.children).toHaveLength(1)
		expect(parent.children).toHaveLength(1)
		root.dispose()
		expect(parent.children).toHaveLength(0)
	} finally {
		vi.unstubAllEnvs()
	}
})

it(`leaves the production hot entry inert`, async () => {
	vi.stubEnv(`DEV`, false)
	vi.resetModules()
	try {
		const production = await import(`../src/hot.ts`)
		const component = () => null
		expect(production.registerComponent(`prod`, `default`, component)).toBe(
			component,
		)
		production.refresh(`prod`)
		production.trackRoot({} as ReturnType<typeof createRoot>)
		const core = await import(`../src/core.ts`)
		const root = core.createRoot()
		const cleanup = vi.fn()
		core.within(root, () => {
			production.onRootDispose(cleanup)
		})
		core.dispose(root)
		expect(cleanup).toHaveBeenCalledOnce()
		const handle = { dispose() {}, flush() {} }
		const factory = vi.fn(() => handle)
		expect(production.hotRoot(factory, {})).toBe(handle)
		expect(factory).toHaveBeenCalledWith({}, null)
	} finally {
		vi.unstubAllEnvs()
	}
})

function testSceneRenderer() {
	type Node = { children: Node[] }
	return createSceneRenderer<Node>({
		create: () => ({ children: [] }),
		update() {},
		children(parent, children) {
			parent.children = children
		},
		destroy() {},
	})
}

it(`refreshes shared nested scene consumers once and forgets their former dependencies`, () => {
	const scene = testSceneRenderer()
	const outer = { children: [] },
		inner = { children: [] },
		sibling = { children: [] }
	const clean = vi.fn(),
		hostCleanup = vi.fn()
	const leaf = () => {
		onCleanup(clean)
		return jsx(`leaf`, {})
	}
	const Leaf = registerComponent(`shared-scene`, `Leaf`, leaf)
	const Outer = registerComponent(`outer-scene`, `Outer`, () => {
		onMount(() => {
			scene.mount(() => <Leaf />, inner)
		})
		return <Leaf />
	})
	const root = render(() => {
		onCleanup(hostCleanup)
		onMount(() => {
			scene.mount(() => <Outer />, outer)
			scene.mount(() => <Leaf />, sibling)
		})
		return <input />
	}, document.createElement(`main`))
	try {
		const original = sibling.children[0]
		refresh(`shared-scene`)
		expect(clean).toHaveBeenCalledTimes(3)
		expect(sibling.children[0]).not.toBe(original)
		registerComponent(`outer-scene`, `Outer`, () => jsx(`empty`, {}))
		refresh(`outer-scene`)
		const replaced = outer.children[0]
		expect(inner.children).toHaveLength(0)
		refresh(`shared-scene`)
		expect(outer.children[0]).toBe(replaced)
		expect(hostCleanup).not.toHaveBeenCalled()
		registerComponent(`shared-scene`, `Leaf`, () => {
			onMount(() => {
				throw new Error(`bad scene mount`)
			})
			return jsx(`partial`, {})
		})
		refresh(`shared-scene`)
		expect(sibling.children).toHaveLength(0)
		expect(outer.children[0]).toBe(replaced)
		expect(hostCleanup).not.toHaveBeenCalled()
		registerComponent(`shared-scene`, `Leaf`, leaf)
		refresh(`shared-scene`)
		expect(sibling.children).toHaveLength(1)
	} finally {
		root.dispose()
	}
	refresh(`shared-scene`)
	expect(sibling.children).toHaveLength(0)
	expect(hostCleanup).toHaveBeenCalledOnce()
})

it(`retries a failed outer refresh when only the newly mounted inner module changes`, () => {
	const scene = testSceneRenderer()
	const outer = { children: [] },
		inner = { children: [] }
	const Outer = registerComponent(`retry-outer`, `Outer`, () => jsx(`leaf`, {}))
	const Inner = registerComponent(`retry-inner`, `Inner`, () => {
		onMount(() => {
			throw new Error(`inner mount failed`)
		})
		return jsx(`leaf`, {})
	})
	const root = render(() => {
		onMount(() => {
			scene.mount(() => <Outer />, outer)
		})
		return <input />
	}, document.createElement(`main`))
	try {
		registerComponent(`retry-outer`, `Outer`, () => {
			onMount(() => {
				scene.mount(() => <Inner />, inner)
			})
			return jsx(`leaf`, {})
		})
		refresh(`retry-outer`)
		expect(outer.children).toHaveLength(0)
		expect(inner.children).toHaveLength(0)
		registerComponent(`retry-inner`, `Inner`, () => jsx(`fixed`, {}))
		refresh(`retry-inner`)
		expect(outer.children).toHaveLength(1)
		expect(inner.children).toHaveLength(1)
		const recovered = outer.children[0]
		refresh(`retry-inner`)
		expect(outer.children[0]).toBe(recovered)
	} finally {
		root.dispose()
	}
})

it(`releases the DOM dependency after its last conditional consumer unmounts`, () => {
	const scene = testSceneRenderer()
	const parent = { children: [] }
	const silo = new Silo({
		name: `hot-conditional`,
		lifespan: `ephemeral`,
		isProduction: true,
	})
	const copiesAtom = silo.atom<number>({ key: `copies`, default: 2 })
	const Label = registerComponent(`conditional-shared`, `Label`, () =>
		jsx(`span`, {}),
	)
	const Shared = registerComponent(`conditional-shared`, `Shared`, () => Label())
	const host = document.createElement(`main`)
	const root = render(
		() => {
			const copies = useGetter(copiesAtom)
			onMount(() => {
				scene.mount(() => <Shared />, parent)
			})
			return (
				<>
					<input />
					{copies() > 0 && <Shared />}
					{copies() > 1 && <Shared />}
				</>
			)
		},
		host,
		{ store: silo.store },
	)
	try {
		expect(host.querySelectorAll(`span`)).toHaveLength(2)
		silo.setState(copiesAtom, 1)
		root.flush()
		const last = host.querySelector(`span`)
		refresh(`conditional-shared`)
		expect(host.querySelectorAll(`span`)).toHaveLength(1)
		expect(host.querySelector(`span`)).not.toBe(last)
		silo.setState(copiesAtom, 0)
		root.flush()
		expect(host.querySelector(`span`)).toBeNull()
		const input = host.querySelector(`input`)!
		input.value = `draft`
		const before = parent.children[0]
		refresh(`conditional-shared`)
		expect(parent.children).toHaveLength(1)
		expect(parent.children[0]).not.toBe(before)
		expect(host.querySelector(`input`)).toBe(input)
		expect(input.value).toBe(`draft`)
	} finally {
		root.dispose()
	}
})

it(`batches Bun patches, refreshing components before flushing their state`, () => {
	vi.useFakeTimers()
	const App = registerComponent(`bun-batch`, `App`, () => <span>old</span>)
	const host = document.createElement(`main`)
	const root = render(() => <App />, host)
	try {
		const seen: string[] = []
		const flush = vi.fn(() => seen.push(host.textContent!))
		registerComponent(`bun-batch`, `App`, () => <span>new</span>)
		queueBunState(flush)
		vi.advanceTimersByTime(20)
		queueBunRefresh(`bun-batch`)
		queueBunState(flush)
		vi.advanceTimersByTime(20)
		expect(flush).not.toHaveBeenCalled()
		expect(host.textContent).toBe(`old`)
		vi.advanceTimersByTime(10)
		expect(flush).toHaveBeenCalledOnce()
		expect(seen).toEqual([`new`])
		vi.advanceTimersByTime(100)
		expect(flush).toHaveBeenCalledOnce()
	} finally {
		root.dispose()
		vi.useRealTimers()
	}
})
