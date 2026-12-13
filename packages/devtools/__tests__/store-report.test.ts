// @vitest-environment node

import { Silo } from "atom.io"
import { expect, it } from "vitest"

import type { RemoteStoreSnapshot } from "../src/remote-protocol.ts"
import { exposeWholeStore } from "../src/remote-store.ts"
import { reportSnapshot, reportState, reportTrace } from "../src/store-report.ts"
import type { DevtoolsStoreTransport } from "../src/transport.ts"

function capture(silo: Silo, act: () => void = () => {}): RemoteStoreSnapshot {
	const snapshots: RemoteStoreSnapshot[] = []
	const transport: DevtoolsStoreTransport = {
		send(frame) {
			if (frame.type === `store`) snapshots.push(frame.snapshot)
		},
		listen() {},
		close() {},
	}
	const stop = exposeWholeStore(transport, silo, false)
	act()
	stop()
	exposeWholeStore(transport, silo, false)()
	return snapshots[1]
}

/** A version 1 capture predating operation records. */
function withoutOperations(store: RemoteStoreSnapshot): RemoteStoreSnapshot {
	const { version, nodes, edges, families, truncated, work } = store.ecology
	return {
		...store,
		ecology: { version, nodes, edges, families, truncated, work },
	}
}

function counter() {
	const silo = new Silo({
		name: `Counter`,
		lifespan: `ephemeral`,
		isProduction: false,
	})
	const countAtom = silo.atom<number>({ key: `count`, default: 2 })
	const doubledSelector = silo.selector<number>({
		key: `doubled`,
		get: ({ get }) => 2 * get(countAtom),
	})
	const quadrupledSelector = silo.selector<number>({
		key: `quadrupled`,
		get: ({ get }) => 2 * get(doubledSelector),
	})
	const sumSelector = silo.selector<number>({
		key: `sum`,
		get: ({ get }) => get(doubledSelector) + get(quadrupledSelector),
	})
	silo.selector<number>({ key: `lazy`, get: ({ get }) => get(countAtom) + 1 })
	const todoAtoms = silo.atomFamily<{ text: string; done: boolean }, string>({
		key: `todo`,
		default: (id) => ({ text: `Todo ` + id, done: false }),
	})
	silo.timeline({ key: `history`, scope: [countAtom, todoAtoms] })
	const incrementTransaction = silo.transaction<() => void>({
		key: `increment`,
		do: ({ set }) => {
			set(countAtom, (value) => value + 1)
		},
	})
	silo.getState(todoAtoms, `a`)
	silo.getState(todoAtoms, `b`)
	silo.subscribe(sumSelector, () => {})
	return capture(silo, () => {
		silo.runTransaction(incrementTransaction)()
	})
}

it(`lists a store's states, families, and operations`, () => {
	expect(reportSnapshot(counter())).toBe(
		[
			`store: states 7 · families 1 · transactions 1 · timelines 1`,
			`atom count = 3 · observers 2`,
			`atom todo("a") = { text: 'Todo a', done: false } · observers 1`,
			`atom todo("b") = { text: 'Todo b', done: false } · observers 1`,
			`selector doubled = 6 · from count`,
			`selector quadrupled = 12 · from doubled`,
			`selector sum = 18 · observers 1 · from doubled, quadrupled`,
			`selector lazy = (uncached)`,
			`family todo (atom_family): 2 members`,
			`transaction increment · wrote count`,
			`timeline history at 3/3 · tracks count, todo, todo("a"), todo("b")`,
		].join(`\n`),
	)
})

it(`filters and limits a listing and reports what the capture left out`, () => {
	const store = counter()
	const { ecology } = store
	const partial: RemoteStoreSnapshot = {
		...store,
		ecology: {
			...ecology,
			truncated: { ...ecology.truncated, nodes: true },
			families: [{ ...ecology.families[0], countComplete: false }],
			operations: {
				...ecology.operations!,
				truncated: true,
				records: [
					{
						type: `timeline_family`,
						key: `todoHistory`,
						memberKeys: [],
						memberCount: 0,
						countComplete: true,
					},
				],
			},
		},
	}
	expect(reportSnapshot(partial, { filter: `todo`, limit: 1 })).toBe(
		[
			`store: states 7 · families 1 · transactions 1 · timelines 1 (showing keys containing "todo")`,
			`graph capture truncated: nodes, operations`,
			`atom todo("a") = { text: 'Todo a', done: false } · observers 1`,
			`… 1 more; narrow with --filter or raise --limit`,
			`family todo (atom_family): at least 2 members`,
			`timeline family todoHistory`,
		].join(`\n`),
	)
	const legacy = withoutOperations(store)
	expect(reportSnapshot(legacy, { filter: `increment` })).not.toContain(`\n`)
})

