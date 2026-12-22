import { parseSync } from "oxc-parser"
import { expect, it } from "vitest"

import { compile } from "../src/compiler.ts"
import {
	canReplaceHotState,
	describeHotState,
	type HotStateBoundary,
	prepareHotModule,
} from "../src/compiler-hmr.ts"

function prepare(
	source: string,
	{
		file = `/src/state.ts`,
		accepted = false,
		bun = false,
	}: {
		file?: string | undefined
		accepted?: boolean
		bun?: boolean
	} = {},
) {
	const compiled = file.endsWith(`x`) ? compile(source, file) : undefined
	const hot = prepareHotModule(source, file, compiled, accepted, bun)
	for (const output of [hot.state, hot.component])
		if (output) expect(parseSync(file, output.code).errors).toEqual([])
	return hot
}

function boundary(source: string, file?: string): HotStateBoundary {
	const { state, component } = prepare(source, { file })
	return describeHotState(state!, component?.exports)
}

it(`instruments only state definitions whose key and factory are statically known`, () => {
	const source = `
import { atom, getState, selector, Silo } from 'atom.io'
import * as IO from 'atom.io'
const __spaHotAtom = 'taken'
let pending
const { destructured } = { destructured: 1 }
const name = 'dynamic', key = 'k'
export const plain = atom({ key: 'plain', default: 0 })
export const quoted = atom({ 'key': 'quoted', default: 1n })
export const template = atom({ key: \`template\`, default: 0 })
export const spaced = IO.atom({ key: 'spaced', default: 0 })
export const derived = selector({ key: 'derived', get: ({ get }) => get(plain) })
export default atom({ key: 'fallback', default: 0 })
atom({ key: 'loose', default: 0 })
const duplicate = atom({ key: 'plain', default: 1 })
const interpolated = atom({ key: \`\${name}\`, default: 0 })
const identified = atom({ key: name, default: 0 })
const spread = atom({ ...{ default: 0 }, key: 'spread' })
const computed = atom({ [key]: 0, key: 'computed' })
const writable = selector({ key: 'writable', get: () => 0, set: () => {} })
const constant = selector({ key: 'constant', get: () => 0, const: true })
const extra = atom({ key: 'extra', default: 0 }, 1)
const options = { key: 'options', default: 0 }
const passed = atom(options)
const store = new Silo({ name: 'store', lifespan: 'ephemeral' })
const indexed = IO['atom']({ key: 'indexed', default: 0 })
const nested = store.IO.atom({ key: 'nested', default: 0 })
const foreign = store.atom({ key: 'foreign', default: 0 })
const read = getState(plain)
const invoked = (() => atom)()({ key: 'invoked', default: 0 })
const local = makeState()
`
	const { state } = prepare(source)
	expect([...state!.kinds]).toEqual([
		[`plain`, `hotAtom`],
		[`quoted`, `hotAtom`],
		[`template`, `hotAtom`],
		[`spaced`, `hotAtom`],
		[`derived`, `hotReadonlySelector`],
		[`fallback`, `hotAtom`],
		[`loose`, `hotAtom`],
	])
	expect([...state!.locals]).toEqual([
		`plain`,
		`quoted`,
		`template`,
		`spaced`,
		`derived`,
	])
	expect([...state!.bindings]).toEqual([
		`__spaHotAtom_`,
		`__spaHotReadonlySelector`,
	])
	for (const retained of [
		`duplicate`,
		`interpolated`,
		`identified`,
		`spread`,
		`computed`,
		`writable`,
		`constant`,
		`extra`,
		`passed`,
		`store`,
	])
		expect(state!.code).toContain(`"${retained}:`)
	for (const ignored of [`indexed`, `nested`, `foreign`, `read`, `invoked`])
		expect(state!.code).not.toContain(`"${ignored}:`)
	expect(state!.flush).toBe(`__spaFlushHotState`)
})

it(`leaves stateless modules alone until a previous version held state`, () => {
	const source = `export const value = 1`
	expect(prepare(source).state).toBeUndefined()
	const { state } = prepare(source, { accepted: true })
	expect(state!.kinds.size).toBe(0)
	expect(state!.code).toContain(`flushHotState as __spaFlushHotState`)
	expect(prepare(`export const = `, { accepted: true }).state).toBeNull()
})

