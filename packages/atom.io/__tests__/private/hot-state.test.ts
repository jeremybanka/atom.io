import type { Effectors } from "atom.io"
import {
	atom,
	atomFamily,
	findState,
	getState,
	inspectTimeline,
	mutableAtom,
	selector,
	setState,
	subscribe,
	timeline,
	undo,
} from "atom.io"
import type { RootStore } from "atom.io/internal"
import {
	disposeFromStore,
	flushHotState,
	hotAtom,
	hotAtomFamily,
	hotReadonlySelector,
	hotReadonlySelectorFamily,
	IMPLICIT,
	Store,
} from "atom.io/internal"
import { setTestLogLevel } from "atom.io/testing"
import { UList } from "atom.io/transceivers/u-list"
import { vitest } from "vitest"

const originalStore = IMPLICIT.STORE
let store: RootStore

beforeEach(() => {
	// Hot state is keyed by store object, and clearStore keeps the same object,
	// so each test gets a brand-new implicit store.
	store = new Store({
		name: `IMPLICIT_STORE`,
		lifespan: `ephemeral`,
		isProduction: false,
	}) as RootStore
	globalThis.ATOM_IO_IMPLICIT_STORE = store
	setTestLogLevel(null)
})

afterAll(() => {
	globalThis.ATOM_IO_IMPLICIT_STORE = originalStore
})

describe(`flushHotState`, () => {
	test(`does nothing for a store without hot state`, () => {
		expect(() => {
			flushHotState()
		}).not.toThrow()
	})
	test(`does nothing when nothing was replaced`, () => {
		const countAtom = hotAtom(`a`, { key: `count`, default: 0 })
		const handler = vitest.fn()
		subscribe(countAtom, handler)
		flushHotState()
		expect(handler).not.toHaveBeenCalled()
	})
})

