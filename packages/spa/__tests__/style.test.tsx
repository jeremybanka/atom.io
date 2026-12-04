import { hydrate, render, useGetter } from "@atom.io/spa"
import type { StyleObject } from "@atom.io/spa/jsx-runtime"
import { renderToString } from "@atom.io/spa/server"
import { Silo } from "atom.io"
import { afterEach, expect, it, vi } from "vitest"

import { applyStyle, styleName } from "../src/inline-style.ts"
import { serializeStyle } from "../src/style-serialization.ts"

afterEach(() => {
	vi.unstubAllEnvs()
	vi.restoreAllMocks()
})

it(`types dashed names, units, and custom properties`, () => {
	const valid: StyleObject = {
		"background-color": `red`,
		width: 0,
		opacity: 0.5,
		"z-index": 2,
		height: undefined,
		margin: null,
		"--fill": 10,
		"--track-height": `4px`,
	}
	// @ts-expect-error camelCase names are not CSS property names
	const camel: StyleObject = { backgroundColor: `red` }
	// @ts-expect-error lengths other than 0 need a unit
	const unitless: StyleObject = { width: 10 }
	// @ts-expect-error a style is an object, not a CSS string
	const string: StyleObject = `color: red`
	expect([valid, camel, unitless, string]).toHaveLength(4)
})

it(`accepts dashed CSSOM names only`, () => {
	for (const name of [`color`, `-webkit-line-clamp`, `--fill`, `--Mixed_Case`])
		expect(styleName(name)).toBe(true)
	for (const name of [`backgroundColor`, `--`, `color;top`, `1px`, ``])
		expect(styleName(name)).toBe(false)
})

it(`writes only the declarations an object owns, leaving script-owned ones alone`, () => {
	const silo = new Silo({
		name: `style-objects`,
		lifespan: `ephemeral`,
		isProduction: true,
	})
	const fillAtom = silo.atom<number | null>({ key: `fill`, default: 0 })
	const accentAtom = silo.atom<string>({ key: `accent`, default: `red` })
	const host = document.createElement(`main`)
	function Slider() {
		const getFill = useGetter(fillAtom)
		const getAccent = useGetter(accentAtom)
		return (
			<input
				type="range"
				style={{
					opacity: 0.5,
					"accent-color": getAccent(),
					"--fill": getFill(),
				}}
			/>
		)
	}
	const root = render(() => <Slider />, host, { store: silo.store })
	const input = host.querySelector(`input`)!
	const { style } = input
	const setProperty = vi.spyOn(style, `setProperty`)
	try {
		expect(style.getPropertyValue(`--fill`)).toBe(`0`)
		// Script and object share --fill while the slider is dragged; script also owns --pan.
		style.setProperty(`--pan`, `12px`)
		style.setProperty(`--fill`, `40`)
		setProperty.mockClear()

		silo.setState(accentAtom, `blue`)
		root.flush()
		expect(setProperty.mock.calls).toEqual([[`accent-color`, `blue`]])
		expect(style.getPropertyValue(`--fill`)).toBe(`40`)
		expect(style.getPropertyValue(`--pan`)).toBe(`12px`)

		silo.setState(fillAtom, 75)
		root.flush()
		expect(style.getPropertyValue(`--fill`)).toBe(`75`)

		silo.setState(fillAtom, null)
		root.flush()
		expect(style.getPropertyValue(`--fill`)).toBe(``)
		expect(style.getPropertyValue(`--pan`)).toBe(`12px`)
		expect(style.opacity).toBe(`0.5`)
		expect(style.accentColor).toBe(`blue`)
	} finally {
		root.dispose()
	}
})

it(`removes owned declarations when keys or the whole object go away`, () => {
	const element = document.createElement(`div`)
	element.style.setProperty(`--pan`, `1px`)
	applyStyle(element, { color: `red`, width: `2px` }, undefined, false)
	const changes = applyStyle(
		element,
		{ width: `` },
		{ color: `red`, width: `2px` },
		false,
	)
	expect(element.style.color).toBe(``)
	expect(element.style.width).toBe(``)
	expect([...changes!]).toEqual([
		[`color`, { value: `red`, priority: `` }],
		[`width`, { value: `2px`, priority: `` }],
	])
	applyStyle(element, { color: `blue` }, { width: `` }, false)
	expect(applyStyle(element, null, { color: `blue` }, false)?.has(`color`)).toBe(
		true,
	)
	expect(element.style.color).toBe(``)
	expect(element.getAttribute(`style`)).toBe(`--pan: 1px;`)
	expect(applyStyle(element, undefined, undefined, false)).toBeUndefined()
})