it(`keeps Bun production branches authored and defers Bun state flushes`, () => {
	const source = `import { atom } from 'atom.io'
export const count = atom({ key: 'bun-count', default: 0 })
export function View() { return <p>count</p> }
`
	const { state, component } = prepare(source, {
		file: `/src/View.tsx`,
		bun: true,
	})
	expect(state!.code).toContain(`(import.meta.hot ? __spaHotAtom("`)
	expect(state!.code).toContain(`: atom({ key: 'bun-count', default: 0 }))`)
	expect(state!.flush).toBe(`() => __spaQueueBunState(__spaFlushHotState)`)
	expect(component!.exports).toEqual([`View`])
	expect(component!.code).toContain(`queueBunRefresh as __spaHotRefresh`)
	expect(component!.code).not.toContain(`register("/src/View.tsx", "count"`)
})

it.each([
	`const count = atom({ key: 'c', default: 0 }); let unset; export function View() { return <p>count</p> }`,
	`const count = atom({ key: 'c', default: 0 }); export default count; export function View() { return <p>count</p> }`,
])(`instruments components beside the state they define: %s`, (body) => {
	const source = `import { atom } from 'atom.io'; ${body}`
	for (const bun of [false, true]) {
		const { state, component } = prepare(source, {
			file: `/src/View.tsx`,
			bun,
		})
		expect(state!.kinds.get(`c`)).toBe(`hotAtom`)
		expect(component!.exports).toEqual([`View`])
	}
})

it.each([
	[
		`export function View() { return <p>before</p> }`,
		`export function View() { return <p>after</p> }`,
	],
	[
		`const View = () => <p>before</p>; export default View`,
		`const View = () => <p>after</p>; export default View`,
	],
	[
		`export default function View() { return <p>before</p> }`,
		`export default function View() { return <p>after</p> }`,
	],
	[
		`const View = () => <p>before</p>; export { View, count }`,
		`const View = () => <p>after</p>; export { View, count }`,
	],
])(
	`separates component edits from the rest of a state module: %s`,
	(before, after) => {
		const head = `import { atom } from 'atom.io';;
const count = atom({ key: 'count', default: 0 });
`
		const previous = boundary(head + before, `/src/View.tsx`)
		const next = boundary(head + after, `/src/View.tsx`)
		expect(next.componentExports).toBeDefined()
		expect(next.remainder).not.toBe(previous.remainder)
		expect(next.componentRemainder).toBe(previous.componentRemainder)
		expect(canReplaceHotState(previous, next)).toBe(true)
	},
)

it.each([
	[`export default 1`, `export default 2`],
	[
		`const label = 'a'; export default label`,
		`const label = 'b'; export default label`,
	],
	[
		`export default function () { return 1 }`,
		`export default function () { return 2 }`,
	],
	[`const label = 'a'; export { label }`, `const label = 'b'; export { label }`],
	[`function helper() { return 1 }`, `function helper() { return 2 }`],
])(
	`reloads state modules whose other runtime code changed: %s`,
	(before, after) => {
		const head = `import { atom } from 'atom.io'
export const count = atom({ key: 'count', default: 0 })
atom({ key: 'loose', default: 0 })
`
		const previous = boundary(head + before)
		expect(boundary(head + before)).toEqual(previous)
		expect(
			boundary(head.replace(`default: 0`, `default: 5`) + before).remainder,
		).toBe(previous.remainder)
		const next = boundary(head + after)
		expect(next.remainder).not.toBe(previous.remainder)
		expect(canReplaceHotState(previous, next)).toBe(false)
	},
)

it(`replaces state only when definitions keep their kind and other code is stable`, () => {
	const base: HotStateBoundary = {
		kinds: new Map([[`count`, `hotAtom`]]),
		remainder: `a`,
		componentRemainder: `c`,
		componentExports: `View`,
	}
	expect(canReplaceHotState(base, { ...base, remainder: `b` })).toBe(true)
	expect(
		canReplaceHotState(base, {
			...base,
			remainder: `b`,
			componentExports: `Other`,
		}),
	).toBe(false)
	expect(
		canReplaceHotState(base, {
			...base,
			remainder: `b`,
			componentRemainder: `d`,
		}),
	).toBe(false)
	expect(
		canReplaceHotState(base, {
			...base,
			remainder: `b`,
			componentExports: undefined,
		}),
	).toBe(false)
	expect(
		canReplaceHotState(base, {
			...base,
			kinds: new Map([[`count`, `hotReadonlySelector`]]),
		}),
	).toBe(false)
})
