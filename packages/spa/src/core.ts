import type {
	disposeState,
	ReadableFamilyToken,
	ReadableToken,
	RegularAtomFamilyToken,
	RegularAtomToken,
	Setter,
	TimelineFamilyToken,
	TimelineManageable,
	TimelineToken,
	TransactionToken,
	ViewOf,
	WritableFamilyToken,
	WritableToken,
} from "atom.io"
import type { Canonical } from "atom.io/foundations/canonical"
import type { RootStore } from "atom.io/internal"
import {
	actUponStore,
	clearTimelineInStore,
	disposeFromStore,
	findInStore,
	findTimelineInStore,
	getFromStore,
	getTimelineTransactionAtHead,
	IMPLICIT,
	setIntoStore,
	subscribeToState,
	subscribeToTimeline,
	timeTravel,
	timeTravelTransactionGroupInStore,
	withdraw,
} from "atom.io/internal"

import type { Capability } from "./capabilities.ts"
import type {
	ExitParticipant,
	PresenceCoordinator,
	PresenceTarget,
} from "./presence.ts"

export type Cleanup = () => void
// A callable interface permits the recursive Children union. A type alias does not.
/* oxlint-disable typescript/prefer-function-type -- A callable interface is required for recursive Children. */
export interface Accessor<T> {
	(): T
}
/* oxlint-enable typescript/prefer-function-type */
export type Component<P = any> = (props: P) => Children
/** A JSX descriptor for an intrinsic tag, component, or fragment. */
export interface SpaElement {
	type: string | Component | null
	props: Record<string, any>
}
/** Renderable content, including nested groups and reactive accessors. */
export type Children =
	| SpaElement
	| string
	| number
	| bigint
	| boolean
	| null
	| undefined
	| readonly Children[]
	| Accessor<Children>
/** Optional development instrumentation for one DOM root and its component instances. */
export interface PageInspection {
	component(name: string): PageInspection
	node(node: Node): void
	subscribe(store: RootStore, key: string): Cleanup
}
export interface RootOptions {
	/** Enabled by the development DOM renderer. */
	inspectPage?: (
		host: Element,
		store: RootStore,
	) => PageInspection & { dispose(): void }
	capabilities?: readonly Capability[]
	store?: RootStore
	idPrefix?: string
	onError?: (error: unknown) => void
}
interface BoundaryOptions extends Omit<
	RootOptions,
	`capabilities` | `inspectPage`
> {
	_capabilities?: Map<string, Capability>
}
export interface Scope {
	_inspection?: PageInspection
	_exiting?: boolean
	_exits?: Set<ExitParticipant>
	_targets?: Set<PresenceTarget>
	_root: Root
	_parent?: Scope | undefined
	_options?: BoundaryOptions | undefined
	_setupOrder: number
	_cleanups: Set<Cleanup | Scope>
	_updates: Cleanup[]
	_dead: boolean
}
export interface Root extends Scope {
	_onRead?:
		| ((value: unknown, token: ReadableToken<unknown>, store: RootStore) => void)
		| undefined
	_presence?: PresenceCoordinator
	_presenceFactory?: Capability[`presence`]
	_capabilities: Map<string, Capability>
	_boundaryCapabilities?: Map<Capability, number>
	_prepareCapability?: ((capability: Capability) => void) | undefined
	_failure?: { error: unknown; report: Root[`error`] } | undefined
	_store: RootStore
	_prefix: string
	_id: number
	_queue: Set<Cleanup>
	_enqueueCount?: number
	_mounts: Cleanup[] | undefined
	_mounted?: boolean
	_commits?: Set<CommitJob>
	/** The outer flush tracks native insertions when a DOM node mounts. */
	_flushing?: Set<Node> | undefined
	_forms?: Set<() => boolean>
	_host?: Element
	flush: Cleanup
	_flushScene?: (scope: Scope) => void
	error: (error: unknown) => void
}

interface CommitJob {
	scope: Scope
	order: number
	run: Cleanup
	loopError: Error | undefined
}
interface CommitGroup {
	order: number
	children: CommitGroup[]
	jobs: CommitJob[]
}

export let owner: Scope | undefined
type Subscribe = (notify: Cleanup) => Cleanup
let tracking: ((subscribe: Subscribe) => void) | undefined
let serial = 0
let setupOrder = 0

