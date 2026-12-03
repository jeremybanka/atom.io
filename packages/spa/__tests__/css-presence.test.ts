import { afterEach, expect, it, vi } from "vitest"

import { cssPresenceCapability } from "../src/css-presence.ts"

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
