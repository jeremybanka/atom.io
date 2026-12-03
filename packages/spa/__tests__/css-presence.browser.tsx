import { Silo } from "atom.io"

import { cssPresenceCapability } from "../src/css-presence.ts"
import { hydrate, render, useGetter } from "../src/index.ts"
import { renderToString } from "../src/server.ts"

const nextTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

type CssPresenceResult = {
	firstPaint: { reused: boolean; plain: boolean }
} & (
	| { removedImmediately: boolean }
	| {
			retained: boolean
			waitsForTransition: boolean
			revived: boolean
			released: boolean
			entered: boolean
			childSkippedEntrance: boolean
			disposed: boolean
	  }
)

export async function cssPresenceBehavior(
	hydrating: boolean,
	subtree = false,
): Promise<CssPresenceResult> {
	const silo = new Silo({
		name: `css-presence`,
		lifespan: `ephemeral`,
		isProduction: true,
	})
	const visibleAtom = silo.atom<boolean>({ key: `visible`, default: true })
	const selection = { subtree }
	const options = {
		store: silo.store,
		capabilities: [cssPresenceCapability()],
	}
	const host = document.createElement(`div`)
	const styles = document.createElement(`style`)
	styles.textContent = `
		@keyframes spa-css-spin { to { rotate: 1turn } }
		@keyframes spa-css-enter { from { scale: .5 } }
		@keyframes spa-css-exit { to { translate: 1px } }
		@keyframes spa-css-infinite { to { color: red } }
		.css-presence-panel { animation: spa-css-spin 30s infinite; }
		@media (prefers-reduced-motion: no-preference) {
			.css-presence-panel[data-spa-enter] {
				animation: spa-css-spin 30s infinite, spa-css-enter 3600s;
			}
			.css-presence-panel[data-spa-exit]:not(.css-presence-subtree),
			.css-presence-subtree[data-spa-exit] > i {
				opacity: 0;
				transition: opacity 3600s;
				animation: spa-css-spin 30s infinite, spa-css-exit 3600s, spa-css-infinite 30s infinite;
			}
		}
	`
	document.body.append(styles, host)
	function Panel() {
		const getVisible = useGetter(visibleAtom)
		return (
			<main>
				{getVisible() && (
					<article
						class={
							subtree
								? `css-presence-panel css-presence-subtree`
								: `css-presence-panel`
						}
						key="panel"
						css:enter
						css:exit={subtree ? `subtree` : true}
					>
						<i css:enter />
					</article>
				)}
			</main>
		)
	}
	const setup = () => <Panel />
	const panel = () => host.querySelector(`article`)
	if (hydrating) host.innerHTML = renderToString(setup, options)
	const serverPanel = panel()
	const serverPlain =
		!serverPanel?.hasAttribute(`data-spa-enter`) &&
		!serverPanel?.hasAttribute(`data-spa-exit`) &&
		!serverPanel?.hasAttribute(`css:enter`)
	const root = (hydrating ? hydrate : render)(setup, host, options)
	try {
		const show = (visible: boolean) => {
			silo.setState(visibleAtom, visible)
			root.flush()
		}
		const initial = panel()!
		const firstPaint = {
			reused: serverPanel === initial,
			plain: serverPlain && !initial.hasAttribute(`data-spa-enter`),
		}
		const reduced = matchMedia(`(prefers-reduced-motion: reduce)`).matches
		show(false)
		if (reduced) return { firstPaint, removedImmediately: !initial.isConnected }

		const end = initial.getAnimations(selection)
		const retained =
			initial.hasAttribute(`data-spa-exit`) && initial.hasAttribute(`inert`)
		const exitAnimation = end.find(
			(animation) =>
				animation instanceof CSSAnimation &&
				animation.animationName === `spa-css-exit`,
		)
		if (!exitAnimation) throw new Error(`The CSS exit did not start`)
		exitAnimation.finish()
		await nextTask()
		const waitsForTransition = initial.isConnected
		show(true)
		await nextTask()
		const revived =
			panel() === initial &&
			!initial.hasAttribute(`data-spa-exit`) &&
			!initial.hasAttribute(`data-spa-enter`) &&
			!initial.hasAttribute(`inert`)

		show(false)
		for (const animation of initial.getAnimations(selection)) {
			if (animation instanceof CSSTransition) animation.finish()
			else if (
				animation instanceof CSSAnimation &&
				animation.animationName === `spa-css-exit`
			)
				animation.cancel()
		}
		await nextTask()
		const released = !initial.isConnected
		show(true)
		const next = panel()!
		const entered =
			next !== initial &&
			next.hasAttribute(`data-spa-enter`) &&
			next
				.getAnimations()
				.some(
					(animation) =>
						animation instanceof CSSAnimation &&
						animation.animationName === `spa-css-enter`,
				)
		const childSkippedEntrance = !next
			.querySelector(`i`)!
			.hasAttribute(`data-spa-enter`)
		show(false)
		const leaving = next.isConnected
		root.dispose()
		return {
			firstPaint,
			retained,
			waitsForTransition,
			revived,
			released,
			entered,
			childSkippedEntrance,
			disposed:
				leaving && !next.isConnected && !next.hasAttribute(`data-spa-exit`),
		}
	} finally {
		root.dispose()
		host.remove()
		styles.remove()
	}
}