describe(`hotAtom`, () => {
	test(`creates the atom on first evaluation`, () => {
		const countAtom = hotAtom(`a`, { key: `count`, default: 1 })
		expect(countAtom).toEqual({ type: `atom`, key: `count` })
		expect(getState(countAtom)).toBe(1)
	})
	test(`the same signature is a no-op that keeps state and atom identity`, () => {
		const countAtom = hotAtom(`a`, { key: `count`, default: 1 })
		setState(countAtom, 5)
		const before = store.atoms.get(`count`)
		const again = hotAtom(`a`, { key: `count`, default: 100 })
		expect(again).toEqual(countAtom)
		expect(store.atoms.get(`count`)).toBe(before)
		expect(getState(again)).toBe(5)
	})
	test(`a changed signature replaces the default and invalidates readers, notifying only on flush`, () => {
		const countAtom = hotAtom(`a`, { key: `count`, default: 1 })
		const doubledSelector = selector<number>({
			key: `doubled`,
			get: ({ get }) => get(countAtom) * 2,
		})
		expect(getState(doubledSelector)).toBe(2)
		setState(countAtom, 5)
		expect(getState(doubledSelector)).toBe(10)
		const subject = store.atoms.get(`count`)!.subject
		const atomHandler = vitest.fn()
		const selectorHandler = vitest.fn()
		subscribe(countAtom, atomHandler)
		subscribe(doubledSelector, selectorHandler)

		const next = hotAtom(`b`, { key: `count`, default: 7 })
		expect(next).toEqual(countAtom)
		expect(store.atoms.get(`count`)!.subject).toBe(subject)
		expect(atomHandler).not.toHaveBeenCalled()

		flushHotState()
		expect(atomHandler).toHaveBeenCalledTimes(1)
		expect(atomHandler).toHaveBeenCalledWith(
			expect.objectContaining({ newValue: 7 }),
		)
		expect(selectorHandler).toHaveBeenCalledWith(
			expect.objectContaining({ newValue: 14 }),
		)
		expect(getState(countAtom)).toBe(7)
		expect(getState(doubledSelector)).toBe(14)

		flushHotState()
		expect(atomHandler).toHaveBeenCalledTimes(1)
	})
	test(`a replaced atom without subscribers is not published`, () => {
		const countAtom = hotAtom(`a`, { key: `count`, default: 1 })
		hotAtom(`b`, { key: `count`, default: 2 })
		flushHotState()
		expect(getState(countAtom)).toBe(2)
	})
	test(`a replaced atom that was disposed before flush is skipped`, () => {
		const countAtom = hotAtom(`a`, { key: `count`, default: 1 })
		hotAtom(`b`, { key: `count`, default: 2 })
		disposeFromStore(store, countAtom)
		expect(() => {
			flushHotState()
		}).not.toThrow()
	})
	test(`cleans up effects and restarts them quietly`, () => {
		const log: string[] = []
		const effect =
			(name: string) =>
			({ setSelf }: { setSelf: (next: number) => void }) => {
				log.push(`start ${name}`)
				setSelf(name.length)
				return () => log.push(`stop ${name}`)
			}
		const countAtom = hotAtom<number>(`a`, {
			key: `count`,
			default: 0,
			effects: [effect(`one`)],
		})
		const handler = vitest.fn()
		subscribe(countAtom, handler)
		expect(getState(countAtom)).toBe(3)
		expect(log).toEqual([`start one`])

		hotAtom<number>(`b`, {
			key: `count`,
			default: 0,
			effects: [effect(`three`)],
		})
		expect(log).toEqual([`start one`, `stop one`, `start three`])
		expect(handler).not.toHaveBeenCalled()
		flushHotState()
		expect(handler).toHaveBeenCalledWith(
			expect.objectContaining({ newValue: 5 }),
		)
	})
	test(`takes over an atom first created without hot state`, () => {
		const countAtom = atom<number>({ key: `count`, default: 1 })
		const hot = hotAtom(`a`, { key: `count`, default: 2 })
		expect(hot).toEqual(countAtom)
		expect(getState(hot)).toBe(2)
	})
	test(`does not treat a mutable atom with the same key as a previous definition`, () => {
		mutableAtom<UList<string>>({ key: `count`, class: UList })
		hotAtom(`a`, { key: `count`, default: 3 })
		expect(store.atoms.get(`count`)?.type).toBe(`atom`)
	})
	test(`clears the atom's timeline and mutes it while publishing`, () => {
		const countAtom = hotAtom(`a`, { key: `count`, default: 0 })
		const historyTimeline = timeline({ key: `history`, scope: [countAtom] })
		setState(countAtom, 1)
		setState(countAtom, 2)
		expect(inspectTimeline(historyTimeline).length).toBe(2)
		subscribe(countAtom, () => {})

		hotAtom(`b`, { key: `count`, default: 10 })
		expect(inspectTimeline(historyTimeline)).toEqual({ at: 0, length: 0 })
		flushHotState()
		expect(inspectTimeline(historyTimeline)).toEqual({ at: 0, length: 0 })
		expect(store.timelines.get(`history`)?.timeTraveling).toBeNull()

		setState(countAtom, 11)
		expect(inspectTimeline(historyTimeline).length).toBe(1)
	})
	test(`leaves a timeline alone while it is already time traveling`, () => {
		const countAtom = hotAtom(`a`, { key: `count`, default: 0 })
		timeline({ key: `history`, scope: [countAtom] })
		hotAtom(`b`, { key: `count`, default: 10 })
		const historyTimeline = store.timelines.get(`history`)!
		historyTimeline.timeTraveling = `into_past`
		flushHotState()
		expect(historyTimeline.timeTraveling).toBe(`into_past`)
	})
	test(`tolerates a hot timeline disposed before flush`, () => {
		const countAtom = hotAtom(`a`, { key: `count`, default: 0 })
		timeline({ key: `history`, scope: [countAtom] })
		hotAtom(`b`, { key: `count`, default: 10 })
		store.timelines.delete(`history`)
		expect(() => {
			flushHotState()
		}).not.toThrow()
	})
	test(`undo still works on the cleared timeline after replacement`, () => {
		const countAtom = hotAtom(`a`, { key: `count`, default: 0 })
		const historyTimeline = timeline({ key: `history`, scope: [countAtom] })
		hotAtom(`b`, { key: `count`, default: 10 })
		flushHotState()
		setState(countAtom, 11)
		undo(historyTimeline)
		expect(getState(countAtom)).toBe(10)
	})
})