function scopedErrorHandler(
	scope: Scope,
	error: unknown,
): Root[`error`] | undefined {
	const failure = scope._root._failure
	return failure && Object.is(failure.error, error)
		? failure.report
		: scope._options?.onError
}
function throwScopedError(
	scope: Scope,
	error: unknown,
	report = scopedErrorHandler(scope, error),
): never {
	if (report) scope._root._failure = { error, report }
	throw error
}
export function within<T>(scope: Scope, run: () => T): T {
	const previous = owner
	owner = scope
	try {
		return run()
	} catch (error) {
		throwScopedError(scope, error)
	} finally {
		owner = previous
	}
}
export function untrack<T>(run: () => T): T {
	const previous = tracking
	tracking = undefined
	try {
		return run()
	} finally {
		tracking = previous
	}
}
export function createScope(parent?: Scope): Scope {
	const child: Scope = {
		_root: parent?._root as Root,
		_parent: parent,
		_options: parent?._options,
		_setupOrder: setupOrder++,
		_cleanups: new Set(),
		_updates: [],
		_dead: false,
	}
	if (import.meta.env.DEV && parent?._inspection)
		child._inspection = parent._inspection
	parent?._cleanups.add(child)
	return child
}
export function fail(scope: Scope, error: unknown): never {
	const report = scopedErrorHandler(scope, error)
	try {
		dispose(scope)
	} catch (cleanup) {
		throwScopedError(scope, new AggregateError([error, cleanup]), report)
	}
	throw error
}
export function dispose(scope: Scope): void {
	if (scope._dead) return
	scope._dead = true
	const errors: unknown[] = []
	let report: Root[`error`] | undefined
	const record = (error: unknown) => {
		errors.push(error)
		// Keep the first boundary handler as nested disposal wraps its errors.
		report ??= scopedErrorHandler(scope, error)
	}
	try {
		scope._root._presence?.forget(scope)
	} catch (error) {
		record(error)
	}
	for (const cleanup of [...scope._cleanups].reverse()) {
		try {
			typeof cleanup === `function` ? cleanup() : dispose(cleanup)
		} catch (error) {
			record(error)
		}
	}
	scope._parent?._cleanups.delete(scope)
	scope._cleanups.clear()
	scope._targets?.clear()
	scope._updates.length = 0
	if (errors.length) throwScopedError(scope, new AggregateError(errors), report)
}
export function invalidate(scope: Scope): void {
	for (const run of scope._updates) enqueue(scope, run)
	for (const child of scope._cleanups)
		if (typeof child !== `function`) invalidate(child)
}
export function enqueue(scope: Scope, run: Cleanup): void {
	if (!isPresent(scope)) return
	const root = scope._root
	if (!root._queue.size && !root._flushing)
		queueMicrotask(() => {
			try {
				root.flush()
			} catch (error) {
				const report = scopedErrorHandler(root, error) ?? root.error
				root._failure = undefined
				report(error)
			}
		})
	// A write can invalidate an observer that is already pending.
	if (import.meta.env.DEV) root._enqueueCount = (root._enqueueCount ?? 0) + 1
	root._queue.add(run)
}

function runCommits(root: Root, pending: Set<CommitJob>): CommitJob | undefined {
	const top: CommitGroup = { order: root._setupOrder, children: [], jobs: [] }
	const groups = new Map<Scope, CommitGroup>([[root, top]])
	// Keep only branches with pending work. Visit siblings in setup order.
	const groupFor = (scope: Scope): CommitGroup => {
		let group = groups.get(scope)
		if (!group) {
			group = { order: scope._setupOrder, children: [], jobs: [] }
			groups.set(scope, group)
			groupFor(scope._parent!).children.push(group)
		}
		return group
	}
	for (const job of [...pending].sort((a, b) => a.order - b.order))
		groupFor(job.scope).jobs.push(job)
	let last: CommitJob | undefined
	const visit = (group: CommitGroup) => {
		for (const child of group.children.sort((a, b) => a.order - b.order))
			visit(child)
		for (const job of group.jobs) {
			if (pending.delete(job) && isPresent(job.scope)) {
				const enqueueCount = import.meta.env.DEV ? root._enqueueCount : undefined
				job.run()
				if (import.meta.env.DEV && root._enqueueCount !== enqueueCount)
					last = job
			}
		}
	}
	visit(top)
	return last
}

