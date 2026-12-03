import assert from "node:assert/strict"
import { test } from "node:test"

import * as Spa from "@atom.io/spa"
import {
	hydrate,
	onCleanup,
	render,
	useGetter,
	useId,
	useLoadable,
	useRef,
	useSetter,
	useStore,
	useTimeline,
} from "@atom.io/spa"
import type { AstroStoreContext } from "@atom.io/spa/astro"
import astro from "@atom.io/spa/astro"
import astroClient from "@atom.io/spa/astro-client"
import astroServer from "@atom.io/spa/astro-server"
import { mapChildren } from "@atom.io/spa/children"
import { jsx, jsxDEV } from "@atom.io/spa/jsx-dev-runtime"
import { renderToString } from "@atom.io/spa/server"
import spa from "@atom.io/spa/vite"
import type { Loadable } from "atom.io"
import { scopeFamily, Silo } from "atom.io"
import { Window } from "happy-dom"

await test(`compiled named function expressions use their external component bindings`, async () => {
	for (const source of [
		`export const App = function View() { return <p>named expression</p> }`,
		`export default (function View() { return <p>named expression</p> })`,
		`export default function View() { return <p>named expression</p> }`,
	]) {
		const plugin = spa()
		const output = (plugin.transform as Function)(source, `/src/App.tsx`)
		const code = output.code.replaceAll(
			`@atom.io/spa/jsx-runtime`,
			import.meta.resolve(`@atom.io/spa/jsx-runtime`),
		)
		const module = await import(
			`data:text/javascript;base64,${Buffer.from(code).toString(`base64`)}`
		)
		const component = module.App ?? module.default
		assert.equal(await astroServer.check.call({}, component, {}, {}), true)
		assert.match(renderToString(component), /named expression/)
	}
})

await test(`Astro prepares async stores with host context and disposes their resources`, async () => {
	const contexts: AstroStoreContext[] = []
	let cleanups = 0
	const App = Object.assign(() => jsx(`p`, { children: `prepared` }), {
		async createStore(_props: object, context: AstroStoreContext) {
			contexts.push(context)
			context.onCleanup(() => {
				cleanups++
			})
			await Promise.resolve()
			return new Silo({
				name: `prepared`,
				lifespan: `ephemeral`,
				isProduction: true,
			}).store
		},
	})
	const result = await astroServer.renderToStaticMarkup.call(
		{} as any,
		App,
		{},
		{},
	)
	assert.equal(contexts[0].element, undefined)
	assert.equal(contexts[0].signal.aborted, true)
	assert.equal(cleanups, 1)
	const window = new Window()
	const host = window.document.createElement(`div`) as unknown as HTMLElement
	host.innerHTML = result.html
	const paragraph = host.querySelector(`p`)
	await astroClient(host)(App, {}, {}, { client: `load` })
	assert.equal(contexts[1].element, host)
	assert.equal(contexts[1].signal.aborted, false)
	assert.equal(host.querySelector(`p`), paragraph)
	host.dispatchEvent(new window.Event(`astro:unmount`) as unknown as Event)
	assert.equal(contexts[1].signal.aborted, true)
	assert.equal(cleanups, 2)
})

await test(`public API exposes the current store without exporting untrack`, () => {
	assert.equal(typeof Spa.useStore, `function`)
	assert.equal(`untrack` in Spa, false)
})

await test(`the child composition entrypoint recognizes the packed Fragment`, () => {
	const children = mapChildren(
		() => jsx(Spa.Fragment, { children: [`one`, `two`] }),
		(child) => jsx(`li`, { children: child }),
	)
	const html = renderToString(() => jsx(`ul`, { children }))
	assert.equal(html.match(/<li>/g)?.length, 2)
})

