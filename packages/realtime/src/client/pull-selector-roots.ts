import type { Socket } from "@atom.io/realtime"
import type { AtomToken, SelectorToken } from "atom.io"
import { parseJson } from "atom.io/foundations/json"
import type { Store } from "atom.io/internal"
import { getFamilyOfToken, subscribeToState } from "atom.io/internal"

import { pullAtom } from "./pull-atom.ts"
import { pullAtomFamilyMember } from "./pull-atom-family-member.ts"
import { pullMutableAtom } from "./pull-mutable-atom.ts"
import { pullMutableAtomFamilyMember } from "./pull-mutable-atom-family-member.ts"

type SharedSelectorWatcher = {
	consumers: number
	stop: () => void
}

const selectorWatchers = new WeakMap<
	Store,
	WeakMap<Socket, Map<string, SharedSelectorWatcher>>
>()
let nextWatcherId = 0

export function pullSelectorRoots(
	store: Store,
	socket: Socket,
	selectorToken: SelectorToken<any>,
): () => void {
	let bySocket = selectorWatchers.get(store)
	if (!bySocket) {
		bySocket = new WeakMap()
		selectorWatchers.set(store, bySocket)
	}
	let bySelector = bySocket.get(socket)
	if (!bySelector) {
		bySelector = new Map()
		bySocket.set(socket, bySelector)
	}

	const key = selectorToken.key
	const existing = bySelector.get(key)
	const watcher = existing ?? { consumers: 0, stop: () => {} }
	watcher.consumers++
	if (!existing) {
		bySelector.set(key, watcher)
		try {
			watcher.stop = watchSelectorRoots(store, socket, selectorToken)
		} catch (error) {
			bySelector.delete(key)
			throw error
		}
	}

	let released = false
	return () => {
		if (released) return
		released = true
		if (--watcher.consumers === 0) {
			bySelector.delete(key)
			watcher.stop()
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
