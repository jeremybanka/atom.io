import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"

import {
	captureEcologySnapshot,
	mountAtomIODevtools,
	traceEcologyRoots,
} from "@atom.io/devtools"
import { mountEcology } from "@atom.io/devtools/ecology"
import { exposeDevtoolsStore } from "@atom.io/devtools/remote"
import { Silo } from "atom.io"
import { Window } from "happy-dom"

await test(`packed remote owner entry is available without a browser`, () => {
	const silo = new Silo({
		name: `remote-consumer`,
		lifespan: `ephemeral`,
		isProduction: true,
	})
	let closed = false
	const frames: unknown[] = []
	const dispose = exposeDevtoolsStore(
		{
			send(frame) {
				frames.push(frame)
			},
			listen() {
				assert.fail(`A disabled exposure must not listen`)
			},
			close() {
				closed = true
			},
		},
		silo,
	)
	assert.equal(closed, true)
	assert.deepEqual(frames, [{ type: `close` }])
	dispose()
})

await test(`packed ecology exports remain passive and trace observed selector roots`, () => {
	const silo = new Silo({
		name: `ecology-consumer`,
		lifespan: `ephemeral`,
		isProduction: true,
	})
	const countAtom = silo.atom<number>({ key: `count`, default: 2 })
	let reads = 0
	const doubleSelector = silo.selector<number>({
		key: `double`,
		get: ({ get }) => {
			reads++
			return get(countAtom) * 2
		},
	})
	const unknown = captureEcologySnapshot(silo.store)
	assert.equal(reads, 0)
	assert.equal(traceEcologyRoots(unknown, `double`).status, `incomplete`)
	assert.equal(silo.getState(doubleSelector), 4)
	const snapshot = captureEcologySnapshot(silo.store)
	assert.deepEqual(traceEcologyRoots(snapshot, `double`).rootKeys, [`count`])
	assert.equal(reads, 1)
})

// An atom.io application without SPA mounts devtools through its DOM API.
await test(`packed debugger edits its inspected store and cleans up owned state`, async () => {
	const window = new Window()
	window.localStorage.setItem(`🔍 Devtools View`, JSON.stringify(`atoms`))
	Object.assign(globalThis, {
		window,
		document: window.document,
		localStorage: window.localStorage,
		getComputedStyle: window.getComputedStyle.bind(window),
	})
	const silo = new Silo({
		name: `consumer`,
		lifespan: `ephemeral`,
		isProduction: true,
	})
	const countAtom = silo.atom<number>({ key: `count`, default: 1 })
	const host = document.createElement(`div`)
	const sibling = document.createElement(`button`)
	host.append(sibling)
	const panel = mountAtomIODevtools(host, { store: silo.store })
	const input = host.querySelector<HTMLInputElement>(
		`input[aria-label="count"]`,
	)!
	assert.ok(input)
	input.value = `7`
	input.dispatchEvent(new window.Event(`input`) as unknown as Event)
	for (let i = 0; i < 8; i++) await Promise.resolve()
	assert.equal(silo.getState(countAtom), 7)
	panel.dispose()
	panel.dispose()
	assert.deepEqual([...host.childNodes], [sibling])
	assert.equal(
		[...silo.store.atoms.keys()].some((key) =>
			key.startsWith(`🔍 spa devtools`),
		),
		false,
	)
	const explorer = mountEcology(host, { store: silo.store })
	assert.ok(host.querySelector(`atom-io-ecology ecology-view`))
	assert.equal(host.querySelector(`debugger-panel`), null)
	explorer.dispose()
	explorer.dispose()
	assert.deepEqual([...host.childNodes], [sibling])
	assert.match(
		readFileSync(new URL(import.meta.resolve(`@atom.io/devtools/css`)), `utf8`),
		/debugger-panel\.[\w-]+/,
	)
})