function capabilityMap(list: readonly Capability[] | undefined) {
	const capabilities = new Map<string, Capability>()
	for (const capability of list ?? []) {
		if (capabilities.has(capability.namespace))
			throw new Error(`spa: duplicate capability ${capability.namespace}`)
		capabilities.set(capability.namespace, capability)
	}
	return capabilities
}
function registerPresence(root: Root, capability: Capability): void {
	const create = capability.presence
	if (!create) return
	if (root._presence) {
		if (root._presenceFactory !== create)
			throw new Error(`spa: multiple presence coordinators`)
	} else {
		root._presence = create(root)
		root._presenceFactory = create
	}
}
export function scopeCapabilities(scope: Scope): Map<string, Capability> {
	return scope._options?._capabilities ?? scope._root._capabilities
}
export function reportScopeError(scope: Scope, error: unknown): void {
	const report = scopedErrorHandler(scope, error) ?? scope._root.error
	try {
		fail(scope._root, error)
	} catch (failure) {
		scope._root._failure = undefined
		report(failure)
	}
}

/** Override root options for these children while sharing their parent's ownership. */
export function RootBoundary(
	props: Omit<RootOptions, `inspectPage`> & { children?: Children },
): Children {
	const scope = owner!
	const { store, idPrefix, onError, capabilities } = props
	const options = { ...scope._options }
	if (store !== undefined) options.store = store
	if (idPrefix !== undefined) options.idPrefix = idPrefix
	if (onError !== undefined) options.onError = onError
	if (capabilities !== undefined) {
		options._capabilities = capabilityMap(capabilities)
		const root = scope._root
		const active = (root._boundaryCapabilities ??= new Map())
		for (const capability of options._capabilities.values()) {
			registerPresence(root, capability)
			active.set(capability, (active.get(capability) ?? 0) + 1)
			scope._cleanups.add(() => {
				const remaining = active.get(capability)! - 1
				if (remaining) active.set(capability, remaining)
				else active.delete(capability)
			})
			root._prepareCapability?.(capability)
		}
	}
	scope._options = options
	return () => props.children
}

export function createRoot(options: RootOptions = {}, server = false): Root {
	const capabilities = capabilityMap(options.capabilities)
	const root = {
		_capabilities: capabilities,
		_store: options.store ?? IMPLICIT.STORE,
		_prefix: options.idPrefix ?? `w${serial++}`,
		_id: 0,
		...createScope(),
		_queue: new Set(),
		_mounts: server ? undefined : [],
	} as unknown as Root
	root._root = root
	root.error =
		options.onError ??
		((error) => {
			throw error
		})
	for (const capability of capabilities.values())
		registerPresence(root, capability)
	const hasWrites = () => root._queue.size || root._mounts!.length
	const hasWork = () => hasWrites() || root._commits?.size
	let flushPendingWrites: Cleanup | undefined
	const flush = (recoveryScope?: Scope) => {
		const nested = root._flushing
		if (!(nested ? hasWrites() : hasWork()) && !root._forms?.size) return
		root._flushing ??= new Set()
		try {
			if (nested) {
				// The outer flush owns commit dispatch. Mount callbacks can drain writes.
				flushPendingWrites?.()
				return
			}
			root._failure = undefined
			let passes = 0
			let lastCommit: CommitJob | undefined
			const checkLoop = () => {
				if (import.meta.env.DEV && ++passes > 100)
					throw lastCommit?.loopError ?? new Error(`spa: update loop`)
			}
			const runWriteBatch = () => {
				const commits = new Map<Capability, Cleanup | undefined>()
				const prepare = (capability: Capability) => {
					if (!commits.has(capability))
						commits.set(capability, capability.beforeUpdate?.(root))
				}
				const previous = root._prepareCapability
				root._prepareCapability = prepare
				let formsReady = true
				try {
					for (const capability of capabilities.values()) prepare(capability)
					for (const capability of root._boundaryCapabilities?.keys() ?? [])
						prepare(capability)
					while (hasWrites()) {
						checkLoop()
						for (const run of [...root._queue])
							if (root._queue.delete(run)) run()
						for (const run of root._mounts!.splice(0)) run()
					}
					for (const restore of root._forms ?? [])
						if (!untrack(restore)) formsReady = false
				} finally {
					root._prepareCapability = previous
					for (const commit of commits.values()) commit?.()
				}
				return formsReady
			}
			do {
				flushPendingWrites = runWriteBatch
				const formsReady = runWriteBatch()
				flushPendingWrites = undefined
				if (!hasWrites()) {
					// Form event completion schedules a flush to restore the controls.
					if (!formsReady || !root._commits?.size) break
					checkLoop()
					lastCommit = runCommits(root, root._commits) ?? lastCommit
				}
			} while (hasWork())
			root._failure = undefined
		} catch (error) {
			flushPendingWrites = undefined
			fail(import.meta.env.DEV && recoveryScope ? recoveryScope : root, error)
		} finally {
			if (!nested) root._flushing = undefined
		}
	}
	root.flush = import.meta.env.DEV
		? () => {
				flush()
			}
		: flush
	if (import.meta.env.DEV) root._flushScene = flush
	return root
}
/** Return the atom.io store selected by the current owner. */
export function useStore(): RootStore {
	return owner!._options?.store ?? owner!._root._store
}
/** Return atom.io disposal bound to the current root's store. */
export function useDisposal(): typeof disposeState {
	return disposeFromStore.bind(null, useStore()) as typeof disposeState
}
export function onCleanup(cleanup: Cleanup): void {
	owner!._cleanups.add(cleanup)
}
export function onMount(run: Cleanup): void {
	const scope = owner!
	scope._root._mounts?.push(() => {
		if (!scope._dead)
			within(scope, () => {
				untrack(run)
			})
	})
}
/** Observe state during setup and apply changes after the root's writes. */
export function onCommit<T>(
	read: Accessor<T>,
	apply: (value: T, previous: T | undefined) => void | Cleanup,
): void {
	const scope = owner!
	const root = scope._root
	if (!root._mounts) return
	const pending = (root._commits ??= new Set())
	let ran = false
	let next: T
	let previous: T | undefined
	let cleanup: Cleanup | void
	const clear = () => {
		const release = cleanup
		cleanup = undefined
		if (release) untrack(release)
	}
	const job: CommitJob = {
		scope,
		order: setupOrder++,
		// The registration stack identifies the component in a feedback loop.
		loopError: import.meta.env.DEV
			? new Error(`spa: onCommit update loop`)
			: undefined,
		run() {
			within(scope, () => {
				untrack(() => {
					clear()
					if (!isPresent(scope)) return
					const old = previous
					previous = next
					ran = true
					cleanup = apply(next, old)
					if (scope._dead) clear()
				})
			})
		},
	}
	scope._cleanups.add(() => {
		pending.delete(job)
		clear()
	})
	observe(scope, read, (value) => {
		next = value
		if (!ran || !Object.is(value, previous)) pending.add(job)
		else pending.delete(job)
	})
}
export function useId(): string {
	const root = owner!._root
	return `${owner!._options?.idPrefix ?? root._prefix}-${root._id++}`
}

