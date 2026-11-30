import type {
	AtomToken,
	Logger,
	MoleculeCreationEvent,
	MoleculeDisposalEvent,
	SelectorToken,
	TimelineToken,
	TransactionCommitEvent,
	TransactionToken,
} from "atom.io"
import { AtomIOLogger } from "atom.io"
import type { Canonical } from "atom.io/foundations/canonical"
import type { stringified } from "atom.io/foundations/json"
import { Junction } from "atom.io/foundations/junction"
import { StatefulSubject, Subject } from "atom.io/foundations/subject"

import type { Join } from "../join/index.ts"
import type { Lineage } from "../lineage.ts"
import type { Molecule } from "../molecule.ts"
import type { Tracker, Transceiver } from "../mutable/index.ts"
import { getJsonTokenFromStore, getUpdateToken } from "../mutable/index.ts"
import type { OperationProgress } from "../operation.ts"
import { isReservedIntrospectionKey } from "../reserved-keys.ts"
import type {
	Atom,
	HeldSelectorFamily,
	MutableAtomFamily,
	PureSelectorFamily,
	ReadonlySelector,
	RegularAtomFamily,
	WritableSelector,
} from "../state-types.ts"
import type { StoreObservation } from "../store-observation.ts"
import type { Timeline, TimelineFamily } from "../timeline/index.ts"
import type {
	ChildStore,
	RootStore,
	RootTransactionMeta,
	Transaction,
	TransactionProgress,
} from "../transaction/index.ts"
import { isRootStore } from "../transaction/index.ts"
import type { Fn } from "../utility-types.ts"
import { CircularBuffer } from "./circular-buffer.ts"

export type StoreConfig = {
	name: string
	lifespan: `ephemeral` | `immortal`
	isProduction: boolean
}

export class Store implements Lineage {
	public parent: ChildStore | RootStore | null = null
	public child: ChildStore | null = null
	/** Installed only while this root store has passive observers. */
	declare public observation?: StoreObservation

	/** Run a default in its store's synchronous initialization scope.
	 * Transaction stores delegate to their parent; independent stores start unscoped.
	 * Integrations may replace this method on a root store before reading state.
	 */
	public runDefault<T>(compute: () => T): T {
		return compute()
	}

	public valueMap: Map<string, any> = new Map()
	public defaults: Map<string, any> = new Map()

	public atoms: Map<string, Atom<any, any>> = new Map()
	public writableSelectors: Map<string, WritableSelector<any, any>> = new Map()
	public readonlySelectors: Map<string, ReadonlySelector<any, any>> = new Map()

	public atomsThatAreDefault: Set<string> = new Set()
	public selectorAtoms: Junction<`selectorKey`, string, `atomKey`, string> =
		new Junction({
			between: [`selectorKey`, `atomKey`],
			cardinality: `n:n`,
		})
	public selectorGraph: Junction<
		`upstreamSelectorKey`,
		string,
		`downstreamSelectorKey`,
		string,
		{ source: string }
	> = new Junction(
		{
			between: [`upstreamSelectorKey`, `downstreamSelectorKey`],
			cardinality: `n:n`,
		},
		{
			makeContentKey: (...keys) => keys.sort().join(`:`),
		},
	)
	public trackers: Map<string, Tracker<Transceiver<any, any, any>>> = new Map()
	public families: Map<
		string,
		| HeldSelectorFamily<any, any>
		| MutableAtomFamily<any, any>
		| PureSelectorFamily<any, any, any>
		| RegularAtomFamily<any, any, any>
	> = new Map()
	public joins: Map<string, Join<any, any, any, any, any>> = new Map()

	public transactions: Map<string, Transaction<Fn>> = new Map()
	public transactionMeta: RootTransactionMeta | TransactionProgress<Fn> = {
		phase: `idle`,
	}

	public timelines: Map<string, Timeline<any>> = new Map()
	public timelineFamilies: Map<string, TimelineFamily<any, any>> = new Map()
	public timelineTopics: Junction<
		`timelineKey`,
		string,
		`topicKey`,
		string,
		{ topicType: `atom_family` | `atom` | `molecule_family` | `molecule` }
	> = new Junction({
		between: [`timelineKey`, `topicKey`],
		cardinality: `1:n`,
	})

	public disposalTraces: CircularBuffer<{ key: string; trace: string }> =
		new CircularBuffer(100)

	public molecules: Map<string, Molecule<Canonical>> = new Map()

	public moleculeGraph: Junction<
		`upstreamMoleculeKey`,
		stringified<Canonical> | `"root"`,
		`downstreamMoleculeKey`,
		stringified<Canonical>,
		{ source: stringified<Canonical> }
	> = new Junction(
		{
			between: [`upstreamMoleculeKey`, `downstreamMoleculeKey`],
			cardinality: `n:n`,
		},
		{
			makeContentKey: (...keys) => keys.sort().join(`:`),
		},
	)
	public moleculeData: Junction<
		`moleculeKey`,
		stringified<Canonical>,
		`stateFamilyKey`,
		string
	> = new Junction(
		{
			between: [`moleculeKey`, `stateFamilyKey`],
			cardinality: `n:n`,
		},
		{
			makeContentKey: (...keys) => keys.sort().join(`:`),
		},
	)
	public keyRefsInJoins: Junction<
		`moleculeKey`,
		stringified<Canonical>,
		`joinKey`,
		string
	> = new Junction(
		{
			between: [`moleculeKey`, `joinKey`],
			cardinality: `n:n`,
		},
		{
			makeContentKey: (...keys) => keys.sort().join(`:`),
		},
	)
	public miscResources: Map<string, Disposable> = new Map()

