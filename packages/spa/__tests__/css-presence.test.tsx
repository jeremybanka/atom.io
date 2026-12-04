import { Silo } from "atom.io"
import { afterEach, expect, it, vi } from "vitest"

import { CapabilityBoundary } from "../src/capability-boundary.ts"
import { cssPresenceCapability } from "../src/css-presence.ts"
import { onMount, render, useGetter } from "../src/index.ts"

const enter = `data-spa-enter`
const exit = `data-spa-exit`

class AnimationProbe {
	public readonly done = Promise.withResolvers<void>()
	public readonly finished = this.done.promise
	public readonly playState: AnimationPlayState
	public readonly effect: { getComputedTiming: () => { endTime: number } } | null

	public constructor(
		endTime?: number,
		playState: AnimationPlayState = `running`,
	) {
		this.playState = playState
		this.effect =
			endTime === undefined
				? null
				: {
						getComputedTiming: () => ({ endTime }),
					}
	}
}
class CssAnimationProbe extends AnimationProbe {}
class CssTransitionProbe extends AnimationProbe {}

function fixture(owner = document, initialMount = false) {
	const element = owner.createElement(`section`)
	const capability = cssPresenceCapability()
	const binding = capability.attach({ kind: `dom`, node: element, initialMount })
	return { element, binding }
}

function reportAnimations(
	element: HTMLElement,
	before: AnimationProbe[],
	after: AnimationProbe[],
): void {
	Object.defineProperty(element, `getAnimations`, {
		value: () => (element.hasAttribute(exit) ? after : before),
	})
}

afterEach(() => vi.unstubAllGlobals())

it(`marks later entrances, clears disabled markers, and skips the first mount`, () => {
	const initial = fixture(document, true)
	initial.binding.update({ enter: true })
	expect(initial.element.hasAttribute(enter)).toBe(false)
	initial.binding.dispose()

	const later = fixture()
	later.binding.update({ enter: true })
	later.binding.update({ enter: true })
	expect(later.element.hasAttribute(enter)).toBe(true)
	later.binding.update({ enter: false })
	expect(later.element.hasAttribute(enter)).toBe(false)

	later.binding.update({ enter: true })
	expect(later.binding.exit!({ exit: false })).toBeUndefined()
	later.binding.update({ enter: true })
	expect(later.element.hasAttribute(enter)).toBe(false)
	expect(later.element.hasAttribute(exit)).toBe(false)
	later.binding.dispose()
})

it(`checks that CSS presence is attached to a DOM target with supported props`, () => {
	const capability = cssPresenceCapability()
	expect(() => capability.attach({ kind: `three`, node: {} })).toThrow(
		`requires a DOM element`,
	)
	const { binding } = fixture()
	expect(() => {
		binding.update({ unknown: true })
	}).toThrow(`unknown property css:unknown`)
})

it(`skips retention for documents without a window or an animation API`, () => {
	const detached = fixture(document.implementation.createHTMLDocument())
	expect(detached.element.ownerDocument.defaultView).toBeNull()
	expect(detached.binding.exit!({ exit: true })).toBeUndefined()

	const withoutApi = fixture()
	Object.defineProperty(withoutApi.element, `getAnimations`, {
		value: undefined,
	})
	expect(withoutApi.binding.exit!({ exit: true })).toBeUndefined()
})

it(`skips retention when the browser reports no eligible CSS effects`, () => {
	vi.stubGlobal(`CSSAnimation`, undefined)
	vi.stubGlobal(`CSSTransition`, undefined)
	const { element, binding } = fixture()
	reportAnimations(element, [], [new AnimationProbe(100)])
	expect(binding.exit!({ exit: true })).toBeUndefined()
	expect(element.hasAttribute(exit)).toBe(false)
})

it(`waits for newly started finite CSS effects to finish or cancel`, async () => {
	vi.stubGlobal(`CSSAnimation`, CssAnimationProbe)
	vi.stubGlobal(`CSSTransition`, CssTransitionProbe)
	const { element, binding } = fixture()
	const prior = new CssAnimationProbe(100)
	const keyframes = new CssAnimationProbe(100)
	const transition = new CssTransitionProbe(25)
	reportAnimations(
		element,
		[prior],
		[
			prior,
			keyframes,
			transition,
			new AnimationProbe(10),
			new CssAnimationProbe(10, `paused`),
			new CssAnimationProbe(),
			new CssAnimationProbe(Infinity),
			new CssAnimationProbe(0),
		],
	)
	binding.update({ enter: true, exit: true })
	const handle = binding.exit!({ exit: true })!
	expect(element.hasAttribute(enter)).toBe(false)
	expect(element.hasAttribute(exit)).toBe(true)
	const settled = vi.fn()
	void handle.finished.then(settled)
	keyframes.done.resolve()
	await keyframes.finished
	expect(settled).not.toHaveBeenCalled()
	transition.done.reject(new Error(`CSS transition canceled`))
	await handle.finished
	expect(settled).toHaveBeenCalledOnce()

	handle.cancel()
	expect(element.hasAttribute(exit)).toBe(false)
	binding.update({ enter: true })
	expect(element.hasAttribute(enter)).toBe(false)
	binding.dispose()
})