/** Expose host values as tracked bindings. Subscribe registers invalidation and returns its cleanup. */
export function externalAccessor<T>(
	read: Accessor<T>,
	subscribe: Subscribe,
): Accessor<T> {
	return () => {
		tracking?.(subscribe)
		return read()
	}
}

export function observe<T>(
	scope: Scope,
	read: Accessor<T>,
	apply: (value: T) => void,
): void {
	const subscriptions = new Map<Subscribe, Cleanup>()
	const run = () => {
		if (!isPresent(scope)) return
		const used = new Set<Subscribe>()
		const previous = tracking
		tracking = (subscribe) => {
			used.add(subscribe)
			if (!subscriptions.has(subscribe))
				subscriptions.set(
					subscribe,
					subscribe(() => {
						enqueue(scope, run)
					}),
				)
		}
		let value: T
		try {
			value = within(scope, read)
		} finally {
			tracking = previous
			for (const [subscribe, unsubscribe] of subscriptions)
				if (!used.has(subscribe)) {
					unsubscribe()
					subscriptions.delete(subscribe)
				}
		}
		within(scope, () => {
			untrack(() => {
				apply(value)
			})
		})
	}
	scope._updates.push(run)
	scope._cleanups.add(() => {
		scope._root._queue.delete(run)
		for (const unsubscribe of subscriptions.values()) unsubscribe()
	})
	run()
}

/** Resolve a fixed family key in the current owner's store. */
export function resolveStateToken(token: any, key?: Canonical): any {
	const store = useStore()
	return token.type.endsWith(`_family`) ? findInStore(store, token, key!) : token
}

