import { inspect, isDeepStrictEqual, types } from "node:util"

import type { RelayStore } from "./bridge-protocol.ts"
import type { EcologyNode, EcologyOperation } from "./ecology.ts"
import { traceEcologyRoots } from "./ecology.ts"
import type { RemoteStoreSnapshot } from "./remote-protocol.ts"
import type { StoreRecording } from "./remote-read.ts"

type State = RemoteStoreSnapshot[`states`][number]
type Timeline = RemoteStoreSnapshot[`timelines`][number]
type Outcome = RemoteStoreSnapshot[`transactions`][number][`history`][number]
type OutcomeEvent = Outcome | Outcome[`subEvents`][number]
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

function brief(value: unknown): string {
	const text = show(value, true)
	return text.length > 80 ? text.slice(0, 79) + `…` : text
}

const preview = (state: State): string =>
	state.cache.status === `value` ? brief(state.cache.value) : `(uncached)`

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

const sameCache = (a: State, b: State): boolean =>
	a.cache.status === `value` && b.cache.status === `value`
		? isDeepStrictEqual(a.cache.value, b.cache.value)
		: a.cache.status === b.cache.status

const cacheJson = (state: State) =>
	state.cache.status === `value`
		? { cached: true, value: jsonValue(state.cache.value) }
		: { cached: false }

const position = (timeline: Timeline) => ({
	at: timeline.at,
	length: timeline.history.length,
})

const eventKey = (event: Exclude<OutcomeEvent, Outcome>): string =>
	`token` in event ? event.token.key : brief(event.key)

function touches(event: OutcomeEvent, filter: string): boolean {
	if (event.type !== `transaction_outcome`)
		return eventKey(event).includes(filter)
	return (
		event.token.key.includes(filter) ||
		event.subEvents.some((child) => touches(child, filter))
	)
}

function outcomeLines(
	event: OutcomeEvent,
	depth: number,
	lines: string[],
): void {
	const indent = `  `.repeat(depth)
	if (event.type === `transaction_outcome`) {
		lines.push(
			`${indent}transaction ${event.token.key}` +
				`(${event.params.map(brief).join(`, `)})` +
				(event.output === undefined ? `` : ` → ${brief(event.output)}`),
		)
		for (const child of event.subEvents) outcomeLines(child, depth + 1, lines)
	} else if (`update` in event)
		lines.push(
			`${indent}${event.token.key}: ` +
				`${brief(event.update.oldValue)} → ${brief(event.update.newValue)}`,
		)
	else
		lines.push(
			`${indent}${event.type.replaceAll(`_`, ` `)} ${eventKey(event)}` +
				(`value` in event ? ` = ${brief(event.value)}` : ``),
		)
}

function outcomeJson(event: OutcomeEvent): unknown {
	if (event.type === `transaction_outcome`)
		return {
			type: event.type,
			key: event.token.key,
			params: event.params.map(jsonValue),
			output: jsonValue(event.output),
			events: event.subEvents.map(outcomeJson),
		}
	return {
		type: event.type,
		key: eventKey(event),
		...(`update` in event && {
			before: jsonValue(event.update.oldValue),
			after: jsonValue(event.update.newValue),
		}),
		...(`value` in event && { value: jsonValue(event.value) }),
	}
}

export interface RecordingReportOptions {
	json?: boolean | undefined
	/** Keep states, timelines, and transactions that involve a key containing this text. */
	filter?: string | undefined
	/** Most transactions, and most states, to print. */
	limit?: number | undefined
}

