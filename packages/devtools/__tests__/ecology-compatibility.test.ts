import { createRegularAtom, type RootStore } from "atom.io/internal"
import { observeStore, type StoreChanges } from "atom.io/introspection"
import { Silo } from "atom-io-legacy"
import { expect, it, vi } from "vitest"

import { mountEcology } from "../src/ecology-entry.ts"
import { trackRemoteEcology } from "../src/remote-ecology.ts"

function mixedStore() {
	const legacy = new Silo({
		name: `legacy`,
		lifespan: `ephemeral`,
		isProduction: true,
	})
	// Both core copies operate on the same runtime store.
	const store = legacy.store as unknown as RootStore
	const oldAtom = legacy.atom<number>({ key: `old`, default: 0 })
	const newAtom = createRegularAtom<number, never, never>(
		store,
		{ key: `new`, default: 1 },
		undefined,
	)
	legacy.getState(oldAtom)
	legacy.getState(newAtom)
	return { legacy, store, oldAtom, newAtom }
}

it(`delivers observer changes and returns working unsubscribe handles during a legacy write batch`, async () => {
	const { legacy, store, oldAtom, newAtom } = mixedStore()
	const observe = vi.fn<(changes: StoreChanges) => void>()
	const stop = observeStore(store, observe)
	try {
		legacy.setState(oldAtom, 4)
		expect(store.observation!.batch).not.toHaveProperty(`observers`)
		const first = legacy.subscribe(newAtom, () => {})
		const second = legacy.subscribe(newAtom, () => {})
		await Promise.resolve()
		expect(
			observe.mock.calls.map(([change]) => [...change.values]),
		).toContainEqual([oldAtom.key])
		expect(
			observe.mock.calls.flatMap(([change]) => [...(change.observers ?? [])]),
		).toEqual([newAtom.key])
		expect(store.atoms.get(newAtom.key)!.subject.subscribers.size).toBe(2)
		observe.mockClear()
		first()
		second()
		await Promise.resolve()
		expect(store.atoms.get(newAtom.key)!.subject.subscribers.size).toBe(0)
		expect(observe.mock.lastCall?.[0].observers).toEqual(new Set([newAtom.key]))
	} finally {
		stop()
	}
})

it(`shows live counts only for capable definitions and keeps legacy value previews current`, async () => {
	const { legacy, store, oldAtom, newAtom } = mixedStore()
	const graph = trackRemoteEcology(store)
	const host = document.createElement(`div`)
	document.body.append(host)
	const explorer = mountEcology(host, { store })
	const badge = (key: string) =>
		host.querySelector(`[data-graph-id="state:${key}"] [data-observers]`)
	try {
		await vi.waitFor(() => {
			expect(
				host.querySelector(`ecology-node-card [data-graph-id="state:old"]`),
			).not.toBeNull()
			expect(badge(newAtom.key)?.getAttribute(`title`)).toBe(`0 observers`)
		})
		expect(badge(oldAtom.key)).toBeNull()
		const eye = host.querySelector<HTMLButtonElement>(
			`button[aria-label="Observe old"]`,
		)!
		eye.click()
		await vi.waitFor(() => {
			expect(eye.getAttribute(`aria-pressed`)).toBe(`true`)
		})
		expect(badge(oldAtom.key)).toBeNull()
		expect(legacy.store.atoms.get(oldAtom.key)!.subject.subscribers.size).toBe(1)
		legacy.setState(oldAtom, 8)
		const update = graph.update({
			values: new Set([oldAtom.key]),
			states: new Set(),
			families: new Set(),
			dependencies: new Set(),
		})
		expect(update?.nodes.upsert[0]?.value).toMatchObject({ preview: `8` })
		expect(update?.nodes.upsert[0]?.observerCount).toBeUndefined()
	} finally {
		explorer.dispose()
		host.remove()
	}
})