/** Capture a token for this instance. Change the component key to change its token. */
export function useGetter<T, E = never>(
	token: ReadableToken<T, any, E>,
): Accessor<ViewOf<T | E>>
export function useGetter<T, K extends Canonical, E = never>(
	family: ReadableFamilyToken<T, K, E>,
	key: NoInfer<K>,
): Accessor<ViewOf<T | E>>
export function useGetter(token: any, key?: Canonical): Accessor<any> {
	token = resolveStateToken(token, key)
	const root = owner!._root
	const store = useStore()
	const subscribe: Subscribe = (notify) => {
		const release = subscribeToState(store, token, `spa:${serial++}`, notify)
		// observe installs the subscription inside the reading scope, even for a passed getter.
		if (import.meta.env.DEV && owner?._inspection) {
			const forget = owner._inspection.subscribe(store, token.key)
			return () => {
				forget()
				release()
			}
		}
		return release
	}
	return () => {
		const value = getFromStore(store, token)
		root._onRead?.(value, token, store)
		tracking?.(subscribe)
		return value
	}
}
export function useSetter<T>(
	token: WritableToken<T, any, any>,
): (value: T | Setter<T>) => void
export function useSetter<T, K extends Canonical>(
	family: WritableFamilyToken<T, K, any>,
	key: NoInfer<K>,
): (value: T | Setter<T>) => void
export function useSetter(token: any, key?: Canonical): (value: any) => void {
	token = resolveStateToken(token, key)
	const store = useStore()
	return (value) => {
		setIntoStore(store, token, value)
	}
}
export function useTransaction<F extends (...args: any[]) => any>(
	token: TransactionToken<F>,
): (...args: Parameters<F>) => ReturnType<F> {
	return actUponStore(useStore(), token, `spa:${serial++}`)
}

const refs = new WeakMap<RootStore, Map<string, object>>()
export function useRef<E extends Element>(
	token: RegularAtomToken<E | null>,
): (element: E | null) => void
export function useRef<E extends Element, K extends Canonical>(
	family: RegularAtomFamilyToken<E | null, K>,
	key: NoInfer<K>,
): (element: E | null) => void
export function useRef<E extends Element>(
	token: any,
	key?: Canonical,
): (element: E | null) => void {
	token = resolveStateToken(token, key)
	const store = useStore()
	const owners = refs.get(store) ?? new Map<string, object>()
	refs.set(store, owners)
	const identity = {}
	let held: E | null = null
	return (element) => {
		if (element) {
			held = element
			owners.set(token.key, identity)
			setIntoStore(store, token, element)
		} else if (owners.get(token.key) === identity) {
			owners.delete(token.key)
			if (getFromStore(store, token) === held) setIntoStore(store, token, null)
			held = null
		}
	}
}
export interface TimelineControls {
	getCursor(): number
	getLength(): number
	undo(): void
	redo(): void
	clear(): void
	getTransaction(): { undo?: Cleanup; redo?: Cleanup }
}
export function useTimeline<M extends TimelineManageable>(
	token: TimelineToken<M>,
): TimelineControls
export function useTimeline<K extends Canonical, M extends TimelineManageable>(
	family: TimelineFamilyToken<K, M>,
	key: NoInfer<K>,
): TimelineControls
export function useTimeline(token: any, key?: Canonical): TimelineControls {
	const store = useStore()
	const selected: TimelineToken<any> =
		token.type === `timeline_family`
			? findTimelineInStore(store, token, key!)
			: token
	const subscribe: Subscribe = (notify) =>
		subscribeToTimeline(store, selected, `spa:${serial++}`, notify)
	const read = () => {
		const timeline = withdraw(store, selected)
		tracking?.(subscribe)
		return timeline
	}
	return {
		getCursor: () => read().at,
		getLength: () => read().history.length,
		undo: () => {
			timeTravel(store, `undo`, selected)
		},
		redo: () => {
			timeTravel(store, `redo`, selected)
		},
		clear: () => {
			clearTimelineInStore(store, selected)
		},
		getTransaction: () => {
			const timeline = read()
			const controls: ReturnType<TimelineControls[`getTransaction`]> = {}
			for (const direction of [`undo`, `redo`] as const) {
				const group = getTimelineTransactionAtHead(timeline, direction)
				if (group)
					controls[direction] = () => {
						timeTravelTransactionGroupInStore(store, direction, group)
					}
			}
			return controls
		},
	}
}

export function plain(value: Children): string {
	if (typeof value === `function`) return plain(value())
	if (Array.isArray(value)) return value.map(plain).join(``)
	if (value == null || typeof value === `boolean`) return ``
	if (import.meta.env.DEV && typeof value === `object`)
		throw new Error(`spa: text required`)
	// oxlint-disable-next-line typescript/no-base-to-string -- Valid text children are primitives here; development rejects malformed object children.
	return String(value)
}

export function isPresent(scope: Scope): boolean {
	for (let at: Scope | undefined = scope; at; at = at._parent)
		if (at._dead || at._exiting) return false
	return true
}
