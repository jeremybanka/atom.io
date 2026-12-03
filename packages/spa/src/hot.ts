import { IMPLICIT } from "atom.io/internal"

import type { Component, Root, RootOptions, Scope } from "./core.ts"
import { createScope, dispose, fail, onCleanup, owner } from "./core.ts"

interface Handle {
	dispose(): void
	flush(): void
}
type Factory = (options: RootOptions, before: Node | null) => Handle
interface View {
	modules: Map<string, Set<Scope>>
	retry: Set<string>
	options: RootOptions
	refreshing: boolean
	refresh(): void
	report(error: unknown): void
}

function createHotRuntime() {
	const components = new Map<string, { current: Component; proxy: Component }>()
	const scopes = new WeakMap<Scope, View>()
	const views = new Set<View>()
	const attempts = new Set<Set<string>>()
	let mounting: View | undefined
	function useModule(scope: Scope, id: string): void {
		const view = enclosingView(scope)
		if (!view) return
		for (const attempt of attempts) attempt.add(id)
		let consumers = view.modules.get(id)
		if (!consumers) view.modules.set(id, (consumers = new Set()))
		if (consumers.has(scope)) return
		consumers.add(scope)
		scope._cleanups.add(() => {
			consumers.delete(scope)
			if (!consumers.size) view.modules.delete(id)
		})
	}
	function track(root: Root): void {
		if (mounting) {
			scopes.set(root, mounting)
			mounting.options.idPrefix ??= root._prefix
		}
	}
	function enclosingView(scope: Scope | undefined): View | undefined {
		for (let at = scope; at; at = at._parent) {
			const view = scopes.get(at)
			if (view) return view
		}
		return mounting
	}
	function onDispose(cleanup: () => void): void {
		const view = scopes.get(owner!._root)
		onCleanup(() => {
			if (!view?.refreshing) cleanup()
		})
	}
	function register<T extends Component>(
		id: string,
		name: string,
		implementation: T,
	): T {
		const key = JSON.stringify([id, name])
		let record = components.get(key)
		if (record) record.current = implementation
		else {
			const created = {
				current: implementation as Component,
				proxy: null! as Component,
			}
			created.proxy = Object.assign(
				(...args: Parameters<Component>) => {
					if (owner) useModule(owner, id)
					// Compiled JSX mount helpers can take options after their first argument.
					return created.current(...args)
				},
				{ spa: true },
			)
			Object.defineProperty(created.proxy, `name`, {
				value: implementation.name || name,
			})
			record = created
			components.set(key, record)
		}
		return record.proxy as T
	}
	function manage(
		factory: Factory,
		options: RootOptions,
		host?: Element,
	): Handle {
		const settings = { ...options, store: options.store ?? IMPLICIT.STORE }
		const anchor = host?.ownerDocument.createComment(`spa-hot`)
		let current: Handle
		let errorNode: HTMLElement | undefined
		let disposed = false
		const placeAnchor = () => {
			if (!anchor || anchor.parentNode) return
			let inside = false
			for (const node of [...host!.childNodes]) {
				if (node.nodeType === 8 && node.nodeValue === `w:${settings.idPrefix}`)
					inside = true
				if (inside && node.nodeType === 8 && node.nodeValue === `/w`) {
					host!.insertBefore(anchor, node.nextSibling)
					return
				}
			}
			host!.append(anchor)
		}
		const boot = () => {
			const previous = mounting
			mounting = view
			try {
				current = factory(settings, anchor?.parentNode ? anchor : null)
			} finally {
				mounting = previous
			}
		}
		const view: View = {
			modules: new Map(),
			retry: new Set(),
			options: settings,
			refreshing: false,
			refresh() {
				view.refreshing = true
				const attempted = new Set([...view.retry, ...view.modules.keys()])
				try {
					placeAnchor()
					current.dispose()
					errorNode?.remove()
					// Include nested mounts even if a later flush tears them down.
					attempts.add(attempted)
					boot()
					view.retry.clear()
				} catch (error) {
					view.retry = attempted
					throw error
				} finally {
					attempts.delete(attempted)
					view.refreshing = false
				}
			},
			report(error) {
				const target =
					host ?? (typeof document === `undefined` ? undefined : document.body)
				if (target) {
					errorNode = target.ownerDocument.createElement(`pre`)
					errorNode.setAttribute(`data-spa-hot-error`, ``)
					errorNode.textContent = `SPA hot refresh failed: ${String(error)}`
					target.insertBefore(errorNode, anchor?.parentNode ? anchor : null)
				}
				options.onError?.(error)
			},
		}
		views.add(view)
		try {
			boot()
		} catch (error) {
			views.delete(view)
			throw error
		}
		if (view.modules.size) placeAnchor()
		return {
			flush() {
				current.flush()
			},
			dispose() {
				if (disposed) return
				disposed = true
				views.delete(view)
				errorNode?.remove()
				anchor?.remove()
				current.dispose()
			},
		}
	}
	function scene(parent: Scope, attach: (scope: Scope) => void): void {
		const enclosing = enclosingView(parent)
		let initial = true
		const handle = manage(
			() => {
				const scope = createScope(parent)
				scopes.set(scope, mounting!)
				try {
					attach(scope)
					// The parent owns the initial flush, including sibling refs and hooks.
					if (!initial) parent._root._flushScene!(scope)
					initial = false
				} catch (error) {
					fail(scope, error)
				}
				return {
					dispose: () => {
						dispose(scope)
					},
					flush: parent._root.flush,
				}
			},
			{ ...enclosing?.options, ...parent._options },
		)
		parent._cleanups.add(handle.dispose)
	}
	function refreshViews(id: string): void {
		for (const view of [...views]) {
			if (!views.has(view) || !(view.modules.has(id) || view.retry.has(id)))
				continue
			try {
				view.refresh()
			} catch (error) {
				view.report(error)
			}
		}
	}
	return {
		register,
		scene,
		root: manage,
		refresh: refreshViews,
		track,
		onDispose,
	}
}

