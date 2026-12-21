import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { PluginBuilder } from "bun"
import { parseSync } from "oxc-parser"
import { afterAll, expect, it } from "vitest"

import defaultPlugin, {
	createSpaBunPlugin,
	type SpaBunPluginOptions,
} from "../src/bun.ts"

type Load = (args: {
	path: string
	loader: string
	side?: `client` | `server` | undefined
}) => Promise<{ contents: string; loader: string } | undefined>

const directory = mkdtempSync(join(tmpdir(), `spa-bun-plugin-`))
mkdirSync(join(directory, `node_modules`))
afterAll(() => {
	rmSync(directory, { recursive: true, force: true })
})

function setup(options?: SpaBunPluginOptions) {
	const filters: unknown[] = []
	let load: Load | undefined
	void createSpaBunPlugin(options).setup({
		config: {},
		onLoad(filter: unknown, callback: Load) {
			filters.push(filter)
			load = callback
		},
	} as unknown as PluginBuilder)
	expect(filters).toEqual([
		{ filter: /\.(?:[cm]?[jt]s|[jt]sx)$/, namespace: `file` },
	])
	return async (name: string, source: string, side?: `client` | `server`) => {
		const path = join(directory, name)
		writeFileSync(path, source)
		const loader = name.split(`.`).pop()!
		const result = await load!({ path, loader, side })
		if (result)
			expect(
				parseSync(`module.${result.loader}`, result.contents).errors,
			).toEqual([])
		return result
	}
}

function hot(contents: string) {
	return {
		signature: JSON.parse(
			/data\.atomIoSpaSignature = (.*);/.exec(contents)![1],
		) as unknown,
		accepts: contents.includes(`import.meta.hot.accept();`),
		mapped: contents.includes(
			`//# sourceMappingURL=data:application/json;base64,`,
		),
	}
}

it(`registers only for Bun builds that carry a config`, () => {
	expect(defaultPlugin.name).toBe(`@atom.io/spa`)
	void defaultPlugin.setup({
		onLoad: () => {
			throw new Error(`registered without a build config`)
		},
	} as unknown as PluginBuilder)
})

it(`leaves server builds and dependencies to Bun`, async () => {
	const load = setup()
	expect(
		await load(`Server.tsx`, `export const View = () => <i/>`, `server`),
	).toBeUndefined()
	expect(
		await load(`node_modules/dependency.ts`, `export const value = 1`),
	).toBeUndefined()
})

it(`self-accepts safe modules and reloads when their runtime boundary changes`, async () => {
	const load = setup()
	const inert = (await load(`inert.ts`, `console.log('side effect')`))!
	expect(inert.loader).toBe(`ts`)
	expect(inert.contents.startsWith(`console.log('side effect')`)).toBe(true)
	expect(hot(inert.contents)).toEqual({
		signature: null,
		accepts: false,
		mapped: false,
	})
	const runtime = (await load(`runtime.js`, `export const value = 1`))!
	expect(runtime.loader).toBe(`js`)
	expect(hot(runtime.contents)).toMatchObject({ accepts: true, mapped: false })
	expect(hot(runtime.contents).signature).toMatch(/^[0-9a-f]{64}$/)
	const edited = (await load(`runtime.js`, `export const value = 2`))!
	expect(hot(edited.contents).signature).not.toBe(
		hot(runtime.contents).signature,
	)
	expect(edited.contents).toContain(`globalThis.location.reload()`)
})

it(`lets Bun components accept themselves under a stable export signature`, async () => {
	const load = setup()
	const view = (await load(
		`View.tsx`,
		`export function View() { return <p>view</p> }`,
	))!
	expect(view.loader).toBe(`ts`)
	expect(view.contents).toContain(`View = __spaHotRegister(`)
	expect(hot(view.contents)).toEqual({
		signature: JSON.stringify([`View`]),
		accepts: false,
		mapped: true,
	})
	const mixed = (await load(
		`Mixed.jsx`,
		`export const value = 1; export function View() { return <p>view</p> }`,
	))!
	expect(mixed.loader).toBe(`js`)
	expect(mixed.contents).not.toContain(`@atom.io/spa/hot`)
	expect(hot(mixed.contents)).toMatchObject({ accepts: true, mapped: true })
	expect(hot(mixed.contents).signature).toMatch(/^[0-9a-f]{64}$/)
})

it(`keeps Bun state signatures while edits stay within their definitions`, async () => {
	const load = setup({ experimentalStateHmr: true })
	const source = `import { atom } from 'atom.io'
export const label = 'count'
export const count = atom({ key: 'count', default: 0 })
`
	const first = (await load(`state.ts`, source))!
	expect(first.contents).toContain(`__spaHotAtom(`)
	expect(first.contents).toContain(
		`import.meta.hot.on("bun:afterUpdate", () => __spaQueueBunState(__spaFlushHotState));`,
	)
	expect(hot(first.contents)).toEqual({
		signature: `state:1`,
		accepts: true,
		mapped: true,
	})
	const tuned = (await load(
		`state.ts`,
		source.replace(`default: 0`, `default: 1`),
	))!
	expect(hot(tuned.contents).signature).toBe(`state:1`)
	const relabeled = (await load(
		`state.ts`,
		source.replace(`'count'`, `'total'`),
	))!
	expect(hot(relabeled.contents).signature).toBe(`state:2`)

	const view = `import { atom } from 'atom.io'
export const shown = atom({ key: 'shown', default: true })
export function View() { return <p>before</p> }
`
	const component = (await load(`StateView.tsx`, view))!
	expect(component.contents).toContain(`queueBunRefresh as __spaHotRefresh`)
	expect(hot(component.contents)).toEqual({
		signature: `state:3`,
		accepts: false,
		mapped: true,
	})
	const restyled = (await load(
		`StateView.tsx`,
		view.replace(`before`, `after`),
	))!
	expect(hot(restyled.contents).signature).toBe(`state:3`)
	const plain = (await load(`plain.ts`, `export const value = 1`))!
	expect(plain.contents).not.toContain(`atom.io/internal`)
	expect(hot(plain.contents).signature).toMatch(/^[0-9a-f]{64}$/)
})