it(`warns about invalid names and values and rejects strings in development`, () => {
	const warn = vi.spyOn(console, `warn`).mockImplementation(() => {})
	const element = document.createElement(`div`)
	for (const dev of [true, false]) {
		vi.stubEnv(`DEV`, dev)
		warn.mockClear()
		applyStyle(element, { backgroundColor: `red` }, undefined, false)
		applyStyle(element, { color: `red; top: 0` }, undefined, false)
		expect(element.getAttribute(`style`) ?? ``).toBe(``)
		expect(warn).toHaveBeenCalledTimes(dev ? 2 : 0)
		if (dev) {
			expect(() => applyStyle(element, `color: red`, undefined, false)).toThrow(
				`spa: style object required`,
			)
			expect(() => applyStyle(element, [], undefined, false)).toThrow(
				`spa: style object required`,
			)
		} else expect(applyStyle(element, [], undefined, false)).toBeUndefined()
	}
})

it(`serializes style objects on the server and drops what a browser would reject`, () => {
	const warn = vi.spyOn(console, `warn`).mockImplementation(() => {})
	expect(serializeStyle(undefined)).toBeUndefined()
	expect(serializeStyle({ color: null, width: `` })).toBeUndefined()
	expect(
		serializeStyle({
			color: `red`,
			"--fill": 10,
			"background-image": `url("data:image/png;base64,AAAA")`,
			"font-family": `"A;B", serif`,
			width: `calc((1px + 2px) * 3)`,
		}),
	).toBe(
		`color: red; --fill: 10; background-image: url("data:image/png;base64,AAAA"); font-family: "A;B", serif; width: calc((1px + 2px) * 3)`,
	)
	for (const dev of [true, false]) {
		vi.stubEnv(`DEV`, dev)
		warn.mockClear()
		expect(
			serializeStyle({
				color: `red; position: fixed`,
				top: `0 !important`,
				width: `calc(1px`,
				height: `1px)`,
				left: `[1px)`,
				content: `"unterminated`,
				backgroundColor: `red`,
				right: `0`,
			}),
		).toBe(`right: 0`)
		expect(warn).toHaveBeenCalledTimes(dev ? 7 : 0)
	}
	expect(() => serializeStyle(`color: red`)).toThrow(
		`spa: style object required`,
	)
	expect(() => serializeStyle([])).toThrow(`spa: style object required`)
})

it(`hydrates server declarations without rewriting them, then updates per property`, () => {
	const silo = new Silo({
		name: `hydrated-style-objects`,
		lifespan: `ephemeral`,
		isProduction: true,
	})
	const colorAtom = silo.atom<string>({ key: `color`, default: `red` })
	const host = document.createElement(`main`)
	function Shape() {
		const getColor = useGetter(colorAtom)
		return <svg style={{ color: getColor(), "--paint": `gold` }} />
	}
	const options = { store: silo.store }
	host.innerHTML = renderToString(() => <Shape />, options)
	expect(host.innerHTML).toContain(`style="color: red; --paint: gold"`)
	const element = host.querySelector(`svg`)!
	const setProperty = vi.spyOn(element.style, `setProperty`)
	const root = hydrate(() => <Shape />, host, options)
	try {
		expect(host.querySelector(`svg`)).toBe(element)
		expect(setProperty).not.toHaveBeenCalled()
		element.style.setProperty(`--pan`, `3px`)
		setProperty.mockClear()
		silo.setState(colorAtom, `blue`)
		root.flush()
		expect(setProperty.mock.calls).toEqual([[`color`, `blue`]])
		expect(element.style.getPropertyValue(`--paint`)).toBe(`gold`)
		expect(element.style.getPropertyValue(`--pan`)).toBe(`3px`)
	} finally {
		root.dispose()
	}
})
