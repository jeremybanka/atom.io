import { inspect, types } from "node:util"

import type { EcologyNode, EcologyOperation } from "./ecology.ts"
import { traceEcologyRoots } from "./ecology.ts"
import type { RemoteStoreSnapshot } from "./remote-protocol.ts"

type State = RemoteStoreSnapshot[`states`][number]
type Operation = {
	type: EcologyOperation[`type`]
	key: string
	via: `family` | `state`
}

function index(snapshot: RemoteStoreSnapshot) {
	const states = new Map(
		snapshot.states.map((state) => [state.token.key, state]),
	)
	const nodes = new Map(snapshot.ecology.nodes.map((node) => [node.key, node]))
	const dependencies = new Map<string, string[]>()
	const dependents = new Map<string, string[]>()
	const link = (map: Map<string, string[]>, from: string, to: string) => {
		const keys = map.get(from)
		if (keys) keys.push(to)
		else map.set(from, [to])
	}
	for (const { dependency, selector } of snapshot.ecology.edges) {
		link(dependencies, selector, dependency)
		link(dependents, dependency, selector)
	}
	return { states, nodes, dependencies, dependents }
}
type Index = ReturnType<typeof index>

const kindOf = (state: State) =>
	state.token.type.includes(`selector`) ? `selector` : `atom`

function show(value: unknown, compact: boolean): string {
	// A decoded Error's stack describes this process, not the target.
	if (types.isNativeError(value)) return `${value.name}: ${value.message}`
	return inspect(value, {
		depth: compact ? 1 : Infinity,
		breakLength: compact ? Infinity : 100,
		maxArrayLength: compact ? 4 : Infinity,
		maxStringLength: compact ? 40 : Infinity,
	})
}

function clip(text: string, limit: number): string {
	return text.length > limit
		? text.slice(0, limit) +
				`… (${text.length - limit} more characters; raise --max-chars)`
		: text
}

function preview(state: State): string {
	if (state.cache.status !== `value`) return `(uncached)`
	const text = show(state.cache.value, true)
	return text.length > 80 ? text.slice(0, 79) + `…` : text
}

/** Convert a decoded store value to plain JSON, tagging what JSON cannot express. */
function jsonValue(value: unknown): unknown {
	try {
		const text: string | undefined = JSON.stringify(
			value,
			(_, entry: unknown) => {
				if (typeof entry === `bigint`)
					return { $type: `bigint`, value: `${entry}` }
				if (types.isMap(entry)) return { $type: `Map`, entries: [...entry] }
				if (types.isSet(entry)) return { $type: `Set`, values: [...entry] }
				if (types.isNativeError(entry))
					return { $type: `Error`, name: entry.name, message: entry.message }
				return entry
			},
		)
		return text === undefined ? { $type: `undefined` } : JSON.parse(text)
	} catch {
		return { $type: `unserializable`, text: show(value, false) }
	}
}

function list(keys: readonly string[], limit = 8): string {
	return keys.length > limit
		? `${keys.slice(0, limit).join(`, `)}, +${keys.length - limit} more`
		: keys.join(`, `)
}

function requireState(
	snapshot: RemoteStoreSnapshot,
	{ states }: Index,
	key: string,
) {
	const state = states.get(key)
	if (state) return state
	const family = snapshot.ecology.families.find((entry) => entry.key === key)
	if (family)
		throw new Error(
			`"${key}" is a family, not a state. Its members: ` +
				(list(family.memberKeys) || `none yet`),
		)
	const needle = key.toLowerCase()
	const similar = [...states.keys()].filter((candidate) =>
		candidate.toLowerCase().includes(needle),
	)
	throw new Error(
		`No state with key "${key}".` +
			(similar.length ? ` Similar keys: ${list(similar)}` : ``),
	)
}

function operationsOn(snapshot: RemoteStoreSnapshot, state: State): Operation[] {
	const found: Operation[] = []
	const { key, family } = state.token
	for (const operation of snapshot.ecology.operations?.records ?? []) {
		const targets = operation.targets ?? []
		const via = targets.some(
			(target) => target.kind === `state` && target.key === key,
		)
			? `state`
			: targets.some(
						(target) => target.kind === `family` && target.key === family?.key,
				  )
				? `family`
				: undefined
		if (via) found.push({ type: operation.type, key: operation.key, via })
	}
	return found
}

