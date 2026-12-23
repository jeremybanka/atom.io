import { EventEmitter } from "node:events"

import type { Socket } from "@atom.io/realtime"
import {
	pullAtom,
	pullSelector,
	pullSelectorFamilyMember,
} from "@atom.io/realtime/client"
import { type ReadonlyPureSelectorOptions, Silo } from "atom.io"
import { vi } from "vitest"

function testSocket() {
	const events = new EventEmitter()
	const emit = vi.fn(events.emit.bind(events))
	const socket: Socket = {
		id: `client`,
		emit,
		on: events.on.bind(events),
		off: events.off.bind(events),
		onAny: vi.fn(),
		onAnyOutgoing: vi.fn(),
		offAny: vi.fn(),
	}
	return { socket, events, emit }
}

test(`switches equal-valued roots when an earlier listener subscribes during the update`, () => {
	vi.useFakeTimers()
	const silo = new Silo({
		name: `selector-pulls`,
		lifespan: `ephemeral`,
		isProduction: false,
	})
	const { socket, events, emit } = testSocket()
	const pickSecondAtom = silo.atom<boolean>({
		key: `pickSecond`,
		default: false,
	})
	const firstAtom = silo.atom<number>({ key: `first`, default: 0 })
	const secondAtom = silo.atom<number>({ key: `second`, default: 0 })
	const selectedSelector = silo.selector<number>({
		key: `selected`,
		get: ({ get }) => get(get(pickSecondAtom) ? secondAtom : firstAtom),
	})
	const consume = vi.fn()
	silo.subscribe(pickSecondAtom, () => {
		silo.subscribe(selectedSelector, consume)
	})
	const release = pullSelector(silo.store, socket, selectedSelector)
	try {
		expect(emit).toHaveBeenCalledWith(`sub:first`)
		silo.setState(pickSecondAtom, true)
		expect(emit).toHaveBeenCalledWith(`sub:second`)
		expect(consume).not.toHaveBeenCalled()
		vi.runAllTimers()
		expect(emit).toHaveBeenCalledWith(`unsub:first`)
		expect(events.listenerCount(`serve:first`)).toBe(0)

		events.emit(`serve:second`, 42)
		expect(silo.getState(selectedSelector)).toBe(42)
		expect(consume).toHaveBeenLastCalledWith({ oldValue: 0, newValue: 42 })
	} finally {
		release()
		vi.runAllTimers()
		vi.useRealTimers()
	}
})

describe.each([`selector`, `selector-family member`] as const)(
	`overlapping pulls of a %s`,
	(kind) => {
		test.each([0, 1] as const)(
			`keeps tracking dependencies after releasing consumer %i`,
			(releasedIndex) => {
				vi.useFakeTimers()
				const silo = new Silo({
					name: `selector-pulls`,
					lifespan: `ephemeral`,
					isProduction: false,
				})
				const { socket, events, emit } = testSocket()
				const pickSecondAtom = silo.atom<boolean>({
					key: `pickSecond`,
					default: false,
				})
				const firstAtom = silo.atom<number>({ key: `first`, default: 1 })
				const secondAtom = silo.atom<number>({ key: `second`, default: 2 })
				const readSelection: ReadonlyPureSelectorOptions<number>[`get`] = ({
					get,
				}) => get(get(pickSecondAtom) ? secondAtom : firstAtom)
				const selectionSelectors = silo.selectorFamily<number, string>({
					key: `selection`,
					get: () => readSelection,
				})
				const selectedSelector =
					kind === `selector`
						? silo.selector<number>({ key: `selector`, get: readSelection })
						: silo.findState(selectionSelectors, `member`)
				const pull = () =>
					kind === `selector`
						? pullSelector(silo.store, socket, selectedSelector)
						: pullSelectorFamilyMember(
								silo.store,
								socket,
								selectionSelectors,
								`member`,
							)
				const releases = [pull(), pull()] as const
				const [release, releaseRemaining] =
					releasedIndex === 0 ? releases : [releases[1], releases[0]]
				try {
					expect(emit.mock.calls).toEqual([[`sub:pickSecond`], [`sub:first`]])
					release()
					release()
					vi.runAllTimers()
					expect(emit.mock.calls).toEqual([[`sub:pickSecond`], [`sub:first`]])

					silo.setState(pickSecondAtom, true)
					expect(emit).toHaveBeenCalledWith(`sub:second`)
					events.emit(`serve:second`, 42)
					expect(silo.getState(selectedSelector)).toBe(42)
					vi.runAllTimers()
					expect(emit).toHaveBeenCalledWith(`unsub:first`)
					expect(events.listenerCount(`serve:first`)).toBe(0)

					emit.mockClear()
					releaseRemaining()
					silo.setState(pickSecondAtom, false)
					vi.runAllTimers()
					expect(emit.mock.calls).toEqual([
						[`unsub:pickSecond`],
						[`unsub:second`],
					])
					expect(events.listenerCount(`serve:pickSecond`)).toBe(0)
					expect(events.listenerCount(`serve:second`)).toBe(0)
				} finally {
					release()
					releaseRemaining()
					vi.runAllTimers()
					vi.useRealTimers()
				}
			},
		)
	},
)

