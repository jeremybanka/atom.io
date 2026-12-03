import { hydrate, render, useGetter } from "@atom.io/spa"
import { renderToString } from "@atom.io/spa/server"
import { Silo } from "atom.io"
import { expect, it } from "vitest"

import { styleCapability } from "../src/style.ts"

it.each([`dom`, `konva`])(
	`rejects a target without a styleable DOM node (%s)`,
	(kind) => {
		expect(() => styleCapability().attach({ kind, node: {} })).toThrow(
			`spa/style: expected a styleable DOM element`,
		)
	},
)

it(`rejects non-CSS values before writing any binding`, () => {
	const node = document.createElement(`div`)
	const binding = styleCapability().attach({ kind: `dom`, node })
	expect(() => {
		binding.update({ color: `red`, width: {} })
	}).toThrow(`spa/style: expected a CSS value for style:width`)
	expect(node.style.color).toBe(``)
})

it(`updates, clears, and removes individual bindings without erasing script-owned declarations`, () => {
	const silo = new Silo({
		name: `style-bindings`,
		lifespan: `ephemeral`,
		isProduction: true,
	})
	const widthAtom = silo.atom<number | null>({ key: `width`, default: 0 })
	const boundAtom = silo.atom<boolean>({ key: `bound`, default: true })
	const host = document.createElement(`main`)
	function Slider() {
		const getWidth = useGetter(widthAtom)
		const getBound = useGetter(boundAtom)
		return (
			<input
				type="range"
				style:opacity={0.5}
				{...(getBound() ? { "style:--fill": getWidth() } : {})}
			/>
		)
	}
	const root = render(() => <Slider />, host, {
		store: silo.store,
		capabilities: [styleCapability()],
	})
	const { style } = host.querySelector(`input`)!
	try {
		expect(style.getPropertyValue(`--fill`)).toBe(`0`)
		style.setProperty(`--pan`, `12px`)
		silo.setState(widthAtom, 75)
		root.flush()
		expect(style.getPropertyValue(`--fill`)).toBe(`75`)
		expect(style.getPropertyValue(`--pan`)).toBe(`12px`)

		silo.setState(widthAtom, null)
		root.flush()
		expect(style.getPropertyValue(`--fill`)).toBe(``)
		silo.setState(widthAtom, 25)
		root.flush()
		expect(style.getPropertyValue(`--fill`)).toBe(`25`)
		silo.setState(boundAtom, false)
		root.flush()
		expect(style.getPropertyValue(`--fill`)).toBe(``)
		expect(style.getPropertyValue(`--pan`)).toBe(`12px`)
		expect(style.opacity).toBe(`0.5`)
	} finally {
		root.dispose()
	}
})

it(`applies bindings during hydration and reapplies them after style string replacement`, () => {
	const silo = new Silo({
		name: `hydrated-style-bindings`,
		lifespan: `ephemeral`,
		isProduction: true,
	})
	const colorAtom = silo.atom<string>({ key: `color`, default: `red` })
	const host = document.createElement(`main`)
	function Shape() {
		const getColor = useGetter(colorAtom)
		return <svg style={`color: ${getColor()}`} style:var-paint="gold" />
	}
	const options = { store: silo.store, capabilities: [styleCapability()] }
	host.innerHTML = renderToString(() => <Shape />, options)
	expect(host.innerHTML).not.toContain(`--paint`)
	const element = host.querySelector(`svg`)!
	const root = hydrate(() => <Shape />, host, options)
	try {
		expect(host.querySelector(`svg`)).toBe(element)
		expect(element.style.getPropertyValue(`--paint`)).toBe(`gold`)
		silo.setState(colorAtom, `blue`)
		root.flush()
		expect(element.style.color).toBe(`blue`)
		expect(element.style.getPropertyValue(`--paint`)).toBe(`gold`)
	} finally {
		root.dispose()
	}
})