	public on: StoreEventCarrier = {
		atomCreation: new Subject(),
		atomDisposal: new Subject(),
		selectorCreation: new Subject(),
		selectorDisposal: new Subject(),
		timelineCreation: new Subject(),
		timelineDisposal: new Subject(),
		transactionCreation: new Subject(),
		transactionCommit: new Subject(),
		transactionApplying: new StatefulSubject(null),
		operationClose: new Subject(),
		moleculeCreation: new Subject(),
		moleculeDisposal: new Subject(),
	}
	public operation: OperationProgress = { open: false }

	public config: StoreConfig = {
		name: `IMPLICIT_STORE`,
		lifespan: `ephemeral`,
		isProduction: globalThis.process?.env?.[`NODE_ENV`] === `production`,
	}

	public loggers: AtomIOLogger[] = [
		new AtomIOLogger(`warn`, (_, __, key) => !isReservedIntrospectionKey(key)),
	]
	public logger: Logger = {
		error: (...messages) => {
			for (const logger of this.loggers) logger.error(...messages)
		},
		info: (...messages) => {
			for (const logger of this.loggers) logger.info(...messages)
		},
		warn: (...messages) => {
			for (const logger of this.loggers) logger.warn(...messages)
		},
	}

	public constructor(config: Store[`config`], store: Store | null = null) {
		this.config = {
			...store?.config,
			...config,
		}
		if (store !== null) installStoreDefinitions(this as RootStore, store)
	}
}

/** Install independent definitions and bind their effects and subjects to the destination. */
export function installStoreDefinitions(target: RootStore, store: Store): void {
	target.operation = { ...store.operation }
	if (isRootStore(store)) target.transactionMeta = { phase: `idle` }
	for (const [, family] of store.families) {
		if (
			family.internalRoles?.includes(`mutable`) ||
			family.internalRoles?.includes(`join`)
		) {
			continue
		}
		family.install(target)
	}
	const mutableHelpers = new Set<string>()
	for (const [, atom] of store.atoms) {
		if (mutableHelpers.has(atom.key)) {
			continue
		}
		atom.install(target)
		if (atom.type === `mutable_atom`) {
			const originalJsonToken = getJsonTokenFromStore(store, atom)
			const originalUpdateToken = getUpdateToken(atom)
			mutableHelpers.add(originalJsonToken.key)
			mutableHelpers.add(originalUpdateToken.key)
		}
	}
	for (const [, selector] of store.readonlySelectors) {
		selector.install(target)
	}
	for (const [, selector] of store.writableSelectors) {
		if (mutableHelpers.has(selector.key)) {
			continue
		}
		selector.install(target)
	}
	for (const [, tx] of store.transactions) {
		tx.install(target)
	}
	for (const [, timelineFamily] of store.timelineFamilies) {
		timelineFamily.install(target)
	}
	for (const [, timeline] of store.timelines) {
		timeline.install(target)
	}
}

export type StoreEventCarrier = {
	atomCreation: Subject<AtomToken<unknown, any, any>>
	atomDisposal: Subject<AtomToken<unknown, any, any>>
	selectorCreation: Subject<SelectorToken<unknown, any, any>>
	selectorDisposal: Subject<SelectorToken<unknown, any, any>>
	timelineCreation: Subject<TimelineToken<unknown>>
	timelineDisposal: Subject<TimelineToken<unknown>>
	transactionCreation: Subject<TransactionToken<Fn>>
	transactionCommit: Subject<TransactionCommitEvent>
	transactionApplying: StatefulSubject<TransactionProgress<Fn> | null>
	operationClose: Subject<OperationProgress>
	moleculeCreation: Subject<MoleculeCreationEvent>
	moleculeDisposal: Subject<MoleculeDisposalEvent>
}

declare global {
	var ATOM_IO_IMPLICIT_STORE: RootStore | undefined
}

export const IMPLICIT: { readonly STORE: RootStore } = {
	get STORE(): RootStore {
		globalThis.ATOM_IO_IMPLICIT_STORE ??= new Store({
			name: `IMPLICIT_STORE`,
			lifespan: `ephemeral`,
			isProduction: globalThis.process?.env?.[`NODE_ENV`] === `production`,
		}) as RootStore
		return globalThis.ATOM_IO_IMPLICIT_STORE
	},
}

export function clearStore(store: Store): void {
	const { config } = store
	for (const disposable of store.miscResources.values()) {
		disposable[Symbol.dispose]()
	}
	Object.assign(store, new Store(config))
	store.config = config
}