it(`prints a listing as JSON`, () => {
	const store = { ...counter(), control: true }
	expect(JSON.parse(reportSnapshot(store, { json: true, filter: `o` }))).toEqual(
		{
			access: `control`,
			truncated: [],
			stateCount: 4,
			states: [
				expect.objectContaining({ key: `count`, observers: 2 }),
				expect.objectContaining({ key: `todo("a")`, type: `atom` }),
				expect.objectContaining({ key: `todo("b")`, cached: true }),
				{
					key: `doubled`,
					type: `readonly_pure_selector`,
					cached: true,
					preview: `6`,
					observers: 0,
					dependencies: [`count`],
				},
			],
			families: [
				{
					key: `todo`,
					type: `atom_family`,
					memberCount: 2,
					countComplete: true,
				},
			],
			operations: [
				{
					type: `timeline`,
					key: `history`,
					targets: [
						{ kind: `state`, key: `count` },
						{ kind: `family`, key: `todo` },
						{ kind: `state`, key: `todo("a")` },
						{ kind: `state`, key: `todo("b")` },
					],
				},
			],
		},
	)
	expect(JSON.parse(reportSnapshot(counter(), { json: true }))).toMatchObject({
		access: `inspect`,
		operations: [{ type: `transaction` }, { type: `timeline` }],
	})
})

it(`describes one state and what touches it`, () => {
	const store = counter()
	expect(reportState(store, `count`)).toBe(
		[
			`count`,
			`type: atom`,
			`value: 3`,
			`observers: 2`,
			`read by: doubled`,
			`written by transaction increment`,
			`tracked by timeline history`,
		].join(`\n`),
	)
	expect(reportState(store, `sum`)).toBe(
		[
			`sum`,
			`type: readonly_pure_selector`,
			`value: 18`,
			`observers: 1`,
			`depends on: doubled, quadrupled`,
		].join(`\n`),
	)
	expect(reportState(store, `lazy`)).toBe(
		[
			`lazy`,
			`type: readonly_pure_selector`,
			`value: (uncached: never evaluated, or evicted)`,
			`observers: 0`,
			`depends on: nothing recorded (none recorded until the selector is evaluated)`,
		].join(`\n`),
	)
	expect(reportState(store, `todo("a")`)).toBe(
		[
			`todo("a")`,
			`type: atom`,
			`family: todo, member "a"`,
			`value: { text: 'Todo a', done: false }`,
			`observers: 1`,
			`tracked by timeline history`,
		].join(`\n`),
	)
	const { ecology } = store
	const records = [
		...ecology.operations!.records.map((record) => ({
			...record,
			targets: (record.targets ?? []).filter(({ kind }) => kind === `family`),
		})),
		{ type: `transaction`, key: `idle` } as const,
	]
	const unlisted = {
		...store,
		ecology: { ...ecology, operations: { ...ecology.operations!, records } },
	}
	expect(reportState(unlisted, `todo("a")`)).toContain(
		`tracked by timeline history (through its family)`,
	)
	expect(reportState(unlisted, `count`)).not.toContain(`history`)
	const legacy = withoutOperations(store)
	expect(reportState(legacy, `count`)).not.toContain(`history`)
})

