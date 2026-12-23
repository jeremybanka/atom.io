import type { Loadable, TransactionOutcomeEvent } from "atom.io"
import {
	atom,
	atomFamily,
	findState,
	getState,
	mutableAtom,
	runTransaction,
	selector,
	selectorFamily,
	setState,
	Silo,
	subscribe,
	transaction,
} from "atom.io"
import { setTestLogLevel, stateExists, takeSnapshot } from "atom.io/testing"
import { UList } from "atom.io/transceivers/u-list"
import { vitest } from "vitest"

import * as Utils from "../__util__/index.ts"

const { restore } = takeSnapshot()

beforeEach(() => {
	restore()
	setTestLogLevel(null)
	vitest.spyOn(Utils, `stdout0`)
	vitest.spyOn(Utils, `stdout1`)
	vitest.spyOn(Utils, `stdout2`)
})

describe(`transaction`, () => {
	it(`sets state`, () => {
		const countAtom = atom<number>({
			key: `count`,
			default: 0,
		})
		const incrementTransaction = transaction({
			key: `increment`,
			do: ({ get, set }) => {
				const count = get(countAtom)
				set(countAtom, count + 1)
			},
		})
		expect(getState(countAtom)).toEqual(0)
		runTransaction(incrementTransaction)()
		expect(getState(countAtom)).toEqual(1)
	})
	it(`resets state`, () => {
		const countAtom = atom<number>({
			key: `count`,
			default: 0,
		})
		const resetTransaction = transaction({
			key: `reset`,
			do: ({ reset }) => {
				reset(countAtom)
			},
		})
		expect(getState(countAtom)).toEqual(0)
		setState(countAtom, 1)
		expect(getState(countAtom)).toEqual(1)
		runTransaction(resetTransaction)()
		expect(getState(countAtom)).toEqual(0)
	})
	it(`creates an atom in a transaction`, () => {
		const pointAtoms = atomFamily<{ x: number; y: number }, number>({
			key: `point`,
			default: { x: 0, y: 0 },
		})
		const add_pointTransaction = transaction<
			(key: number, x: number, y: number) => { x: number; y: number }
		>({
			key: `add_point`,
			do: ({ find, set }, pointKey: number, x: number, y: number) => {
				const point = { x, y }
				set(find(pointAtoms, pointKey), point)
				return point
			},
		})
		const point = runTransaction(add_pointTransaction)(777, 1, 2)
		expect(point).toEqual({ x: 1, y: 2 })
	})
	it(`creates a selector in a transaction`, () => {
		const countAtom = atom<number>({
			key: `count`,
			default: 0,
		})
		const countPlusSomeValueSelectors = selectorFamily<number, number>({
			key: `countPlusSomeValue`,
			get:
				(someValue) =>
				({ get }) =>
					get(countAtom) + someValue,
			set:
				(someValue) =>
				({ set }, newCount) => {
					set(countAtom, newCount - someValue)
				},
		})
		const add_count_plus_some_valueTransaction = transaction<
			(someValue: number) => void
		>({
			key: `add_count_plus_some_value`,
			do: ({ find, get, set }, someValue: number) => {
				const countPlusSomeValue = get(
					find(countPlusSomeValueSelectors, someValue),
				)
				set(find(countPlusSomeValueSelectors, someValue), countPlusSomeValue + 1)
			},
		})
		runTransaction(add_count_plus_some_valueTransaction)(777)
		expect(getState(findState(countPlusSomeValueSelectors, 777))).toEqual(778)
	})
	it.each([
		[`direct`, 10, 14],
		[`cached`, 11, 15],
		[`fresh`, 11, 15],
		[`read-only`, 3, 15],
		[`aborted`, 3, 15],
	] as const)(
		`keeps %s selector reads consistent across a transaction`,
		(scenario, oldValue, newValue) => {
			const countAtom = atom<number>({ key: `count`, default: 1 })
			const doubledSelector = selector<number>({
				key: `doubled`,
				get: ({ get }) => get(countAtom) * 2,
			})
			const labelSelector = selector<number>({
				key: `label`,
				get: ({ get }) => get(doubledSelector) + 1,
			})
			const direct = scenario === `direct`
			const subject = direct ? doubledSelector : labelSelector
			if (scenario === `cached`) expect(getState(subject)).toBe(3)

			const readTransaction = transaction<() => number>({
				key: `read`,
				do: ({ get, set }) => {
					if (scenario !== `read-only`) set(countAtom, 5)
					const value = get(subject)
					if (scenario === `aborted`) throw new Error(`abort`)
					return value
				},
			})
			const read = runTransaction(readTransaction)
			if (scenario === `aborted`) expect(read).toThrow(`abort`)
			else expect(read()).toBe(oldValue)

			expect(getState(subject)).toBe(oldValue)
			const consume = vitest.fn()
			subscribe(subject, consume)
			setState(countAtom, 7)
			expect(getState(subject)).toBe(newValue)
			expect(consume).toHaveBeenCalledExactlyOnceWith({ oldValue, newValue })
		},
	)
	it(`reads a fresh selector-family member through a selector`, () => {
		const silo = new Silo({
			name: `fresh-family-selector-transaction`,
			lifespan: `ephemeral`,
			isProduction: false,
		})
		const valuesAtoms = silo.atomFamily<number, string>({
			key: `values`,
			default: 1,
		})
		const doubledSelectors = silo.selectorFamily<number, string>({
			key: `doubled`,
			get:
				(key) =>
				({ get }) =>
					get(valuesAtoms, key) * 2,
		})
		const documentSelector = silo.selector<number>({
			key: `document`,
			get: ({ get }) => get(doubledSelectors, `fresh`),
		})
		const readDocumentTransaction = silo.transaction<() => number>({
			key: `readDocument`,
			do: ({ get }) => get(documentSelector),
		})

		expect(silo.runTransaction(readDocumentTransaction)()).toBe(2)
	})
	it(`disposes of states in a transaction`, () => {
		const countAtoms = atomFamily<number, string>({
			key: `count`,
			default: 0,
		})
		const doubleSelectors = selectorFamily<number, string>({
			key: `double`,
			get:
				(id) =>
				({ find, get }) =>
					get(find(countAtoms, id)) * 2,
		})
		const incrementTransaction = transaction({
			key: `increment`,
			do: ({ find, get, set, dispose }) => {
				const countState = find(countAtoms, `my-key`)
				const doubleState = find(doubleSelectors, `my-key`)
				const double = get(doubleState)
				set(countState, double)
				dispose(doubleState)
				dispose(countState)
			},
		})
		findState(countAtoms, `my-key`)
		findState(doubleSelectors, `my-key`)
		runTransaction(incrementTransaction)()
		expect(stateExists(countAtoms, `my-key`)).toBe(false)
		expect(stateExists(doubleSelectors, `my-key`)).toBe(false)
	})
	test(`run transaction throws if the transaction doesn't exist`, () => {
		expect(runTransaction({ key: `nonexistent`, type: `transaction` })).toThrow()
	})

	it(`can be subscribed to`, () => {
		const count1Atom = atom<number>({
			key: `count1`,
			default: 2,
		})
		const count2Atom = atom<number>({
			key: `count2`,
			default: 2,
		})
		const count1Plus2Selector = selector<number>({
			key: `count1Plus2`,
			get: ({ get }) => get(count1Atom) + get(count2Atom),
			set: ({ set }, value) => {
				set(count1Atom, 1)
				set(count2Atom, value - 1)
			},
		})
		const setAllCountsTransaction = transaction({
			key: `setAllCounts`,
			do: ({ set }, value: number) => {
				set(count1Atom, value)
				set(count2Atom, value)
			},
		})

		subscribe(setAllCountsTransaction, (data) => {
			Utils.stdout0(`Transaction update:`, data)
			for (const update of data.subEvents) {
				Utils.stdout1(`Atom update:`, update)
			}
		})
		subscribe(count1Plus2Selector, (data) => {
			Utils.stdout2(`Selector update:`, data)
		})

		runTransaction(setAllCountsTransaction)(3)

		expect(getState(count1Atom)).toEqual(3)
		expect(Utils.stdout2).toHaveBeenCalledWith(`Selector update:`, {
			oldValue: 4,
			newValue: 6,
		})
		expect(Utils.stdout2).toHaveBeenCalledOnce()
		expect(Utils.stdout0).toHaveBeenCalledWith(
			`Transaction update:`,
			expect.objectContaining({
				type: `transaction_outcome`,
				token: expect.objectContaining({
					key: `setAllCounts`,
					type: `transaction`,
				}),
				id: expect.any(String),
				timestamp: expect.any(Number),
				params: [3],
				output: undefined,
				subEvents: [
					expect.objectContaining({
						type: `atom_update`,
						token: expect.objectContaining({
							type: `atom`,
							key: `count1`,
						}),
						timestamp: expect.any(Number),
						update: {
							oldValue: 2,
							newValue: 3,
						},
					}),
					expect.objectContaining({
						type: `atom_update`,
						token: expect.objectContaining({
							type: `atom`,
							key: `count2`,
						}),
						timestamp: expect.any(Number),
						update: {
							oldValue: 2,
							newValue: 3,
						},
					}),
				],
			}),
		)
	})
})