test.each([
	{ name: `the same initial atom`, replaceRoot: false },
	{ name: `a different initial atom`, replaceRoot: true },
])(`tracks a recreated selector-family member with $name`, ({ replaceRoot }) => {
	vi.useFakeTimers()
	const silo = new Silo({
		name: `recreated-selector-pull`,
		lifespan: `ephemeral`,
		isProduction: false,
	})
	const { socket, events, emit } = testSocket()
	const pickSecondAtoms = silo.atomFamily<boolean, string>({
		key: `pickSecond`,
		default: false,
	})
	const firstAtom = silo.atom<number>({ key: `first`, default: 1 })
	const alternateAtom = silo.atom<number>({ key: `alternate`, default: 2 })
	const secondAtom = silo.atom<number>({ key: `second`, default: 3 })
	let initialAtom = firstAtom
	const selectionSelectors = silo.selectorFamily<number, string>({
		key: `selection`,
		get: (key) => {
			const root = initialAtom
			return ({ get }) => get(get(pickSecondAtoms, key) ? secondAtom : root)
		},
	})
	const releaseOriginal = pullSelectorFamilyMember(
		silo.store,
		socket,
		selectionSelectors,
		`member`,
	)
	silo.disposeState(selectionSelectors, `member`)
	silo.disposeState(pickSecondAtoms, `member`)
	if (replaceRoot) initialAtom = alternateAtom
	const releaseReplacement = pullSelectorFamilyMember(
		silo.store,
		socket,
		selectionSelectors,
		`member`,
	)
	const branchAtom = silo.findState(pickSecondAtoms, `member`)
	try {
		releaseOriginal()
		vi.runAllTimers()
		expect(events.listenerCount(`serve:${branchAtom.key}`)).toBe(1)
		expect(events.listenerCount(`serve:${initialAtom.key}`)).toBe(1)
		events.emit(`serve:${initialAtom.key}`, 10)
		expect(silo.getState(selectionSelectors, `member`)).toBe(10)

		silo.setState(branchAtom, true)
		expect(emit).toHaveBeenCalledWith(`sub:second`)
		events.emit(`serve:second`, 42)
		expect(silo.getState(selectionSelectors, `member`)).toBe(42)
		vi.runAllTimers()
		expect(events.listenerCount(`serve:${initialAtom.key}`)).toBe(0)

		releaseReplacement()
		vi.runAllTimers()
		expect(events.listenerCount(`serve:${branchAtom.key}`)).toBe(0)
		expect(events.listenerCount(`serve:second`)).toBe(0)
	} finally {
		releaseOriginal()
		releaseReplacement()
		vi.runAllTimers()
		vi.useRealTimers()
	}
})

test(`rolls back an incomplete selector pull and can retry`, () => {
	vi.useFakeTimers()
	const silo = new Silo({
		name: `selector-pulls`,
		lifespan: `ephemeral`,
		isProduction: false,
	})
	const otherSilo = new Silo({
		name: `other-pulls`,
		lifespan: `ephemeral`,
		isProduction: false,
	})
	const { socket, events, emit } = testSocket()
	const firstAtom = silo.atom<number>({ key: `first`, default: 1 })
	const secondAtom = silo.atom<number>({ key: `second`, default: 2 })
	otherSilo.install([secondAtom], silo.store)
	const sumSelector = silo.selector<number>({
		key: `sum`,
		get: ({ get }) => get(firstAtom) + get(secondAtom),
	})
	const releaseConflict = pullAtom(otherSilo.store, socket, secondAtom)
	try {
		expect(() => pullSelector(silo.store, socket, sumSelector)).toThrow(
			`bound to another store`,
		)
		expect(emit).toHaveBeenCalledWith(`sub:first`)
		vi.runAllTimers()
		expect(events.listenerCount(`serve:first`)).toBe(0)
		expect(events.listenerCount(`serve:second`)).toBe(1)

		releaseConflict()
		vi.runAllTimers()
		const releaseRetry = pullSelector(silo.store, socket, sumSelector)
		try {
			events.emit(`serve:first`, 10)
			events.emit(`serve:second`, 20)
			expect(silo.getState(sumSelector)).toBe(30)
		} finally {
			releaseRetry()
		}
	} finally {
		releaseConflict()
		vi.runAllTimers()
		vi.useRealTimers()
	}
})