const runtime = import.meta.env.DEV ? createHotRuntime() : undefined

/** Development protocol used by the Vite transform. */
export function registerComponent<T extends Component>(
	id: string,
	name: string,
	implementation: T,
): T {
	return runtime ? runtime.register(id, name, implementation) : implementation
}
export function refresh(id: string): void {
	runtime?.refresh(id)
}
const bunModules = new Set<string>()
const bunStateUpdates = new Set<() => void>()
let bunUpdateTimer: ReturnType<typeof setTimeout> | undefined

function scheduleBunUpdate(): void {
	clearTimeout(bunUpdateTimer)
	// Bun can publish adjacent file writes as separate patches. Refresh proxies
	// before notifying observers so they never render the new state with old code.
	bunUpdateTimer = setTimeout(() => {
		bunUpdateTimer = undefined
		const modules = [...bunModules]
		const updates = [...bunStateUpdates]
		bunModules.clear()
		bunStateUpdates.clear()
		for (const id of modules) refresh(id)
		for (const flush of updates) flush()
	}, 30)
}

export function queueBunRefresh(id: string): void {
	bunModules.add(id)
	scheduleBunUpdate()
}

export function queueBunState(flush: () => void): void {
	bunStateUpdates.add(flush)
	scheduleBunUpdate()
}

export function trackRoot(root: Root): void {
	runtime?.track(root)
}
/** Release root lifetime resources, retaining them through development remounts. */
export function onRootDispose(cleanup: () => void): void {
	if (runtime) runtime.onDispose(cleanup)
	else onCleanup(cleanup)
}
export function hotRoot(
	factory: Factory,
	options: RootOptions,
	host?: Element,
): Handle {
	return runtime ? runtime.root(factory, options, host) : factory(options, null)
}

/** Development-only refresh boundary for the children of a mounted scene host. */
export function hotScene(parent: Scope, attach: (scope: Scope) => void): void {
	runtime!.scene(parent, attach)
}
