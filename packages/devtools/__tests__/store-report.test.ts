// @vitest-environment node

import { Silo } from "atom.io"
import { expect, it } from "vitest"

import type { RemoteStoreSnapshot } from "../src/remote-protocol.ts"
import { followStore, type StoreRecording } from "../src/remote-read.ts"
import { exposeWholeStore } from "../src/remote-store.ts"
import {
	reportRecording,
	reportSnapshot,
	reportState,
	reportStores,
	reportTrace,
} from "../src/store-report.ts"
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

/** Follow a store through each act, letting its updates publish between them. */
async function follow(
	silo: Silo,
	...acts: (() => void)[]
): Promise<StoreRecording> {
	let store: ReturnType<typeof followStore> | undefined
	let updates = 0
	const transport: DevtoolsStoreTransport = {
		send(frame) {
			if (frame.type === `store`) store = followStore(frame.snapshot)
			if (frame.type === `store-update`) {
				store?.update(frame.update)
				updates++
			}
		},
		listen() {},
		close() {},
	}
	const stop = exposeWholeStore(transport, silo, false)
	if (!store) throw new Error(`Expected an opening store frame`)
	const before = store.read()
	for (const act of acts) {
		act()
		await new Promise((resolve) => setImmediate(resolve))
	}
	stop()
	const { outcomes, trails } = store
	return {
		before,
		after: store.read(),
		outcomes,
		trails,
		updates,
		elapsed: 1234,
		ended: `duration`,
	}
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

function busy() {
	const silo = new Silo({
		name: `Busy`,
		lifespan: `ephemeral`,
		isProduction: false,
	})
	const countAtom = silo.atom<number>({ key: `count`, default: 2 })
	const doubledSelector = silo.selector<number>({
		key: `doubled`,
		get: ({ get }) => 2 * get(countAtom),
	})
	const lazySelector = silo.selector<number>({
		key: `lazy`,
		get: ({ get }) => get(countAtom) + 1,
	})
	const rowsAtom = silo.atom<number[]>({
		key: `rows`,
		default: Array.from({ length: 40 }, (_, row) => row),
	})
	const flagAtom = silo.atom<boolean>({ key: `flag`, default: false })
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
	const addTodoTransaction = silo.transaction<
		(id: string, text: string) => string
	>({
		key: `addTodo`,
		do: ({ set, run }, id, text) => {
			set(todoAtoms, id, { text, done: false })
			run(incrementTransaction)()
			return id
		},
	})
	silo.getState(todoAtoms, `a`)
	silo.getState(lazySelector)
	silo.getState(rowsAtom)
	silo.getState(flagAtom)
	silo.subscribe(doubledSelector, () => {})
	return follow(
		silo,
		() => {
			silo.runTransaction(incrementTransaction)()
		},
		() => {
			silo.runTransaction(addTodoTransaction)(`b`, `Buy milk`)
		},
		() => {
			silo.setState(flagAtom, true)
			silo.setState(flagAtom, false)
		},
		() => {
			silo.setState(rowsAtom, (rows) => rows.with(20, -1))
		},
		() => {
			silo.disposeState(todoAtoms, `a`)
		},
		...[5, 6, 7, 8].map((next) => () => {
			silo.setState(countAtom, next)
		}),
	)
}

it(`reports what changed during a recording`, async () => {
	const recording = await busy()
	expect(reportRecording(recording)).toBe(
		[
			`recorded 1.2s · updates 9`,
			`transaction increment()`,
			`  count: 2 → 3`,
			`transaction addTodo('b', 'Buy milk') → 'b'`,
			`  atom creation todo("b") = { text: 'Buy milk', done: false }`,
			`  transaction increment()`,
			`    count: 3 → 4`,
			`atom count: 2 → … → 4 → 5 → 6 → 7 → 8 · 6 updates`,
			`atom rows = [ 0, 1, 2, 3, ... 36 more items ] · changed beyond this preview; use --json for the values`,
			`atom flag = false · no net change after 1 update`,
			`selector doubled: 4 → … → 8 → 10 → 12 → 14 → 16 · 6 updates`,
			`selector lazy: 3 → (uncached)`,
			`created atom todo("b") = { text: 'Buy milk', done: false }`,
			`removed atom todo("a") · was { text: 'Todo a', done: false }`,
			`timeline history: at 1/1 → 8/8`,
		].join(`\n`),
	)
	expect(
		reportRecording(
			{ ...recording, ended: `stopped` },
			{ filter: `todo`, limit: 1 },
		),
	).toBe(
		[
			`recorded 1.2s · updates 9 · stopped early (showing keys containing "todo")`,
			`transaction addTodo('b', 'Buy milk') → 'b'`,
			`  atom creation todo("b") = { text: 'Buy milk', done: false }`,
			`  transaction increment()`,
			`    count: 3 → 4`,
			`created atom todo("b") = { text: 'Buy milk', done: false }`,
			`… 1 more states; narrow with --filter or raise --limit`,
		].join(`\n`),
	)
	const limited = reportRecording(recording, { filter: `count`, limit: 1 })
	expect(limited.split(`\n`).slice(1)).toEqual([
		`transaction increment()`,
		`  count: 2 → 3`,
		`… 1 more transactions; narrow with --filter or raise --limit`,
		`atom count: 2 → … → 4 → 5 → 6 → 7 → 8 · 6 updates`,
	])
})

it(`prints a recording as JSON`, async () => {
	const recording = await busy()
	const report = JSON.parse(reportRecording(recording, { json: true }))
	expect(report).toEqual({
		elapsedMs: 1234,
		ended: `duration`,
		updates: 9,
		transactionCount: 2,
		transactions: [
			{
				type: `transaction_outcome`,
				key: `increment`,
				params: [],
				output: { $type: `undefined` },
				events: [{ type: `atom_update`, key: `count`, before: 2, after: 3 }],
			},
			{
				type: `transaction_outcome`,
				key: `addTodo`,
				params: [`b`, `Buy milk`],
				output: `b`,
				events: [
					{
						type: `atom_creation`,
						key: `todo("b")`,
						value: { text: `Buy milk`, done: false },
					},
					expect.objectContaining({ key: `increment` }),
				],
			},
		],
		stateCount: 7,
		states: [
			{
				change: `changed`,
				key: `count`,
				type: `atom`,
				before: { cached: true, value: 2 },
				after: { cached: true, value: 8 },
				updates: 6,
				path: [`2`, `…`, `4`, `5`, `6`, `7`, `8`],
			},
			expect.objectContaining({ key: `rows`, updates: 1 }),
			expect.objectContaining({ key: `flag`, path: [`false`] }),
			expect.objectContaining({ key: `doubled` }),
			{
				change: `changed`,
				key: `lazy`,
				type: `readonly_pure_selector`,
				before: { cached: true, value: 3 },
				after: { cached: false },
				updates: 1,
				path: [`3`, `(uncached)`],
			},
			{
				change: `created`,
				key: `todo("b")`,
				type: `atom`,
				after: { cached: true, value: { text: `Buy milk`, done: false } },
			},
			{
				change: `removed`,
				key: `todo("a")`,
				type: `atom`,
				before: { cached: true, value: { text: `Todo a`, done: false } },
			},
		],
		timelines: [
			{
				key: `history`,
				before: { at: 1, length: 1 },
				after: { at: 8, length: 8 },
			},
		],
	})
})

it(`reports a quiet recording and changes it holds no trail for`, async () => {
	const silo = new Silo({
		name: `Quiet`,
		lifespan: `ephemeral`,
		isProduction: false,
	})
	const countAtom = silo.atom<number>({ key: `count`, default: 1 })
	silo.selector<number>({ key: `lazy`, get: ({ get }) => get(countAtom) })
	silo.getState(countAtom)
	silo.timeline({ key: `history`, scope: [countAtom] })
	const quiet = await follow(silo)
	expect(reportRecording({ ...quiet, ended: `closed` })).toBe(
		`recorded 1.2s · updates 0 · the target closed the connection\nno changes`,
	)
	const [count, lazy] = quiet.before.states
	const [history] = quiet.before.timelines
	const later = { ...history, token: { ...history.token, key: `later` } }
	const moved: StoreRecording = {
		...quiet,
		after: {
			...quiet.before,
			states: [{ ...count, cache: { status: `value`, value: 2 } }, lazy],
			timelines: [later],
		},
		outcomes: [
			{
				type: `transaction_outcome`,
				token: { key: `move`, type: `transaction` },
				id: `outcome`,
				timestamp: 0,
				params: [],
				output: undefined,
				subEvents: [
					{
						type: `molecule_creation`,
						key: `m`,
						provenance: `root`,
						timestamp: 0,
					},
				],
			},
		],
	}
	expect(reportRecording(moved)).toBe(
		[
			`recorded 1.2s · updates 0`,
			`transaction move()`,
			`  molecule creation 'm'`,
			`atom count: 1 → 2`,
			`timeline later: at none → 0/0`,
			`timeline history: at 0/0 → none`,
		].join(`\n`),
	)
	expect(JSON.parse(reportRecording(moved, { json: true }))).toMatchObject({
		transactions: [{ events: [{ type: `molecule_creation`, key: `'m'` }] }],
		states: [{ key: `count`, updates: 0, path: [`1`, `2`] }],
		timelines: [
			{ key: `later`, before: null, after: { at: 0, length: 0 } },
			{ key: `history`, before: { at: 0, length: 0 }, after: null },
		],
	})
	expect(reportRecording(moved, { filter: `m` })).toBe(
		[
			`recorded 1.2s · updates 0 (showing keys containing "m")`,
			`transaction move()`,
			`  molecule creation 'm'`,
		].join(`\n`),
	)
	expect(reportRecording(moved, { filter: `history` })).toBe(
		[
			`recorded 1.2s · updates 0 (showing keys containing "history")`,
			`timeline history: at 0/0 → none`,
		].join(`\n`),
	)
})

it(`lists the browser stores behind a relay`, () => {
	const stores = [
		{
			id: `3fa9c1`,
			url: `http://localhost:5173/`,
			title: `Todos`,
			connectedAt: 0,
		},
		{
			id: `b20e77`,
			url: `http://localhost:5173/admin`,
			title: ``,
			connectedAt: 9_600,
		},
	]
	expect(reportStores(stores, {}, 10_000)).toBe(
		`3fa9c1  http://localhost:5173/  "Todos" · connected 10s ago\n` +
			`b20e77  http://localhost:5173/admin · connected 0s ago`,
	)
	// A clock that differs from the relay's never reports a connection in the future.
	expect(reportStores(stores.slice(1), undefined, 0)).toContain(
		`connected 0s ago`,
	)
	expect(reportStores(stores.slice(0, 1))).toMatch(/connected \d+s ago$/)
	expect(JSON.parse(reportStores(stores, { json: true }))).toEqual(stores)
	expect(reportStores([])).toMatch(
		/no browser stores are connected; open the app/,
	)
})
