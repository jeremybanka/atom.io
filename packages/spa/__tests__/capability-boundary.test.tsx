import { Silo } from "atom.io"
import { expect, it, vi } from "vitest"

import { CapabilityBoundary } from "../src/capability-boundary.ts"
import type { Capability } from "../src/index.ts"
import { hydrate, render, Root, useGetter, useId } from "../src/index.ts"
import { jsx } from "../src/jsx-runtime.ts"
import { createPresence } from "../src/presence.ts"
import { createSceneRenderer } from "../src/renderer.ts"
import { renderToString } from "../src/server.ts"

function makeSilo(name: string) {
	return new Silo({ name, lifespan: `ephemeral`, isProduction: true })
}

function capabilityFixture(namespace: string) {
	const update = vi.fn()
	const dispose = vi.fn()
	const attach = vi.fn(() => ({ update, dispose }))
	const capability: Capability = { namespace, attach }
	return { capability, attach, update, dispose }
}

it(`uses the nearest inherited capability and keeps reactive caller children through SSR and hydration`, () => {
	const silo = makeSilo(`library-document`)
	const expandedAtom = silo.atom<boolean>({ key: `expanded`, default: false })
	const app = capabilityFixture(`app`)
	const scoped = capabilityFixture(`app`)
	const fallback = capabilityFixture(`app`)
	const local = capabilityFixture(`library`)
	const duplicate = capabilityFixture(`library`)
	const libraryCapabilities = [
		fallback.capability,
		local.capability,
		duplicate.capability,
	]

	function Panel() {
		const getExpanded = useGetter(expandedAtom)
		const id = useId()
		return (
			<CapabilityBoundary capabilities={libraryCapabilities}>
				<aside
					id={id}
					{...{ "library:value": getExpanded() ? `expanded` : `collapsed` }}
				/>
				<CapabilityBoundary capabilities={[fallback.capability]}>
					{getExpanded() ? (
						<output {...{ "app:value": `expanded` }}>More</output>
					) : (
						<span {...{ "app:value": `collapsed` }}>Less</span>
					)}
				</CapabilityBoundary>
			</CapabilityBoundary>
		)
	}
	const setup = () => (
		<main>
			<Root
				capabilities={[scoped.capability]}
				store={silo.store}
				idPrefix="document"
			>
				<Panel />
			</Root>
			<output id="outside" {...{ "app:value": `outside` }} />
		</main>
	)
	const options = { capabilities: [app.capability] }
	const host = document.createElement(`div`)
	host.innerHTML = renderToString(setup, options)
	expect(host.innerHTML).not.toMatch(/(app|library):value/)
	expect(scoped.attach).not.toHaveBeenCalled()
	expect(local.attach).not.toHaveBeenCalled()
	const serverPanel = host.querySelector(`aside`)!
	expect(serverPanel.id).toBe(`document-0`)
	const root = hydrate(setup, host, options)
	expect(host.querySelector(`aside`)).toBe(serverPanel)
	expect(local.update).toHaveBeenLastCalledWith({ value: `collapsed` })
	expect(scoped.update).toHaveBeenLastCalledWith({ value: `collapsed` })
	expect(app.update).toHaveBeenLastCalledWith({ value: `outside` })
	expect(fallback.attach).not.toHaveBeenCalled()
	expect(duplicate.attach).not.toHaveBeenCalled()

	silo.setState(expandedAtom, true)
	root.flush()
	expect(host.querySelector(`span`)).toBeNull()
	expect(host.querySelector(`output:not(#outside)`)?.textContent).toBe(`More`)
	expect(scoped.update).toHaveBeenLastCalledWith({ value: `expanded` })
	expect(local.update).toHaveBeenLastCalledWith({ value: `expanded` })
	root.dispose()
	expect(scoped.dispose).toHaveBeenCalledTimes(2)
	expect(app.dispose).toHaveBeenCalledOnce()
	expect(local.dispose).toHaveBeenCalledOnce()
	expect(() =>
		renderToString(() => <aside {...{ "library:value": `outside` }} />, options),
	).toThrow(`capability "library" is not registered`)
})

