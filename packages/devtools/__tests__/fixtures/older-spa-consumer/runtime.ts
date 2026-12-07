import assert from "node:assert/strict"
import { test } from "node:test"

import { AtomIODevtools } from "@atom.io/devtools"
import { Ecology } from "@atom.io/devtools/ecology"
// The application's own, older SPA renders devtools' components.
import { render } from "@atom.io/spa"
import { jsx } from "@atom.io/spa/jsx-runtime"
import { Silo } from "atom.io"
import { Window } from "happy-dom"

await test(`an application on an older SPA mounts devtools' separate root over its store`, async () => {
	const window = new Window()
	window.localStorage.setItem(`🔍 Devtools View`, JSON.stringify(`atoms`))
	Object.assign(globalThis, {
		window,
		document: window.document,
		localStorage: window.localStorage,
		getComputedStyle: window.getComputedStyle.bind(window),
	})
	const silo = new Silo({
		name: `older-spa-consumer`,
		lifespan: `ephemeral`,
		isProduction: true,
	})
	const countAtom = silo.atom<number>({ key: `count`, default: 1 })
	const host = document.createElement(`div`)
	const root = render(() => jsx(AtomIODevtools, { store: silo.store }), host)
	const input = host.querySelector<HTMLInputElement>(
		`atom-io-devtools input[aria-label="count"]`,
	)!
	assert.ok(input)
	input.value = `7`
	input.dispatchEvent(new window.Event(`input`) as unknown as Event)
	for (let i = 0; i < 8; i++) await Promise.resolve()
	assert.equal(silo.getState(countAtom), 7)
	root.dispose()
	assert.equal(host.childNodes.length, 0)
	assert.equal(
		[...silo.store.atoms.keys()].some((key) =>
			key.startsWith(`🔍 spa devtools`),
		),
		false,
	)

	const explorerRoot = render(() => jsx(Ecology, { store: silo.store }), host)
	assert.ok(host.querySelector(`ecology-explorer ecology-view`))
	explorerRoot.dispose()
	assert.equal(host.childNodes.length, 0)
})
