import type { Capability } from "./capabilities.ts"
import { createPresence } from "./presence.ts"

// eslint-disable-next-line quotes -- TypeScript module augmentation requires a string literal.
declare module "@atom.io/spa/jsx-runtime" {
	interface CapabilityAttributes<Kind extends string> {
		[`css:enter`]?: Kind extends `dom` ? boolean | undefined : never
		[`css:exit`]?: Kind extends `dom` ? boolean | `subtree` | undefined : never
	}
}

const enter = `data-spa-enter`
const exit = `data-spa-exit`

/** Use CSS animations and transitions with SPA's exit and keyed revival lifecycle. */
export function cssPresenceCapability(): Capability {
	return {
		namespace: `css`,
		presence: createPresence,
		attach(target) {
			if (target.kind !== `dom`)
				throw new Error(`spa/css-presence: requires a DOM element`)
			const element = target.node as Element
			let entered = false
			let hasExited = false
			const removeEnter = () => {
				if (entered) element.removeAttribute(enter)
				entered = false
			}
			const removeExit = () => {
				element.removeAttribute(exit)
			}
			return {
				update(props) {
					for (const key of Object.keys(props))
						if (key !== `enter` && key !== `exit`)
							throw new Error(`spa/css-presence: unknown property css:${key}`)
					const shouldEnter =
						!target.initialMount && !hasExited && props[`enter`] === true
					if (shouldEnter && !entered) {
						element.setAttribute(enter, ``)
						entered = true
					} else if (!shouldEnter) removeEnter()
				},
				exit(props) {
					hasExited = true
					removeEnter()
					const view = element.ownerDocument.defaultView
					const mode = props[`exit`]
					const subtree = mode === `subtree`
					if ((!subtree && mode !== true) || !view || !element.getAnimations)
						return
					// Establish the pre-exit style so the attribute can start CSS transitions.
					const before = new Set(element.getAnimations({ subtree }))
					element.setAttribute(exit, ``)
					const animations = element
						.getAnimations({ subtree })
						.filter((animation) => {
							const end = animation.effect?.getComputedTiming().endTime
							return (
								!before.has(animation) &&
								((view.CSSAnimation && animation instanceof view.CSSAnimation) ||
									(view.CSSTransition &&
										animation instanceof view.CSSTransition)) &&
								animation.playState === `running` &&
								typeof end === `number` &&
								Number.isFinite(end) &&
								end > 0
							)
						})
					if (!animations.length) {
						removeExit()
						return
					}
					return {
						finished: Promise.allSettled(
							animations.map((animation) => animation.finished),
						).then(() => {}),
						cancel: removeExit,
					}
				},
				dispose() {
					removeEnter()
					if (hasExited) removeExit()
				},
			}
		},
	}
}
