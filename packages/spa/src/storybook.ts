import type { Children, RootOptions } from "./core.ts"
import { externalAccessor } from "./core.ts"
import type { SpaRoot } from "./dom.ts"
import { render } from "./dom.ts"
import { jsx } from "./jsx-runtime.ts"
import { merge } from "./props.ts"

const hostName = `atom-io-spa-story`
const connect = Symbol.for(`@atom.io/spa/storybook/connect`)
const disconnect = Symbol.for(`@atom.io/spa/storybook/disconnect`)

interface StoryHost extends HTMLElement {
	[connect]?: () => void
	[disconnect]?: () => void
}

interface StoryContext {
	canvasElement: HTMLElement
	abortSignal: AbortSignal
}

function createHost(document: Document): StoryHost {
	const window = document.defaultView!
	if (!window.customElements.get(hostName)) {
		window.customElements.define(
			hostName,
			class extends window.HTMLElement {
				declare public [connect]: StoryHost[typeof connect]
				declare public [disconnect]: StoryHost[typeof disconnect]

				public connectedCallback(): void {
					this[connect]?.()
				}
				public disconnectedCallback(): void {
					this[disconnect]?.()
				}
			},
		)
	}
	const host = document.createElement(hostName)
	host.style.display = `block`
	return host
}

/** Adapt a SPA component to Storybook HTML's story render function. */
export function stage<Args extends object>(
	view: (props: Args) => Children,
	options?: RootOptions | ((context: StoryContext) => RootOptions),
): (args: Args, context: StoryContext) => HTMLElement {
	const canvases = new WeakMap<
		HTMLElement,
		{ host: StoryHost; signal: AbortSignal; update(args: Args): void }
	>()
	return (args, context) => {
		const { canvasElement, abortSignal } = context
		const current = canvases.get(canvasElement)
		if (
			current?.signal === abortSignal &&
			canvasElement.contains(current.host)
		) {
			current.update(args)
			return current.host
		}

		const host = createHost(canvasElement.ownerDocument)
		const subscriptions = new Set<() => void>()
		const read = externalAccessor(
			() => args,
			(notify) => {
				subscriptions.add(notify)
				return () => subscriptions.delete(notify)
			},
		)
		let root: SpaRoot | undefined
		host[connect] = () => {
			root ??= render(
				() => jsx(view, merge(read)),
				host,
				typeof options === `function` ? options(context) : options,
			)
		}
		host[disconnect] = () => {
			// An HTML decorator can wrap the same host in a new element on every render.
			queueMicrotask(() => {
				if (host.isConnected) return
				root?.dispose()
				root = undefined
				if (canvases.get(canvasElement)?.host === host)
					canvases.delete(canvasElement)
			})
		}
		canvases.set(canvasElement, {
			host,
			signal: abortSignal,
			update(nextArgs) {
				args = nextArgs
				for (const notify of subscriptions) notify()
				root?.flush()
			},
		})
		return host
	}
}