await test(`packed runtime shares ownership across public entries, hydrates, updates, and disposes`, () => {
	const window = new Window()
	const host = window.document.createElement(`div`) as unknown as HTMLDivElement
	const silo = new Silo({
		name: `consumer`,
		lifespan: `ephemeral`,
		isProduction: true,
	})
	const countAtom = silo.atom<number>({ key: `count`, default: 1 })
	let setups = 0,
		cleanups = 0
	const App = () => {
		assert.equal(useStore(), silo.store)
		setups++
		onCleanup(() => {
			cleanups++
		})
		const getCount = useGetter(countAtom),
			id = useId()
		return jsx(`output`, { id, children: getCount })
	}
	host.innerHTML = renderToString(() => jsx(App, {}), {
		store: silo.store,
		idPrefix: `consumer`,
	})
	const output = host.querySelector(`output`)!
	const root = hydrate(() => jsxDEV(App, {}), host, { store: silo.store })
	assert.equal(host.querySelector(`output`), output)
	assert.equal(output.id, `consumer-0`)
	silo.setState(countAtom, 2)
	root.flush()
	assert.equal(output.textContent, `2`)
	assert.equal(setups, 2)
	root.dispose()
	assert.equal(cleanups, 2)
	assert.equal(host.childNodes.length, 0)
	const mounted = render(() => jsx(App, {}), host, { store: silo.store })
	mounted.dispose()
})
await test(`packed compiler and Astro adapters expose working entrypoints`, async () => {
	const plugin = spa()
	const result = (plugin.transform as Function)(
		`export default () => <p>{read()}</p>`,
		`App.tsx`,
	)
	assert.match(result.code, /\(\) => \(read\(\)\)/)
	assert.match(result.code, /spa = true/)
	assert.equal(astro().name, `spa`)
	assert.equal(typeof astroClient, `function`)
	assert.equal(
		await (astroServer.check as Function)(
			Object.assign(() => null, { spa: true }),
		),
		true,
	)
})

await test(`packed loadable accessor resolves async state in its root store`, async () => {
	const host = new Window().document.createElement(
		`section`,
	) as unknown as HTMLElement
	const silo = new Silo({
		name: `loadable-consumer`,
		lifespan: `ephemeral`,
		isProduction: true,
	})
	const deferred = Promise.withResolvers<string>()
	const loadableAtom = silo.atom<Loadable<string>>({
		key: `loadable`,
		default: () => deferred.promise,
	})
	const root = render(
		() => {
			const value = useLoadable(loadableAtom, `pending`)
			return jsx(`output`, { children: () => value().value })
		},
		host,
		{ store: silo.store },
	)
	try {
		assert.equal(host.textContent, `pending`)
		deferred.resolve(`ready`)
		await new Promise<void>((resolve) => setTimeout(resolve, 0))
		root.flush()
		assert.equal(host.textContent, `ready`)
	} finally {
		root.dispose()
	}
	assert.equal(
		silo.store.atoms.get(loadableAtom.key)!.subject.subscribers.size,
		0,
	)
})

await test(`packed family hooks bind keyed state, refs, and history`, () => {
	const host = new Window().document.createElement(
		`section`,
	) as unknown as HTMLElement
	const silo = new Silo({
		name: `family-consumer`,
		lifespan: `ephemeral`,
		isProduction: true,
	})
	const countAtoms = silo.atomFamily<number, number>({
		key: `count`,
		default: 0,
	})
	const elementAtoms = silo.atomFamily<HTMLButtonElement | null, number>({
		key: `element`,
		default: null,
	})
	const historyTimelines = silo.timelineFamily<number>({
		key: `history`,
		scope: [scopeFamily(countAtoms, { timelineKey: (key) => key })],
	})
	const root = render(
		() => {
			const getCount = useGetter(countAtoms, 0)
			const setCount = useSetter(countAtoms, 0)
			const ref = useRef(elementAtoms, 0)
			const history = useTimeline(historyTimelines, 0)
			return jsx(`button`, {
				ref,
				onClick: () => {
					setCount((value) => value + 1)
				},
				children: () => `${getCount()}:${history.getCursor()}`,
			})
		},
		host,
		{ store: silo.store },
	)
	try {
		silo.clearTimeline(historyTimelines, 0)
		root.flush()
		const button = host.querySelector(`button`)!
		assert.equal(silo.getState(elementAtoms, 0), button)
		button.click()
		root.flush()
		assert.equal(host.textContent, `1:1`)
		silo.undo(historyTimelines, 0)
		root.flush()
		assert.equal(host.textContent, `0:0`)
	} finally {
		root.dispose()
	}
	assert.equal(silo.getState(elementAtoms, 0), null)
	const history = silo.findTimeline(historyTimelines, 0)
	assert.equal(
		silo.store.timelines.get(history.key)!.subject.subscribers.size,
		0,
	)
})
