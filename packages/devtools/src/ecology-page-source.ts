import type { PageInspection, RootOptions } from "@atom.io/spa"
import type { RootStore } from "atom.io/internal"

export interface PageComponent {
	id: number
	name: string
	parent: PageComponent | undefined
	reads: Map<string, number>
}

export interface EcologyPageSource {
	id: number
	host: Element
	owners: WeakMap<Node, PageComponent>
	listen(listener: () => void): () => void
}

interface Signal {
	listen(listener: () => void): () => void
	emit(): void
}

interface PageRegistry extends Signal {
	pages: Set<EcologyPageSource>
}

function signal(): Signal {
	const listeners = new Set<() => void>()
	return {
		listen(listener: () => void) {
			listeners.add(listener)
			return () => {
				listeners.delete(listener)
			}
		},
		emit() {
			for (const listener of listeners) listener()
		},
	}
}

const registries = new WeakMap<RootStore, PageRegistry>()
function createRegistry(): PageRegistry {
	return { pages: new Set<EcologyPageSource>(), ...signal() }
}
export function ecologyPages(store: RootStore): PageRegistry {
	let value = registries.get(store)
	if (!value) registries.set(store, (value = createRegistry()))
	return value
}

// Older SPA peers can still import the graph explorer without this development option.
type InspectPage = NonNullable<RootOptions[keyof RootOptions & `inspectPage`]>
let nextRoot = 0

/** Supply as the inspectPage option to SPA render or hydrate for a local development root. */
export const inspectEcologyPage: InspectPage = (host, store) => {
	const registry = ecologyPages(store)
	const changes = signal()
	const page: EcologyPageSource = {
		id: nextRoot++,
		host,
		owners: new WeakMap(),
		listen: changes.listen,
	}
	let next = 0
	function component(name: string, parent?: PageComponent): PageInspection {
		const entry: PageComponent = { id: next++, name, parent, reads: new Map() }
		return {
			component: (child) => component(child, entry),
			node(node) {
				page.owners.set(node, entry)
			},
			subscribe(source, key) {
				if (source !== store) return () => {}
				const { reads } = entry
				reads.set(key, (reads.get(key) ?? 0) + 1)
				if (reads.get(key) === 1) changes.emit()
				return () => {
					const remaining = reads.get(key)! - 1
					if (remaining) reads.set(key, remaining)
					else {
						reads.delete(key)
						changes.emit()
					}
				}
			},
		}
	}
	registry.pages.add(page)
	registry.emit()
	return {
		...component(`Root`),
		dispose() {
			registry.pages.delete(page)
			registry.emit()
		},
	}
}