describe(`hotAtomFamily`, () => {
	test(`creates the family on first evaluation`, () => {
		const countAtoms = hotAtomFamily<number, string>(`a`, {
			key: `counts`,
			default: (key) => key.length,
		})
		expect(countAtoms).toEqual({ type: `atom_family`, key: `counts` })
		expect(getState(countAtoms, `abc`)).toBe(3)
	})
	test(`the same signature is a no-op`, () => {
		const countAtoms = hotAtomFamily<number, string>(`a`, {
			key: `counts`,
			default: 0,
		})
		setState(countAtoms, `x`, 4)
		const member = store.atoms.get(`counts("x")`)
		hotAtomFamily<number, string>(`a`, { key: `counts`, default: 9 })
		expect(store.atoms.get(`counts("x")`)).toBe(member)
		expect(getState(countAtoms, `x`)).toBe(4)
	})
	test(`a changed signature replaces members and the family default`, () => {
		const log: string[] = []
		const countAtoms = hotAtomFamily<number, string>(`a`, {
			key: `counts`,
			default: 0,
			effects: (key) => [
				() => {
					log.push(`start a ${key}`)
					return () => log.push(`stop a ${key}`)
				},
			],
		})
		const otherAtom = atom<number>({ key: `other`, default: 0 })
		mutableAtom<UList<string>>({ key: `list`, class: UList })
		const totalSelector = selector<number>({
			key: `total`,
			get: ({ get }) => get(countAtoms, `x`) + get(countAtoms, `y`),
		})
		setState(countAtoms, `x`, 4)
		expect(getState(totalSelector)).toBe(4)
		const memberX = findState(countAtoms, `x`)
		const handler = vitest.fn()
		const totalHandler = vitest.fn()
		subscribe(memberX, handler)
		subscribe(totalSelector, totalHandler)
		const subject = store.atoms.get(memberX.key)!.subject
		log.length = 0

		hotAtomFamily<number, string>(`b`, {
			key: `counts`,
			default: (key) => key.charCodeAt(0),
			effects: (key) => [
				() => {
					log.push(`start b ${key}`)
				},
			],
		})
		expect(log).toEqual([`stop a x`, `stop a y`, `start b x`, `start b y`])
		expect(store.atoms.get(memberX.key)!.subject).toBe(subject)
		expect(store.atoms.get(memberX.key)!.family).toEqual({
			key: `counts`,
			subKey: `"x"`,
		})
		expect(handler).not.toHaveBeenCalled()
		flushHotState()
		expect(handler).toHaveBeenCalledWith(
			expect.objectContaining({ newValue: 120 }),
		)
		expect(totalHandler).toHaveBeenCalledWith(
			expect.objectContaining({ newValue: 120 + 121 }),
		)
		expect(getState(countAtoms, `z`)).toBe(122)
		expect(getState(otherAtom)).toBe(0)

		// Members without effects have no cleanup to run on the next swap.
		hotAtomFamily<number, string>(`c`, { key: `counts`, default: 1 })
		hotAtomFamily<number, string>(`d`, { key: `counts`, default: 2 })
		expect(getState(countAtoms, `x`)).toBe(2)
	})
	test(`clears the family's timeline`, () => {
		const countAtoms = hotAtomFamily<number, string>(`a`, {
			key: `counts`,
			default: 0,
		})
		const historyTimeline = timeline({ key: `history`, scope: [countAtoms] })
		setState(countAtoms, `x`, 1)
		setState(countAtoms, `y`, 1)
		expect(inspectTimeline(historyTimeline).length).toBe(2)
		subscribe(findState(countAtoms, `x`), () => {})
		hotAtomFamily<number, string>(`b`, { key: `counts`, default: 5 })
		expect(inspectTimeline(historyTimeline).length).toBe(0)
		flushHotState()
		expect(inspectTimeline(historyTimeline).length).toBe(0)
		expect(getState(countAtoms, `x`)).toBe(5)
	})
	test(`takes over a family first created without hot state`, () => {
		const countsAtoms = atomFamily<number, string>({ key: `counts`, default: 1 })
		const hot = hotAtomFamily<number, string>(`a`, {
			key: `counts`,
			default: 2,
		})
		expect(hot).toEqual(countsAtoms)
		expect(getState(hot, `x`)).toBe(2)
	})
})

