import { createRegularAtom, type RootStore } from "atom.io/internal"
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