function dependencyStatus(
	state: State,
	node: EcologyNode | undefined,
): `not-applicable` | `not-captured` | `observed` | `truncated` | `unknown` {
	if (kindOf(state) === `atom`) return `not-applicable`
	if (!node) return `not-captured`
	return node.dependenciesTruncated ? `truncated` : node.dependencies
}

const dependencyNotes = {
	"not-captured": `this state is outside the captured graph`,
	truncated: `the graph capture reached its limit`,
	unknown: `none recorded until the selector is evaluated`,
} as const

export interface SnapshotReportOptions {
	json?: boolean | undefined
	/** Keep records whose key contains this text. */
	filter?: string | undefined
	/** Most state rows to print. */
	limit?: number | undefined
}

/** List the store's states, families, and operations. */
export function reportSnapshot(
	snapshot: RemoteStoreSnapshot,
	{ json, filter = ``, limit = 100 }: SnapshotReportOptions = {},
): string {
	const graph = index(snapshot)
	const keep = ({ key }: { key: string }) => key.includes(filter)
	const states = snapshot.states.filter(({ token }) => keep(token))
	const families = snapshot.ecology.families.filter(keep)
	const operations = (snapshot.ecology.operations?.records ?? []).filter(keep)
	const truncated = [
		...Object.entries(snapshot.ecology.truncated)
			.filter(([, cut]) => cut)
			.map(([part]) => part),
		...(snapshot.ecology.operations?.truncated ? [`operations`] : []),
	]
	const shown = states.slice(0, limit)
	if (json)
		return JSON.stringify({
			access: snapshot.control ? `control` : `inspect`,
			truncated,
			stateCount: states.length,
			states: shown.map((state) => ({
				key: state.token.key,
				type: state.token.type,
				cached: state.cache.status === `value`,
				preview: preview(state),
				observers: graph.nodes.get(state.token.key)?.observerCount,
				dependencies: graph.dependencies.get(state.token.key) ?? [],
			})),
			families: families.map(({ key, type, memberCount, countComplete }) => ({
				key,
				type,
				memberCount,
				countComplete,
			})),
			operations: operations.map(({ type, key, targets = [] }) => ({
				type,
				key,
				targets,
			})),
		})
	const lines = [
		`store: states ${snapshot.states.length} · ` +
			`families ${snapshot.ecology.families.length} · ` +
			`transactions ${snapshot.transactions.length} · ` +
			`timelines ${snapshot.timelines.length}` +
			(filter ? ` (showing keys containing "${filter}")` : ``),
	]
	if (truncated.length)
		lines.push(`graph capture truncated: ${truncated.join(`, `)}`)
	for (const state of shown) {
		const { key } = state.token
		const observers = graph.nodes.get(key)?.observerCount
		const dependencies = graph.dependencies.get(key)
		lines.push(
			`${kindOf(state)} ${key} = ${preview(state)}` +
				(observers ? ` · observers ${observers}` : ``) +
				(dependencies ? ` · from ${list(dependencies, 5)}` : ``),
		)
	}
	if (states.length > shown.length)
		lines.push(
			`… ${states.length - shown.length} more; narrow with --filter or raise --limit`,
		)
	for (const { key, type, memberCount, countComplete } of families)
		lines.push(
			`family ${key} (${type}): ${countComplete ? `` : `at least `}${memberCount} members`,
		)
	for (const operation of operations) {
		const targets = (operation.targets ?? []).map(({ key }) => key)
		lines.push(
			operation.type.replace(`_`, ` `) +
				` ${operation.key}` +
				(operation.type === `timeline`
					? ` at ${operation.at}/${operation.historyLength}`
					: ``) +
				(targets.length
					? ` · ${operation.type === `transaction` ? `wrote` : `tracks`} ${list(targets, 5)}`
					: ``),
		)
	}
	return lines.join(`\n`)
}

export interface StateReportOptions {
	json?: boolean | undefined
	/** Most characters of the value to print as text. */
	maxChars?: number | undefined
}