describe(`transaction reads`, () => {
	function fixture(initialCount: number | (() => number) = 0) {
		const silo = new Silo({
			name: `transaction-reads`,
			lifespan: `ephemeral`,
			isProduction: false,
		})
		for (const logger of silo.store.loggers) logger.logLevel = null
		const countAtom = silo.atom<number>({ key: `count`, default: initialCount })
		return { silo, countAtom }
	}

	it(`uses the transaction's writes when a new root subscription caches a selector`, () => {
		const { silo, countAtom } = fixture()
		const doubledSelector = silo.selector<number>({
			key: `doubled`,
			get: ({ get }) => get(countAtom) * 2,
		})
		const copyAtom = silo.atom<number>({ key: `copy`, default: -1 })
		let stop: (() => void) | undefined
		const copyDoubledTransaction = silo.transaction<() => void>({
			key: `copyDoubled`,
			do: ({ get, set }) => {
				set(countAtom, 5)
				stop = silo.subscribe(doubledSelector, vitest.fn())
				set(copyAtom, get(doubledSelector))
			},
		})

		try {
			silo.runTransaction(copyDoubledTransaction)()
			expect(silo.getState(countAtom)).toBe(5)
			expect(silo.getState(doubledSelector)).toBe(10)
			expect(silo.getState(copyAtom)).toBe(10)
		} finally {
			stop?.()
		}
	})

	it(`checks a late root cache entry against writes in an outer transaction`, () => {
		const { silo, countAtom } = fixture()
		const doubledSelector = silo.selector<number>({
			key: `doubled`,
			get: ({ get }) => get(countAtom) * 2,
		})
		const resultSelector = silo.selector<number>({
			key: `result`,
			get: ({ get }) => get(doubledSelector) + 1,
		})
		const readTransaction = silo.transaction<() => number>({
			key: `read`,
			do: ({ get }) => get(resultSelector),
		})
		const abortTransaction = silo.transaction<() => void>({
			key: `abort`,
			do: ({ set, run }) => {
				set(countAtom, 5)
				expect(silo.getState(resultSelector)).toBe(1)
				expect(run(readTransaction)()).toBe(11)
				throw new Error(`abort`)
			},
		})

		expect(silo.runTransaction(abortTransaction)).toThrow(`abort`)
		expect(silo.getState(resultSelector)).toBe(1)
	})

	it(`preserves the held selector object and its value after abort`, () => {
		const { silo, countAtom } = fixture()
		const heldSelector = silo.selector<{ count: number }>({
			key: `held`,
			const: { count: 0 },
			get: ({ get }, self) => {
				self.count = get(countAtom)
			},
		})
		const original = silo.getState(heldSelector)
		expect(original.count).toBe(0)
		const abortTransaction = silo.transaction<() => void>({
			key: `abort`,
			do: ({ get, set }) => {
				set(countAtom, 5)
				get(heldSelector)
				throw new Error(`abort`)
			},
		})

		expect(silo.runTransaction(abortTransaction)).toThrow(`abort`)
		expect(silo.getState(countAtom)).toBe(0)
		expect(original.count).toBe(0)
		expect(silo.getState(heldSelector)).toBe(original)
	})

	it(`preserves cycles and shared entries while isolating held collections`, () => {
		const { silo, countAtom } = fixture()
		type Entry = { time: Date; links: Set<Entry> }
		const entry: Entry = { time: new Date(0), links: new Set() }
		entry.links.add(entry)
		const history = {
			entries: [entry],
			times: new Map([[entry, entry.time]]),
		}
		const historySelector = silo.selector<typeof history>({
			key: `history`,
			const: history,
			get: ({ get }, self) => {
				self.entries[0].time.setTime(get(countAtom))
			},
		})
		const original = silo.getState(historySelector)
		const abortTransaction = silo.transaction<() => void>({
			key: `abort`,
			do: ({ get, set }) => {
				set(countAtom, 5)
				const local = get(historySelector)
				const copy = local.entries[0]
				expect(copy.links.has(copy)).toBe(true)
				expect(local.times.get(copy)).toBe(copy.time)
				expect(copy.time.getTime()).toBe(5)
				expect(entry.time.getTime()).toBe(0)
				throw new Error(`abort`)
			},
		})

		expect(silo.runTransaction(abortTransaction)).toThrow(`abort`)
		expect(silo.getState(historySelector)).toBe(original)
		expect(original.entries[0]).toBe(entry)
		expect(entry.time.getTime()).toBe(0)
	})

	it(`isolates writable held objects across nested transactions and retains the root instance`, () => {
		const { silo, countAtom } = fixture()
		class Counter {
			public data = { count: 0 }
			public update(count: number): void {
				this.data.count = count
			}
		}
		const heldSelector = silo.selector<Counter>({
			key: `held`,
			const: new Counter(),
			get: ({ get }, self) => {
				self.update(get(countAtom))
			},
			set: ({ set }, self) => {
				set(countAtom, self.data.count)
			},
		})
		const original = silo.getState(heldSelector)
		const changeTransaction = silo.transaction<() => void>({
			key: `change`,
			do: ({ get, set }) => {
				const previous = get(heldSelector)
				set(heldSelector, (self) => {
					self.update(5)
					return self
				})
				expect(get(heldSelector)).toBe(previous)
				expect(get(countAtom)).toBe(5)
				expect(original.data.count).toBe(0)
			},
		})
		const abortTransaction = silo.transaction<() => void>({
			key: `abort`,
			do: ({ get, run }) => {
				run(changeTransaction)()
				expect(get(heldSelector).data.count).toBe(5)
				throw new Error(`abort`)
			},
		})

		expect(silo.runTransaction(abortTransaction)).toThrow(`abort`)
		expect(original.data.count).toBe(0)
		expect(silo.getState(countAtom)).toBe(0)
		silo.runTransaction(changeTransaction)()
		expect(silo.getState(heldSelector)).toBe(original)
		expect(original.data.count).toBe(5)
	})

	it(`keeps a nested async selector from notifying subscribers after abort`, async () => {
		const { silo, countAtom } = fixture()
		const ready = Promise.withResolvers<void>()
		const doubledSelector = silo.selector<Loadable<number>>({
			key: `doubled`,
			get: async ({ get }) => {
				const count = get(countAtom)
				if (count !== 0) await ready.promise
				return count * 2
			},
		})
		const outerSelector = silo.selector<Loadable<number>>({
			key: `outer`,
			get: ({ get }) => get(doubledSelector),
		})
		let pending: Loadable<number> | undefined
		const abortTransaction = silo.transaction<() => void>({
			key: `abort`,
			do: ({ get, set }) => {
				set(countAtom, 5)
				pending = get(outerSelector)
				throw new Error(`abort`)
			},
		})

		expect(await silo.getState(doubledSelector)).toBe(0)
		const consume = vitest.fn()
		const stop = silo.subscribe(doubledSelector, consume)
		try {
			expect(silo.runTransaction(abortTransaction)).toThrow(`abort`)
			ready.resolve()
			await pending
			expect(silo.getState(doubledSelector)).toBe(0)
			expect(consume).not.toHaveBeenCalled()
		} finally {
			stop()
		}
	})

	it(`keeps aborted writes out of the silo.getState selector cache`, () => {
		const { silo, countAtom } = fixture()
		const doubledSelector = silo.selector<number>({
			key: `doubled`,
			get: ({ get }) => get(countAtom) * 2,
		})
		const outerSelector = silo.selector<number>({
			key: `outer`,
			get: ({ get }) => get(doubledSelector) + 1,
		})
		const abortTransaction = silo.transaction<() => void>({
			key: `abort`,
			do: ({ set }) => {
				set(countAtom, 5)
				silo.getState(doubledSelector)
				silo.getState(outerSelector)
				throw new Error(`abort`)
			},
		})

		expect(silo.runTransaction(abortTransaction)).toThrow(`abort`)
		expect(silo.getState(countAtom)).toBe(0)
		expect(silo.getState(doubledSelector)).toBe(0)
		expect(silo.getState(outerSelector)).toBe(1)
		const consume = vitest.fn()
		const stop = silo.subscribe(outerSelector, consume)
		silo.setState(countAtom, 7)
		stop()
		expect(consume).toHaveBeenCalledExactlyOnceWith({
			oldValue: 1,
			newValue: 15,
		})
	})

	it(`uses the receiving silo for installed selector reads and writes`, () => {
		const { silo, countAtom } = fixture()
		const { silo: target } = fixture(10)
		const doubledSelector = silo.selector<number>({
			key: `doubled`,
			get: ({ get }) => get(countAtom) * 2,
			set: ({ set }, doubled) => {
				set(countAtom, doubled / 2)
			},
		})
		const counterSelector = silo.selector<{ count: number }>({
			key: `counter`,
			const: { count: 0 },
			get: ({ get }, self) => {
				self.count = get(countAtom)
			},
			set: ({ set }, self) => {
				set(countAtom, self.count)
			},
		})
		const resultSelector = silo.selector<{ doubled: number }>({
			key: `result`,
			const: { doubled: 0 },
			get: ({ get }, self) => {
				self.doubled = get(doubledSelector)
			},
		})
		const original = silo.getState(resultSelector)
		target.install(
			[doubledSelector, counterSelector, resultSelector],
			silo.store,
		)
		const changeTransaction = target.transaction<() => number>({
			key: `change`,
			do: ({ get, set }) => {
				set(doubledSelector, get(doubledSelector) + 2)
				expect(get(counterSelector).count).toBe(11)
				set(counterSelector, (self) => {
					self.count++
					return self
				})
				return get(resultSelector).doubled
			},
		})

		expect(target.runTransaction(changeTransaction)()).toBe(24)
		expect(target.getState(countAtom)).toBe(12)
		expect(silo.getState(countAtom)).toBe(0)
		expect(original.doubled).toBe(0)
	})

	it(`updates root selector subscribers when silo.setState runs inside a transaction`, () => {
		const { silo, countAtom } = fixture()
		const doubledSelector = silo.selector<number>({
			key: `doubled`,
			get: ({ get }) => get(countAtom) * 2,
		})
		const writeRootTransaction = silo.transaction<() => void>({
			key: `writeRoot`,
			do: () => {
				silo.setState(countAtom, 5)
			},
		})

		const consume = vitest.fn()
		const stop = silo.subscribe(doubledSelector, consume)
		silo.runTransaction(writeRootTransaction)()
		stop()
		expect(silo.getState(countAtom)).toBe(5)
		expect.soft(silo.getState(doubledSelector)).toBe(10)
		expect(consume).toHaveBeenCalledExactlyOnceWith({
			oldValue: 0,
			newValue: 10,
		})
	})

	it(`does not overwrite a root write with a transactional lazy default`, () => {
		const { silo, countAtom } = fixture(() => 1)
		const readTransaction = silo.transaction<() => number>({
			key: `read`,
			do: ({ get }) => {
				const initial = get(countAtom)
				silo.setState(countAtom, 7)
				return initial
			},
		})

		expect(silo.runTransaction(readTransaction)()).toBe(1)
		expect(silo.getState(countAtom)).toBe(7)
	})

	it(`keeps a nested lazy initialization private until the outer transaction commits`, () => {
		let initializations = 0
		const { silo, countAtom } = fixture(() => ++initializations)
		const readTransaction = silo.transaction<() => number>({
			key: `read`,
			do: ({ get }) => get(countAtom),
		})
		const abortTransaction = silo.transaction<() => void>({
			key: `abort`,
			do: ({ get, run }) => {
				expect(run(readTransaction)()).toBe(1)
				expect(get(countAtom)).toBe(1)
				throw new Error(`abort`)
			},
		})

		expect(silo.runTransaction(abortTransaction)).toThrow(`abort`)
		expect(silo.getState(countAtom)).toBe(2)
	})

	it.each([`atom`, `selector`] as const)(
		`preserves the lazy default after a read-only transaction reads the %s`,
		(source) => {
			let initializations = 0
			const { silo, countAtom } = fixture(() => ++initializations)
			const selectedCountSelector = silo.selector<number>({
				key: `selectedCount`,
				get: ({ get }) => get(countAtom),
			})
			const readTransaction = silo.transaction<() => number>({
				key: `read`,
				do: ({ get }) =>
					get(source === `atom` ? countAtom : selectedCountSelector),
			})

			const first = silo.runTransaction(readTransaction)()
			expect(first).toBe(1)
			expect(silo.getState(countAtom)).toBe(first)
			expect(initializations).toBe(1)
		},
	)
})

