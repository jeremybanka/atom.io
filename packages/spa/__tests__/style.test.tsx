import { type Capability, hydrate, render, Root, useGetter } from "@atom.io/spa"
import { jsx } from "@atom.io/spa/jsx-runtime"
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

it(`renders inline style bindings on the server and reapplies them after style string replacement`, () => {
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
	const element = host.querySelector(`svg`)!
	expect(element.style.getPropertyValue(`--paint`)).toBe(`gold`)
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

it(`merges style bindings into one escaped server attribute with CSSOM precedence`, () => {
	const label = `"Bright <red> & gold"`
	const setup = () => (
		<input
			id="slider"
			style={String.raw`COLOR: red ! /* priority */ \69mportant; border: 1px solid; opacity: 0.6 !important; --drop: 3 !important; --fill: 25%; --Label: old`}
			type="range"
			style:color="blue"
			style:opacity={``}
			style:var-drop={null}
			style:var-fill="50%"
			style:var-Label={label}
			{...{ "style:--fill": `64%` }}
		/>
	)
	const options = { capabilities: [styleCapability()] }
	const html = renderToString(setup, options)
	expect(html.match(/\bstyle="/g)).toHaveLength(1)
	expect(html).toContain(`&quot;Bright &lt;red&gt; &amp; gold&quot;`)
	expect(html).not.toContain(`style:var-`)

	const server = document.createElement(`main`)
	const client = document.createElement(`main`)
	server.innerHTML = html
	const root = render(setup, client, options)
	try {
		for (const host of [server, client]) {
			const { style } = host.querySelector(`input`)!
			expect(style.color).toBe(`blue`)
			expect(style.getPropertyPriority(`color`)).toBe(``)
			expect(style.border).toBe(`1px solid`)
			expect(style.opacity).toBe(``)
			expect(style.getPropertyValue(`--drop`)).toBe(``)
			expect(style.getPropertyValue(`--fill`)).toBe(`64%`)
			expect(style.getPropertyValue(`--Label`)).toBe(label)
		}
	} finally {
		root.dispose()
	}
})

it(`contains each server binding within its own CSS declaration`, () => {
	const options = { capabilities: [styleCapability()] }
	const html = renderToString(
		() => (
			<div
				style={`color: green; content: "broken\n; border: ) red; opacity: 0.5; /* broken`}
				style:var-safe={String.raw`wrap(("alpha; beta"), [a;b], {a;b}, c\;d)`}
				style:var-url={String.raw`u\72l(data:text/plain,a;b)`}
				style:var-split="bad; background: pink"
				style:var-escaped-url={String.raw`u\72l(a(b); position: fixed; )`}
				style:var-unclosed="calc(1 + 2"
				style:color="red !important"
				{...{ "style:color;display": `none`, "style:--nothing": undefined }}
			/>
		),
		options,
	)
	expect(html).toContain(`color: green; opacity: 0.5; --safe:`)
	expect(html).toContain(String.raw`[a;b], {a;b}, c\;d)`)
	expect(html).toContain(String.raw`--url: u\72l(data:text/plain,a;b)`)
	expect(html).not.toMatch(/pink|position:|--unclosed|display:|important|broken/)
})

it(`keeps plain style when a binding cannot be serialized and omits absent style`, () => {
	const options = { capabilities: [styleCapability()] }
	expect(
		renderToString(
			() => <div style="color: green" style:color="red; opacity: 0" />,
			options,
		),
	).toContain(`style="color: green"`)
	expect(
		renderToString(() => <div style:color={null} />, options),
	).not.toContain(`style=`)
	expect(
		renderToString(
			() => <div style="color: green" style:color={null} />,
			options,
		),
	).toContain(`style=""`)
})

it(`honors the scoped capability and reads only enumerable native style props`, () => {
	const custom: Capability = {
		namespace: `style`,
		attach() {
			throw new Error(`server should only serialize`)
		},
		serverStyle(values) {
			expect(values).toEqual({ color: `blue` })
			return new Map<string, string | number>([
				[`margin`, 0],
				[`color; display`, `red`],
			])
		},
	}
	const options = { capabilities: [styleCapability()] }
	const props = Object.defineProperty({ "style:color": `blue` }, `style`, {
		value: `color: red`,
	})
	const html = renderToString(
		() => <Root capabilities={[custom]}>{jsx(`div`, props)}</Root>,
		options,
	)
	expect(html).toContain(`style="margin: 0"`)
	expect(html).not.toContain(`color:`)
})

it(`rejects unregistered style bindings and invalid CSS value types on the server`, () => {
	expect(() => renderToString(() => <div style:var-thumb="red" />)).toThrow(
		`spa: capability "style" is not registered for this root`,
	)
	expect(() =>
		renderToString(() => jsx(`div`, { "style:width": {} }), {
			capabilities: [styleCapability()],
		}),
	).toThrow(`spa/style: expected a CSS value for style:width`)
})