describe(`hotReadonlySelector`, () => {
	test(`creates the selector on first evaluation and is a no-op for the same signature`, () => {
		const countAtom = atom<number>({ key: `count`, default: 2 })
		const get = vitest.fn(({ get: read }) => read(countAtom) * 2)
		const doubledSelector = hotReadonlySelector<number>(`a`, {
			key: `doubled`,
			get,
		})
		expect(doubledSelector).toEqual({
			type: `readonly_pure_selector`,
			key: `doubled`,
		})
		expect(getState(doubledSelector)).toBe(4)
		const before = store.readonlySelectors.get(`doubled`)
		const again = hotReadonlySelector<number>(`a`, {
			key: `doubled`,
			get: () => 0,
		})
		expect(again).toEqual(doubledSelector)
		expect(store.readonlySelectors.get(`doubled`)).toBe(before)
		expect(getState(doubledSelector)).toBe(4)
	})
	test(`a changed signature swaps get in place and invalidates downstream selectors`, () => {
		const countAtom = atom<number>({ key: `count`, default: 2 })
		const labelAtom = atom<string>({ key: `label`, default: `n` })
		const doubledSelector = hotReadonlySelector<number>(`a`, {
			key: `doubled`,
			get: ({ get }) => get(countAtom) * 2,
		})
		const describedSelector = selector<string>({
			key: `described`,
			get: ({ get }) => `${get(labelAtom)}=${get(doubledSelector)}`,
		})
		const unrelatedSelector = selector<string>({
			key: `unrelated`,
			get: ({ get }) => get(labelAtom),
		})
		const handler = vitest.fn()
		const downstreamHandler = vitest.fn()
		subscribe(doubledSelector, handler)
		subscribe(describedSelector, downstreamHandler)
		expect(getState(describedSelector)).toBe(`n=4`)
		expect(getState(unrelatedSelector)).toBe(`n`)
		const before = store.readonlySelectors.get(`doubled`)!
		const subject = before.subject

		hotReadonlySelector<number>(`b`, {
			key: `doubled`,
			get: ({ get }) => get(countAtom) * 3,
		})
		expect(store.readonlySelectors.get(`doubled`)).toBe(before)
		expect(before.subject).toBe(subject)
		expect(store.valueMap.has(`doubled`)).toBe(false)
		expect(store.valueMap.has(`described`)).toBe(false)
		expect(store.valueMap.has(`unrelated`)).toBe(true)
		expect(handler).not.toHaveBeenCalled()

		flushHotState()
		expect(handler).toHaveBeenCalledWith(
			expect.objectContaining({ newValue: 6 }),
		)
		expect(downstreamHandler).toHaveBeenCalledWith(
			expect.objectContaining({ newValue: `n=6` }),
		)
		expect(getState(describedSelector)).toBe(`n=6`)

		// The replaced selector stays live to its upstream atoms.
		setState(countAtom, 3)
		expect(handler).toHaveBeenLastCalledWith(
			expect.objectContaining({ newValue: 9 }),
		)
	})
	test(`can be replaced before it has ever been read`, () => {
		const doubledSelector = hotReadonlySelector<number>(`a`, {
			key: `doubled`,
			get: () => 1,
		})
		hotReadonlySelector<number>(`b`, { key: `doubled`, get: () => 2 })
		flushHotState()
		expect(getState(doubledSelector)).toBe(2)
	})
	test(`drops a previous catch that the new definition removes`, () => {
		class Oops extends Error {}
		hotReadonlySelector<number, Oops>(`a`, {
			key: `risky`,
			get: () => 1,
			catch: [Oops],
		})
		hotReadonlySelector<number>(`b`, { key: `risky`, get: () => 2 })
		expect(store.readonlySelectors.get(`risky`)).not.toHaveProperty(`catch`)
	})
	test(`skips publishing a replaced selector that was disposed before flush`, () => {
		const doubledSelector = hotReadonlySelector<number>(`a`, {
			key: `doubled`,
			get: () => 1,
		})
		hotReadonlySelector<number>(`b`, { key: `doubled`, get: () => 2 })
		disposeFromStore(store, doubledSelector)
		expect(() => {
			flushHotState()
		}).not.toThrow()
	})
	test(`publishes a writable selector that took over a replaced key before flush`, () => {
		const hotDoubled = hotReadonlySelector<number>(`a`, {
			key: `doubled`,
			get: () => 1,
		})
		hotReadonlySelector<number>(`b`, { key: `doubled`, get: () => 2 })
		store.readonlySelectors.delete(`doubled`)
		const doubledSelector = selector<number>({
			key: `doubled`,
			get: () => 3,
			set: () => {},
		})
		const handler = vitest.fn()
		subscribe(doubledSelector, handler)
		flushHotState()
		expect(hotDoubled.key).toBe(doubledSelector.key)
		expect(handler).toHaveBeenCalledWith(
			expect.objectContaining({ newValue: 3 }),
		)
	})
	test(`takes over a selector first created without hot state`, () => {
		const doubledSelector = selector<number>({ key: `doubled`, get: () => 1 })
		const hot = hotReadonlySelector<number>(`a`, {
			key: `doubled`,
			get: () => 2,
		})
		expect(hot).toEqual(doubledSelector)
		expect(getState(hot)).toBe(2)
	})
})

