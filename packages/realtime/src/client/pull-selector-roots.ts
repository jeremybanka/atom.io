import type { Socket } from "@atom.io/realtime"
import { type AtomToken, NotFoundError, type SelectorToken } from "atom.io"
import { parseJson } from "atom.io/foundations/json"
import type { Selector, Store } from "atom.io/internal"
import {
	getFamilyOfToken,
	getFromStore,
	subscribeToState,
	withdraw,
} from "atom.io/internal"

import { pullAtom } from "./pull-atom.ts"
import { pullAtomFamilyMember } from "./pull-atom-family-member.ts"
import { pullMutableAtom } from "./pull-mutable-atom.ts"
import { pullMutableAtomFamilyMember } from "./pull-mutable-atom-family-member.ts"
import { retainVersionedMutable } from "./pull-versioned-mutable.ts"

type SharedSelectorWatcher = {
	consumers: number
	stop?: () => void
}

const selectorWatchers = new WeakMap<
	Store,
	WeakMap<Socket, WeakMap<Selector<any, any>[`subject`], SharedSelectorWatcher>>
>()
let nextWatcherId = 0

export function pullSelectorRoots(
	store: Store,
	socket: Socket,
	selectorToken: SelectorToken<any>,
): () => void {
	let selector: Selector<any, any>
	try {
		selector = withdraw(store, selectorToken)
	} catch (error) {
		if (!(error instanceof NotFoundError) || !selectorToken.family) throw error
		getFromStore(store, selectorToken)
		selector = withdraw(store, selectorToken)
	}
	// Recreating a family member reuses its key and creates a new subject.
	const { subject } = selector
	let bySocket = selectorWatchers.get(store)
	if (!bySocket) {
		bySocket = new WeakMap()
		selectorWatchers.set(store, bySocket)
	}
	let bySubject = bySocket.get(socket)
	if (!bySubject) {
		bySubject = new WeakMap()
		bySocket.set(socket, bySubject)
	}

	const existing = bySubject.get(subject)
	const watcher: SharedSelectorWatcher = existing ?? { consumers: 0 }
	watcher.consumers++
	if (!existing) {
		bySubject.set(subject, watcher)
		try {
			watcher.stop = watchSelectorRoots(store, socket, selectorToken)
		} catch (error) {
			bySubject.delete(subject)
			throw error
		}
	}

	let released = false
	return () => {
		if (released) return
		released = true
		if (--watcher.consumers === 0) {
			bySubject.delete(subject)
			watcher.stop?.()
		}
	}
}

function watchSelectorRoots(
	store: Store,
	socket: Socket,
	selectorToken: SelectorToken<any>,
): () => void {
	const atomSubscriptions = new Map<string, () => void>()

	const syncAtomSubscriptions = () => {
		const atomKeys = store.selectorAtoms.getRelatedKeys(selectorToken.key)
		if (atomKeys) {
			for (const [atomKey, unsub] of atomSubscriptions) {
				if (!atomKeys.has(atomKey)) {
					unsub()
					atomSubscriptions.delete(atomKey)
				}
			}

			for (const atomKey of atomKeys) {
				if (atomSubscriptions.has(atomKey)) {
					continue
				}
				const atom = store.atoms.get(atomKey) as AtomToken<any, any>
				switch (atom.type) {
					case `atom`: {
						if (atom.family) {
							const { subKey: serializedSubKey } = atom.family
							const subKey = parseJson(serializedSubKey)
							const family = getFamilyOfToken(store, atom)
							atomSubscriptions.set(
								atomKey,
								pullAtomFamilyMember(store, socket, family, subKey),
							)
						} else {
							atomSubscriptions.set(atomKey, pullAtom(store, socket, atom))
						}
						break
					}
					case `mutable_atom`: {
						const versioned = retainVersionedMutable(store, socket, atomKey)
						if (versioned) {
							atomSubscriptions.set(atomKey, versioned)
							break
						}
						if (atom.family) {
							const { subKey: serializedSubKey } = atom.family
							const subKey = parseJson(serializedSubKey)
							const family = getFamilyOfToken(store, atom)
							atomSubscriptions.set(
								atomKey,
								pullMutableAtomFamilyMember(store, socket, family, subKey),
							)
						} else {
							atomSubscriptions.set(
								atomKey,
								pullMutableAtom(store, socket, atom),
							)
						}
						break
					}
				}
			}
		}
	}

	const unsubFromSelector = subscribeToState(
		store,
		selectorToken,
		// Each socket watching this selector needs its own store subscription.
		`pull-watches-dependencies:${++nextWatcherId}`,
		syncAtomSubscriptions,
	)

	const stop = () => {
		unsubFromSelector()
		for (const [, unsub] of atomSubscriptions) unsub()
		atomSubscriptions.clear()
	}

	try {
		syncAtomSubscriptions()
	} catch (error) {
		stop()
		throw error
	}
	return stop
}