describe(`nesting transactions`, () => {
	test(`a transaction can be called from within a transaction`, () => {
		const countAtom = atom<number>({
			key: `count`,
			default: 0,
		})
		const incrementTransaction = transaction({
			key: `increment`,
			do: ({ get, set }) => {
				const count = get(countAtom)
				set(countAtom, count + 1)
			},
		})
		const incrementTwiceTransaction = transaction({
			key: `incrementTwice`,
			do: ({ get, set }) => {
				const count = get(countAtom)
				set(countAtom, count + 1)
				runTransaction(incrementTransaction)()
				set(countAtom, (prev) => prev + 1)
			},
		})
		runTransaction(incrementTwiceTransaction)()
		expect(getState(countAtom)).toEqual(3)
	})
	test(`mutable atoms can be modified in a lower transaction`, () => {
		const coffeeQuantityAtom = atom<number>({
			key: `coffeeQuantity`,
			default: 0,
		})
		const shoppingListAtom = mutableAtom<UList<string>>({
			key: `shoppingList`,
			class: UList,
		})
		const addItemToShoppingListTransaction = transaction<(item: string) => void>(
			{
				key: `addItemToShoppingList`,
				do: ({ set }, item) => {
					set(shoppingListAtom, (current) => current.add(item))
				},
			},
		)
		const addCoffeeCreamerIfNeededTransaction = transaction<() => void>({
			key: `addCoffeeCreamerIfNeeded`,
			do: ({ get, set }) => {
				const shoppingList = get(shoppingListAtom)
				if (shoppingList.has(`coffee`)) {
					set(shoppingListAtom, (current) => current.add(`coffee creamer`))
				}
			},
		})
		const refreshShoppingListTransaction = transaction<() => void>({
			key: `refreshShoppingList`,
			do: ({ get, set }) => {
				const coffeeQuantity = get(coffeeQuantityAtom)
				if (coffeeQuantity < 1) {
					set(coffeeQuantityAtom, 1)
					runTransaction(addItemToShoppingListTransaction)(`coffee`)
				}
				runTransaction(addCoffeeCreamerIfNeededTransaction)()
			},
		})
		expect(getState(shoppingListAtom)).toEqual(new UList<string>())
		runTransaction(refreshShoppingListTransaction)()
		expect(getState(shoppingListAtom)).toEqual(
			new UList<string>([`coffee`, `coffee creamer`]),
		)
	})
})