describe(`hotReadonlySelectorFamily`, () => {
	test(`creates the family on first evaluation and is a no-op for the same signature`, () => {
		const lengthsSelectors = hotReadonlySelectorFamily<number, string>(`a`, {
			key: `lengths`,
			get: (key) => () => key.length,
		})
		expect(lengthsSelectors).toEqual({
			type: `readonly_pure_selector_family`,
			key: `lengths`,
		})
		expect(getState(lengthsSelectors, `abc`)).toBe(3)
		const member = store.readonlySelectors.get(`lengths("abc")`)
		const again = hotReadonlySelectorFamily<number, string>(`a`, {
			key: `lengths`,
			get: () => () => 0,
		})
		expect(again).toEqual(lengthsSelectors)
		expect(store.readonlySelectors.get(`lengths("abc")`)).toBe(member)
		expect(getState(lengthsSelectors, `abc`)).toBe(3)
	})
	test(`a changed signature replaces existing members in place`, () => {
		const factorAtom = atom<number>({ key: `factor`, default: 1 })
		const unrelatedSelector = selector<number>({
			key: `unrelated`,
			get: ({ get }) => get(factorAtom),
		})
		const scaledSelectors = hotReadonlySelectorFamily<number, string>(`a`, {
			key: `scaled`,
			get:
				(key) =>
				({ get }) =>
					key.length * get(factorAtom),
		})
		expect(getState(unrelatedSelector)).toBe(1)
		expect(getState(scaledSelectors, `ab`)).toBe(2)
		const member = store.readonlySelectors.get(`scaled("ab")`)!
		const handler = vitest.fn()
		subscribe(findState(scaledSelectors, `ab`), handler)

		hotReadonlySelectorFamily<number, string>(`b`, {
			key: `scaled`,
			get:
				(key) =>
				({ get }) =>
					key.length * get(factorAtom) * 10,
		})
		expect(store.readonlySelectors.get(`scaled("ab")`)).toBe(member)
		expect(handler).not.toHaveBeenCalled()
		flushHotState()
		expect(handler).toHaveBeenCalledWith(
			expect.objectContaining({ newValue: 20 }),
		)
		expect(getState(scaledSelectors, `xyz`)).toBe(30)

		setState(factorAtom, 2)
		expect(handler).toHaveBeenLastCalledWith(
			expect.objectContaining({ newValue: 40 }),
		)
	})
	test(`takes over a family first created without hot state`, () => {
		const lengthsAtoms = atomFamily<number, string>({
			key: `lengths`,
			default: 0,
		})
		const hot = hotReadonlySelectorFamily<number, string>(`a`, {
			key: `lengths`,
			get: (key) => () => key.length,
		})
		expect(hot.key).toBe(lengthsAtoms.key)
		expect(getState(hot, `abcd`)).toBe(4)
	})
})

describe(`effects restarted by a hot replacement`, () => {
	test(`write quietly during setup and invalidate cached readers`, () => {
		const countAtom = hotAtom<number>(`a`, { key: `count`, default: 1 })
		const doubledSelector = selector<number>({
			key: `doubled`,
			get: ({ get }) => get(countAtom) * 2,
		})
		const handler = vitest.fn()
		subscribe(countAtom, handler)
		expect(getState(doubledSelector)).toBe(2)

		hotAtom<number>(`b`, {
			key: `count`,
			default: 1,
			effects: [
				({ setSelf }) => {
					setSelf((current) => current + 10)
				},
			],
		})
		expect(handler).not.toHaveBeenCalled()
		expect(getState(doubledSelector)).toBe(22)

		setState(countAtom, 3)
		expect(getState(doubledSelector)).toBe(6)
		handler.mockClear()
		hotAtom<number>(`c`, {
			key: `count`,
			default: 4,
			effects: [
				({ resetSelf }) => {
					resetSelf()
				},
			],
		})
		expect(handler).not.toHaveBeenCalled()
		expect(getState(doubledSelector)).toBe(8)
		flushHotState()
		expect(handler).toHaveBeenCalledWith(
			expect.objectContaining({ newValue: 4 }),
		)
	})
	test(`retired effect callbacks become inert and cleanup runs once`, () => {
		let retired: Effectors<number> | undefined
		const onSetHandler = vitest.fn()
		const cleanup = vitest.fn()
		const countAtom = hotAtom<number>(`a`, {
			key: `count`,
			default: 1,
			effects: [
				(effectors) => {
					retired = effectors
					effectors.onSet(onSetHandler)
					return cleanup
				},
			],
		})
		const previous = store.atoms.get(`count`)!
		setState(countAtom, 2)
		expect(onSetHandler).toHaveBeenCalledTimes(1)

		hotAtom<number>(`b`, { key: `count`, default: 5 })
		expect(cleanup).toHaveBeenCalledTimes(1)
		previous.cleanup?.()
		expect(cleanup).toHaveBeenCalledTimes(1)

		retired!.setSelf(99)
		retired!.resetSelf()
		retired!.onSet(onSetHandler)
		expect(getState(countAtom)).toBe(5)
		setState(countAtom, 6)
		expect(onSetHandler).toHaveBeenCalledTimes(1)
	})
})