/** Describe one state: its cached value and what it is connected to. */
export function reportState(
	snapshot: RemoteStoreSnapshot,
	key: string,
	{ json, maxChars = 8_000 }: StateReportOptions = {},
): string {
	const graph = index(snapshot)
	const state = requireState(snapshot, graph, key)
	const node = graph.nodes.get(key)
	const status = dependencyStatus(state, node)
	const dependencies = graph.dependencies.get(key) ?? []
	const dependents = graph.dependents.get(key) ?? []
	const operations = operationsOn(snapshot, state)
	const { family } = state.token
	const cached = state.cache.status === `value`
	if (json)
		return JSON.stringify({
			key,
			type: state.token.type,
			family: family ? { key: family.key, subKey: family.subKey } : null,
			cached,
			...(state.cache.status === `value` && {
				value: jsonValue(state.cache.value),
			}),
			observers: node?.observerCount,
			dependencies: { status, keys: dependencies },
			dependents,
			operations,
		})
	const value =
		state.cache.status === `value`
			? clip(show(state.cache.value, false), maxChars)
			: `(uncached: never evaluated, or evicted)`
	const lines = [
		key,
		`type: ${state.token.type}`,
		...(family ? [`family: ${family.key}, member ${family.subKey}`] : []),
		value.includes(`\n`) ? `value:\n${value}` : `value: ${value}`,
	]
	if (node?.observerCount !== undefined)
		lines.push(`observers: ${node.observerCount}`)
	if (status !== `not-applicable`)
		lines.push(
			`depends on: ` +
				(dependencies.length ? list(dependencies, 50) : `nothing recorded`) +
				(status === `observed` ? `` : ` (${dependencyNotes[status]})`),
		)
	if (dependents.length) lines.push(`read by: ${list(dependents, 50)}`)
	for (const operation of operations)
		lines.push(
			(operation.type === `transaction` ? `written by` : `tracked by`) +
				` ${operation.type.replace(`_`, ` `)} ${operation.key}` +
				(operation.via === `family` ? ` (through its family)` : ``),
		)
	return lines.join(`\n`)
}

export interface TraceReportOptions {
	json?: boolean | undefined
	/** Most tree lines to print as text. */
	limit?: number | undefined
}

/** Walk a state's recorded dependencies up to the atoms it derives from. */
export function reportTrace(
	snapshot: RemoteStoreSnapshot,
	key: string,
	{ json, limit = 100 }: TraceReportOptions = {},
): string {
	const graph = index(snapshot)
	requireState(snapshot, graph, key)
	const trace = traceEcologyRoots(snapshot.ecology, key)
	if (json) {
		const visited = new Set(trace.visitedKeys)
		return JSON.stringify({
			key,
			status: trace.status,
			roots: trace.rootKeys,
			unresolved: trace.unresolvedKeys,
			cycles: trace.cycleKeys,
			edges: snapshot.ecology.edges.filter(({ selector }) =>
				visited.has(selector),
			),
		})
	}
	const unresolved = new Set(trace.unresolvedKeys)
	const lines: string[] = []
	const printed = new Set<string>()
	const pending = [{ key, depth: 0 }]
	while (pending.length && lines.length < limit) {
		const next = pending.pop()!
		const state = graph.states.get(next.key)
		const upstream = graph.dependencies.get(next.key) ?? []
		const repeated = printed.has(next.key) && upstream.length > 0
		const note = repeated
			? ` [shown above]`
			: !state
				? ` [not a registered state]`
				: kindOf(state) === `atom`
					? ` [root]`
					: unresolved.has(next.key)
						? ` [dependencies unknown]`
						: ``
		lines.push(
			`  `.repeat(next.depth) +
				next.key +
				(state ? ` = ${preview(state)}` : ``) +
				note,
		)
		if (repeated) continue
		printed.add(next.key)
		for (let i = upstream.length - 1; i >= 0; i--)
			pending.push({ key: upstream[i], depth: next.depth + 1 })
	}
	if (pending.length)
		lines.push(`… stopped at ${limit} lines; raise --limit to continue`)
	lines.push(`roots: ${list(trace.rootKeys, 50) || `none`}`)
	if (trace.cycleKeys.length) lines.push(`cycles: ${list(trace.cycleKeys, 50)}`)
	lines.push(
		`status: ` +
			{
				observed: `complete for the dependencies recorded so far`,
				incomplete: `incomplete; no recorded dependencies for ${list(trace.unresolvedKeys, 50)}`,
				truncated: `truncated; the graph is too large to trace fully`,
			}[trace.status],
	)
	return lines.join(`\n`)
}