describe(`precise scope of transactions`, () => {
	test(`using setState during a transaction does not add to the transaction's updates`, () => {
		const countAtom = atom<number>({
			key: `count`,
			default: 0,
		})
		const favoriteWordAtom = atom<string>({
			key: `favoriteWord`,
			default: ``,
		})
		const incrementTransaction = transaction({
			key: `increment`,
			do: ({ get, set }) => {
				const count = get(countAtom)
				set(countAtom, count + 1)
				setState(favoriteWordAtom, `cheese`)
			},
		})
		const validate = {
			update: (update: TransactionOutcomeEvent<any>) => {
				expect(update.subEvents).toHaveLength(1)
				expect(`token` in update.subEvents[0]).toBe(true)
				if (`token` in update.subEvents[0]) {
					expect(update.subEvents[0].token.key).toEqual(`count`)
				}
			},
		}
		vitest.spyOn(validate, `update`)
		subscribe(incrementTransaction, validate.update)
		runTransaction(incrementTransaction)()
		expect(validate.update).toHaveBeenCalledTimes(1)
		expect(getState(countAtom)).toEqual(1)
		expect(getState(favoriteWordAtom)).toEqual(`cheese`)
	})
})

describe(`reversibility of transactions`, () => {
	test(`a transaction that fails does does not create a state`, () => {
		const countAtoms = atomFamily<number, string>({
			key: `count`,
			default: 0,
		})
		const incrementTransaction = transaction({
			key: `increment`,
			do: ({ find, get, set }) => {
				const countState = find(countAtoms, `my-key`)
				const count = get(countState)
				set(countState, count + 1)
				throw new Error(`fail`)
			},
		})
		let caught: unknown
		try {
			runTransaction(incrementTransaction)()
		} catch (thrown) {
			caught = thrown
		}
		expect(caught).toBeInstanceOf(Error)
		expect(stateExists(countAtoms, `my-key`)).toBe(false)
	})
	test(`a transaction that fails does does not dispose of a state`, () => {
		const countAtoms = atomFamily<number, string>({
			key: `count`,
			default: 0,
		})
		getState(countAtoms, `my-key`)
		const incrementTransaction = transaction({
			key: `increment`,
			do: ({ find, dispose }) => {
				const countState = find(countAtoms, `my-key`)
				dispose(countState)
				throw new Error(`fail`)
			},
		})
		let caught: unknown
		try {
			runTransaction(incrementTransaction)()
		} catch (thrown) {
			caught = thrown
		}
		expect(caught).toBeInstanceOf(Error)
		expect(stateExists(countAtoms, `my-key`)).toBe(true)
	})
})