/** Describe what changed between the start and the end of a recording. */
export function reportRecording(
	recording: StoreRecording,
	{ json, filter = ``, limit = 100 }: RecordingReportOptions = {},
): string {
	const { before, after } = recording
	const keep = ({ token }: { token: { key: string } }) =>
		token.key.includes(filter)
	const earlier = new Map(before.states.map((state) => [state.token.key, state]))
	const later = new Set(after.states.map((state) => state.token.key))
	const changes: (
		| { change: `changed`; before: State; after: State }
		| { change: `created`; after: State }
		| { change: `removed`; before: State }
	)[] = []
	for (const state of after.states.filter(keep)) {
		const previous = earlier.get(state.token.key)
		if (!previous) changes.push({ change: `created`, after: state })
		else if (state.revision !== previous.revision || !sameCache(previous, state))
			changes.push({ change: `changed`, before: previous, after: state })
	}
	for (const state of before.states.filter(keep))
		if (!later.has(state.token.key))
			changes.push({ change: `removed`, before: state })
	const started = new Map(
		before.timelines.map((timeline) => [timeline.token.key, timeline]),
	)
	const timelines: { key: string; before?: Timeline; after?: Timeline }[] = []
	for (const timeline of after.timelines.filter(keep)) {
		const { key } = timeline.token
		const previous = started.get(key)
		started.delete(key)
		if (previous?.revision !== timeline.revision)
			timelines.push({
				key,
				...(previous && { before: previous }),
				after: timeline,
			})
	}
	for (const timeline of [...started.values()].filter(keep))
		timelines.push({ key: timeline.token.key, before: timeline })
	const outcomes = recording.outcomes.filter((event) => touches(event, filter))
	/** The previews a changed state passed through, without consecutive repeats. */
	const path = (from: State, to: State): string[] => {
		const trail = recording.trails.get(to.token.key)
		const recent = trail?.recent ?? [to]
		const steps = [
			preview(from),
			...(trail && trail.frames > recent.length ? [`…`] : []),
			...recent.map(preview),
		]
		return steps.filter((step, at) => step !== steps[at - 1])
	}
	const shownChanges = changes.slice(0, limit)
	const shownOutcomes = outcomes.slice(0, limit)
	if (json)
		return JSON.stringify({
			elapsedMs: Math.round(recording.elapsed),
			ended: recording.ended,
			updates: recording.updates,
			transactionCount: outcomes.length,
			transactions: shownOutcomes.map(outcomeJson),
			stateCount: changes.length,
			states: shownChanges.map((entry) => {
				const { token, revision } = `after` in entry ? entry.after : entry.before
				return {
					change: entry.change,
					key: token.key,
					type: token.type,
					...(`before` in entry && { before: cacheJson(entry.before) }),
					...(`after` in entry && { after: cacheJson(entry.after) }),
					...(entry.change === `changed` && {
						updates: revision,
						path: path(entry.before, entry.after),
					}),
				}
			}),
			timelines: timelines.map((entry) => ({
				key: entry.key,
				before: entry.before ? position(entry.before) : null,
				after: entry.after ? position(entry.after) : null,
			})),
		})
	const lines = [
		`recorded ${(recording.elapsed / 1000).toFixed(1)}s · ` +
			`updates ${recording.updates}` +
			{
				closed: ` · the target closed the connection`,
				duration: ``,
				stopped: ` · stopped early`,
			}[recording.ended] +
			(filter ? ` (showing keys containing "${filter}")` : ``),
	]
	for (const outcome of shownOutcomes) outcomeLines(outcome, 0, lines)
	if (outcomes.length > shownOutcomes.length)
		lines.push(
			`… ${outcomes.length - shownOutcomes.length} more transactions; narrow with --filter or raise --limit`,
		)
	for (const entry of shownChanges) {
		if (entry.change !== `changed`) {
			const state = entry.change === `created` ? entry.after : entry.before
			lines.push(
				`${entry.change} ${kindOf(state)} ${state.token.key}` +
					(entry.change === `created` ? ` = ` : ` · was `) +
					preview(state),
			)
			continue
		}
		const label = `${kindOf(entry.after)} ${entry.after.token.key}`
		const steps = path(entry.before, entry.after)
		const { revision } = entry.after
		const updates = `${revision} update${revision === 1 ? `` : `s`}`
		// Say how many updates there were when the path does not show each one.
		const shown = steps.filter((step) => step !== `…`).length
		lines.push(
			steps.length > 1
				? `${label}: ${steps.join(` → `)}` +
						(revision >= shown ? ` · ${updates}` : ``)
				: `${label} = ${steps[0]} · ` +
						(sameCache(entry.before, entry.after)
							? `no net change after ${updates}`
							: `changed beyond this preview; use --json for the values`),
		)
	}
	if (changes.length > shownChanges.length)
		lines.push(
			`… ${changes.length - shownChanges.length} more states; narrow with --filter or raise --limit`,
		)
	const place = (timeline: Timeline | undefined) =>
		timeline ? `${timeline.at}/${timeline.history.length}` : `none`
	for (const entry of timelines)
		lines.push(
			`timeline ${entry.key}: at ${place(entry.before)} → ${place(entry.after)}`,
		)
	if (lines.length === 1) lines.push(`no changes`)
	return lines.join(`\n`)
}

/** List the browser stores a relay can reach. */
export function reportStores(
	stores: readonly RelayStore[],
	{ json }: { json?: boolean | undefined } = {},
	now = Date.now(),
): string {
	if (json) return JSON.stringify(stores)
	if (stores.length === 0)
		return `no browser stores are connected; open the app in a browser tab`
	return stores
		.map(
			({ id, url, title, connectedAt }) =>
				`${id}  ${url}` +
				(title ? `  ${JSON.stringify(title)}` : ``) +
				` · connected ${Math.max(0, Math.round((now - connectedAt) / 1000))}s ago`,
		)
		.join(`\n`)
}