it(`suppresses first entrances for an entire parent mount, including nested flushes`, () => {
	const silo = new Silo({
		name: `css-parent-mount`,
		lifespan: `ephemeral`,
		isProduction: true,
	})
	const openAtom = silo.atom<boolean>({ key: `open`, default: false })
	const duringMountAtom = silo.atom<boolean>({
		key: `duringMount`,
		default: false,
	})
	const laterAtom = silo.atom<boolean>({ key: `later`, default: false })
	const host = document.createElement(`div`)
	function Dialog() {
		const readDuringMount = useGetter(duringMountAtom)
		const readLater = useGetter(laterAtom)
		onMount(() => {
			silo.setState(duringMountAtom, true)
			root.flush()
		})
		return (
			<section css:enter>
				<p id="first" css:enter />
				{readDuringMount() && <p id="during-mount" css:enter />}
				{readLater() && <p id="later" css:enter />}
			</section>
		)
	}
	function App() {
		const readOpen = useGetter(openAtom)
		return <main>{readOpen() && <Dialog />}</main>
	}
	const root = render(() => <App />, host, {
		store: silo.store,
		capabilities: [cssPresenceCapability()],
	})
	silo.setState(openAtom, true)
	root.flush()
	expect(host.querySelector(`section`)?.hasAttribute(enter)).toBe(true)
	expect(host.querySelector(`#first`)?.hasAttribute(enter)).toBe(false)
	expect(host.querySelector(`#during-mount`)?.hasAttribute(enter)).toBe(false)

	silo.setState(laterAtom, true)
	root.flush()
	expect(host.querySelector(`#later`)?.hasAttribute(enter)).toBe(true)
	root.dispose()
})

it(`can include descendant effects when only the container opts into an exit`, async () => {
	vi.stubGlobal(`CSSAnimation`, CssAnimationProbe)
	const { element, binding } = fixture()
	const child = new CssAnimationProbe(100)
	const getAnimations = vi.fn(({ subtree }: { subtree?: boolean }) =>
		subtree && element.hasAttribute(exit) ? [child] : [],
	)
	Object.defineProperty(element, `getAnimations`, { value: getAnimations })

	expect(binding.exit!({ exit: true })).toBeUndefined()
	expect(getAnimations.mock.calls).toEqual([
		[{ subtree: false }],
		[{ subtree: false }],
	])

	getAnimations.mockClear()
	const handle = binding.exit!({ exit: `subtree` })!
	expect(element.hasAttribute(exit)).toBe(true)
	expect(getAnimations.mock.calls).toEqual([
		[{ subtree: true }],
		[{ subtree: true }],
	])
	child.done.resolve()
	await handle.finished
	binding.dispose()
	expect(element.hasAttribute(exit)).toBe(false)
})

it(`ignores effects triggered by clearing the entrance marker`, () => {
	vi.stubGlobal(`CSSTransition`, CssTransitionProbe)
	const { element, binding } = fixture()
	const transition = new CssTransitionProbe(100)
	Object.defineProperty(element, `getAnimations`, {
		value: () => (element.hasAttribute(enter) ? [] : [transition]),
	})
	binding.update({ enter: true })
	expect(binding.exit!({ exit: true })).toBeUndefined()
	expect(element.hasAttribute(enter)).toBe(false)
	expect(element.hasAttribute(exit)).toBe(false)
})

it(`retains a library exit when its boundary first enables presence in a mounted app`, async () => {
	vi.stubGlobal(`CSSAnimation`, CssAnimationProbe)
	const silo = new Silo({
		name: `library-css-presence`,
		lifespan: `ephemeral`,
		isProduction: true,
	})
	const visibleAtom = silo.atom<boolean>({ key: `visible`, default: false })
	const libraryCapabilities = [cssPresenceCapability()]
	const animation = new CssAnimationProbe(100)
	const host = document.createElement(`div`)

	function App() {
		const getVisible = useGetter(visibleAtom)
		return (
			<main>
				{getVisible() && (
					<CapabilityBoundary capabilities={libraryCapabilities}>
						<aside css:exit />
					</CapabilityBoundary>
				)}
			</main>
		)
	}

	const root = render(() => <App />, host, { store: silo.store })
	expect(host.querySelector(`aside`)).toBeNull()
	silo.setState(visibleAtom, true)
	root.flush()
	const panel = host.querySelector(`aside`)!
	reportAnimations(panel, [], [animation])

	silo.setState(visibleAtom, false)
	root.flush()
	expect(host.querySelector(`aside`)).toBe(panel)
	expect(panel.hasAttribute(exit)).toBe(true)
	expect(panel.hasAttribute(`inert`)).toBe(true)
	animation.done.resolve()
	await vi.waitFor(() => {
		expect(host.querySelector(`aside`)).toBeNull()
	})
	root.dispose()
})