it(`adds a boundary capability in the current flush and retires it after its exit`, async () => {
	const silo = makeSilo(`library-presence`)
	const visibleAtom = silo.atom<boolean>({ key: `visible`, default: false })
	const phaseAtom = silo.atom<number>({ key: `phase`, default: 0 })
	const appCommit = vi.fn()
	const localCommit = vi.fn()
	const beforeApp = vi.fn(() => appCommit)
	const beforeLocal = vi.fn(() => localCommit)
	const released = vi.fn()
	const exit = Promise.withResolvers<void>()
	const app: Capability = {
		...capabilityFixture(`app`).capability,
		presence: createPresence,
		beforeUpdate: beforeApp,
	}
	const local: Capability = {
		namespace: `local`,
		presence: createPresence,
		beforeUpdate: beforeLocal,
		attach: () => ({
			update() {},
			dispose: released,
			exit: () => ({ finished: exit.promise, cancel() {} }),
		}),
	}
	function App() {
		const getVisible = useGetter(visibleAtom)
		const getPhase = useGetter(phaseAtom)
		return (
			<main data-phase={getPhase()}>
				{getVisible() && (
					<CapabilityBoundary capabilities={[local]}>
						<aside {...{ "local:exit": true }} />
					</CapabilityBoundary>
				)}
			</main>
		)
	}
	const host = document.createElement(`div`)
	const root = render(() => <App />, host, {
		capabilities: [app],
		store: silo.store,
	})
	silo.setState(visibleAtom, true)
	root.flush()
	expect(beforeLocal).toHaveBeenCalledOnce()
	expect(localCommit).toHaveBeenCalledOnce()
	expect(beforeApp).toHaveBeenCalledOnce()
	expect(appCommit).toHaveBeenCalledOnce()

	const panel = host.querySelector(`aside`)!
	silo.setState(visibleAtom, false)
	root.flush()
	expect(panel.hasAttribute(`inert`)).toBe(true)
	expect(released).not.toHaveBeenCalled()
	exit.resolve()
	await exit.promise
	expect(host.querySelector(`aside`)).toBeNull()
	expect(released).toHaveBeenCalledOnce()

	silo.setState(phaseAtom, 1)
	root.flush()
	expect(beforeApp).toHaveBeenCalledTimes(3)
	expect(beforeLocal).toHaveBeenCalledTimes(2)
	expect(localCommit).toHaveBeenCalledTimes(2)
	root.dispose()
})

it(`inherits both sets of capabilities into scene mounts under the boundary`, () => {
	const app = capabilityFixture(`app`)
	const library = capabilityFixture(`library`)
	const viewport = capabilityFixture(`viewport`)
	const scene = createSceneRenderer({
		create: (type) => ({ type }),
		update() {},
		children() {},
		destroy() {},
	})
	function Scene() {
		scene.mount(
			() =>
				jsx(`item`, {
					"app:level": 2,
					"library:scale": 3,
					"viewport:zoom": 4,
				}),
			{
				type: `parent`,
			},
		)
		return null
	}

	const host = document.createElement(`div`)
	const root = render(
		() => (
			<CapabilityBoundary capabilities={[library.capability]}>
				<CapabilityBoundary capabilities={[viewport.capability]}>
					<Scene />
				</CapabilityBoundary>
			</CapabilityBoundary>
		),
		host,
		{ capabilities: [app.capability] },
	)
	expect(app.update).toHaveBeenCalledExactlyOnceWith({ level: 2 })
	expect(library.update).toHaveBeenCalledExactlyOnceWith({ scale: 3 })
	expect(viewport.update).toHaveBeenCalledExactlyOnceWith({ zoom: 4 })
	root.dispose()
	expect(app.dispose).toHaveBeenCalledOnce()
	expect(library.dispose).toHaveBeenCalledOnce()
	expect(viewport.dispose).toHaveBeenCalledOnce()
})