it(`bounds long values and explains gaps in the captured graph`, () => {
	const silo = new Silo({
		name: `Values`,
		lifespan: `ephemeral`,
		isProduction: false,
	})
	const rows = Array.from({ length: 40 }, (_, id) => ({ id, label: `Row` }))
	const rowsAtom = silo.atom<{ id: number; label: string }[]>({
		key: `rows`,
		default: rows,
	})
	const failureAtom = silo.atom<Error>({
		key: `failure`,
		default: new TypeError(`No`),
	})
	const firstSelector = silo.selector<{ id: number; label: string }>({
		key: `first`,
		get: ({ get }) => get(rowsAtom)[0],
	})
	silo.getState(failureAtom)
	silo.getState(firstSelector)
	const store = capture(silo)
	const text = reportState(store, `rows`, { maxChars: 30 })
	expect(text).toContain(`value:\n[\n  { id: 0, label: 'Row' },`)
	expect(text).toMatch(/… \(\d+ more characters; raise --max-chars\)/)
	const [, rowsLine, failureLine] = reportSnapshot(store).split(`\n`)
	expect(rowsLine).toMatch(/^atom rows = \[ \{ id: 0, label: 'Row' \}, .*…$/)
	expect(rowsLine).toHaveLength(`atom rows = `.length + 80)
	expect(failureLine).toBe(`atom failure = TypeError: No`)
	expect(reportState(store, `failure`)).toContain(`value: TypeError: No`)

	const { ecology } = store
	const node = ecology.nodes.find(({ key }) => key === `first`)!
	const rest = ecology.nodes.filter((other) => other !== node)
	expect(
		reportState({ ...store, ecology: { ...ecology, nodes: rest } }, `first`),
	).toBe(
		[
			`first`,
			`type: readonly_pure_selector`,
			`value: { id: 0, label: 'Row' }`,
			`depends on: rows (this state is outside the captured graph)`,
		].join(`\n`),
	)
	const cut = [...rest, { ...node, dependenciesTruncated: true }]
	expect(
		reportState({ ...store, ecology: { ...ecology, nodes: cut } }, `first`),
	).toContain(`depends on: rows (the graph capture reached its limit)`)
})

it(`describes a state as JSON, tagging values JSON cannot express`, () => {
	const silo = new Silo({
		name: `Values`,
		lifespan: `ephemeral`,
		isProduction: false,
	})
	const cyclic: { self?: unknown } = {}
	cyclic.self = cyclic
	const defaults = {
		tags: new Map([[`a`, new Set([1n])]]),
		failure: new RangeError(`Too far`),
		nothing: undefined,
		cyclic,
	}
	for (const [key, value] of Object.entries(defaults))
		silo.getState(silo.atom<unknown>({ key, default: value }))
	const todoAtoms = silo.atomFamily<number, string>({ key: `todo`, default: 0 })
	silo.getState(todoAtoms, `a`)
	silo.selector<number>({ key: `lazy`, get: () => 1 })
	const store = capture(silo)
	const read = (key: string) =>
		JSON.parse(reportState(store, key, { json: true }))
	expect(read(`tags`)).toEqual({
		key: `tags`,
		type: `atom`,
		family: null,
		cached: true,
		value: {
			$type: `Map`,
			entries: [
				[`a`, { $type: `Set`, values: [{ $type: `bigint`, value: `1` }] }],
			],
		},
		observers: 0,
		dependencies: { status: `not-applicable`, keys: [] },
		dependents: [],
		operations: [],
	})
	expect(read(`failure`).value).toEqual({
		$type: `Error`,
		name: `RangeError`,
		message: `Too far`,
	})
	expect(read(`nothing`).value).toEqual({ $type: `undefined` })
	expect(read(`cyclic`).value).toEqual({
		$type: `unserializable`,
		text: `<ref *1> { self: [Circular *1] }`,
	})
	expect(read(`todo("a")`).family).toEqual({ key: `todo`, subKey: `"a"` })
	expect(read(`lazy`)).toMatchObject({
		cached: false,
		dependencies: { status: `unknown` },
	})
	expect(read(`lazy`)).not.toHaveProperty(`value`)
})

it(`suggests keys when a state is not found`, () => {
	const silo = new Silo({
		name: `Keys`,
		lifespan: `ephemeral`,
		isProduction: false,
	})
	silo.atomFamily<number, string>({ key: `empty`, default: 0 })
	const todoAtoms = silo.atomFamily<number, number>({ key: `todo`, default: 0 })
	for (let id = 0; id < 10; id++) silo.getState(todoAtoms, id)
	const store = capture(silo)
	expect(() => reportState(store, `TODO`)).toThrow(
		`No state with key "TODO". Similar keys: todo(0), todo(1), todo(2), todo(3), todo(4), todo(5), todo(6), todo(7), +2 more`,
	)
	expect(() => reportTrace(store, `missing`)).toThrow(
		/^No state with key "missing"\.$/,
	)
	expect(() => reportState(store, `todo`)).toThrow(
		`"todo" is a family, not a state. Its members: todo(0), todo(1)`,
	)
	expect(() => reportState(store, `empty`)).toThrow(`Its members: none yet`)
})

it(`traces a state to the atoms it derives from`, () => {
	const store = counter()
	expect(reportTrace(store, `sum`)).toBe(
		[
			`sum = 18`,
			`  doubled = 6`,
			`    count = 3 [root]`,
			`  quadrupled = 12`,
			`    doubled = 6 [shown above]`,
			`roots: count`,
			`status: complete for the dependencies recorded so far`,
		].join(`\n`),
	)
	expect(reportTrace(store, `sum`, { limit: 2 })).toBe(
		[
			`sum = 18`,
			`  doubled = 6`,
			`… stopped at 2 lines; raise --limit to continue`,
			`roots: count`,
			`status: complete for the dependencies recorded so far`,
		].join(`\n`),
	)
	expect(reportTrace(store, `lazy`)).toBe(
		[
			`lazy = (uncached) [dependencies unknown]`,
			`roots: none`,
			`status: incomplete; no recorded dependencies for lazy`,
		].join(`\n`),
	)
	expect(JSON.parse(reportTrace(store, `quadrupled`, { json: true }))).toEqual({
		key: `quadrupled`,
		status: `observed`,
		roots: [`count`],
		unresolved: [],
		cycles: [],
		edges: [
			{ dependency: `count`, selector: `doubled` },
			{ dependency: `doubled`, selector: `quadrupled` },
		],
	})
})

it(`marks cycles and unregistered dependencies in a trace`, () => {
	const store = counter()
	const edges = [
		...store.ecology.edges,
		{ dependency: `sum`, selector: `doubled` },
		{ dependency: `gone`, selector: `doubled` },
	]
	expect(
		reportTrace({ ...store, ecology: { ...store.ecology, edges } }, `sum`),
	).toBe(
		[
			`sum = 18`,
			`  doubled = 6`,
			`    count = 3 [root]`,
			`    sum = 18 [shown above]`,
			`    gone [not a registered state]`,
			`  quadrupled = 12`,
			`    doubled = 6 [shown above]`,
			`roots: count`,
			`cycles: sum`,
			`status: incomplete; no recorded dependencies for gone`,
		].join(`\n`),
	)
})
