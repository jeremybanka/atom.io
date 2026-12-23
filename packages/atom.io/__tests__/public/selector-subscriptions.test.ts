import type { Loadable, ReadonlyHeldSelectorOptions, ViewOf } from "atom.io"
import { Silo } from "atom.io"
import { UList } from "atom.io/transceivers/u-list"
import { describe, expect, it, vi } from "vitest"

function fixture() {
	const silo = new Silo({
		name: `selector-subscriptions`,
		lifespan: `ephemeral`,
		isProduction: true,
	})
	for (const logger of silo.store.loggers) logger.logLevel = null
	const countAtom = silo.atom<number>({ key: `count`, default: 0 })
	return { silo, countAtom }
}

describe(`selector notification equality`, () => {
	it(`only notifies the flags that change when moving the cursor`, () => {
		const { silo, countAtom } = fixture()
		const flagSelectors = silo.selectorFamily<boolean, number>({
			key: `flag`,
			get:
				(id) =>
				({ get }) =>
					get(countAtom) === id,
		})
		const consume = vi.fn()
		for (const id of [0, 1, 2]) {
			silo.subscribe(silo.findState(flagSelectors, id), consume)
		}

		silo.setState(countAtom, 1)
		expect(consume).toHaveBeenCalledTimes(2)
		expect(consume).toHaveBeenCalledWith({ oldValue: true, newValue: false })
		expect(consume).toHaveBeenCalledWith({ oldValue: false, newValue: true })
	})

	it(`notifies in both directions between null and a function`, () => {
		const { silo, countAtom } = fixture()
		const readCount = () => silo.getState(countAtom)
		const selectedSelector = silo.selector<(() => number) | null>({
			key: `selected`,
			get: ({ get }) => (get(countAtom) < 2 ? null : readCount),
		})
		const consume = vi.fn()
		silo.subscribe(selectedSelector, consume)
		silo.setState(countAtom, 1)
		expect(consume).not.toHaveBeenCalled()
		silo.setState(countAtom, 2)
		silo.setState(countAtom, 3)
		silo.setState(countAtom, 0)
		expect(consume.mock.calls).toEqual([
			[{ oldValue: null, newValue: readCount }],
			[{ oldValue: readCount, newValue: readCount }],
			[{ oldValue: readCount, newValue: null }],
		])
	})

	it(`skips unchanged primitive results for writable family members`, () => {
		const { silo, countAtom } = fixture()
		const bucketSelectors = silo.selectorFamily<number, number>({
			key: `bucket`,
			get:
				(size) =>
				({ get }) =>
					Math.floor(get(countAtom) / size),
			set:
				(size) =>
				({ set }, bucket) => {
					set(countAtom, bucket * size)
				},
		})
		const bucketSelector = silo.findState(bucketSelectors, 10)
		const consume = vi.fn()
		silo.subscribe(bucketSelector, consume)
		silo.setState(countAtom, 9)
		expect(consume).not.toHaveBeenCalled()
		silo.setState(countAtom, 10)
		expect(consume).toHaveBeenCalledExactlyOnceWith({ oldValue: 0, newValue: 1 })
		silo.setState(bucketSelector, 2)
		expect(silo.getState(countAtom)).toBe(20)
		expect(consume).toHaveBeenCalledTimes(2)
		expect(consume).toHaveBeenLastCalledWith({ oldValue: 1, newValue: 2 })
	})

	it(`runs the setter without notifying when a direct write stays in the same bucket`, () => {
		const { silo, countAtom } = fixture()
		const bucketSelector = silo.selector<number>({
			key: `bucket`,
			get: ({ get }) => Math.floor(get(countAtom) / 10),
			set: ({ set }, bucket) => {
				set(countAtom, bucket * 10 + 1)
			},
		})
		const consume = vi.fn()
		silo.subscribe(bucketSelector, consume)

		silo.setState(bucketSelector, 0)
		expect(silo.getState(countAtom)).toBe(1)
		expect(silo.getState(bucketSelector)).toBe(0)
		expect(consume).not.toHaveBeenCalled()
	})

	it(`compares the getter result after the setter normalizes a write`, () => {
		const { silo, countAtom } = fixture()
		const normalizedSelector = silo.selector<number>({
			key: `normalized`,
			get: ({ get }) => get(countAtom),
			set: ({ set }, value) => {
				set(countAtom, Math.max(1, value))
			},
		})
		const consume = vi.fn()
		silo.subscribe(normalizedSelector, consume)
		silo.setState(normalizedSelector, 0)
		expect(silo.getState(normalizedSelector)).toBe(1)
		expect(consume).toHaveBeenCalledExactlyOnceWith({ oldValue: 0, newValue: 1 })

		silo.setState(normalizedSelector, -1)
		expect(silo.getState(normalizedSelector)).toBe(1)
		expect(consume).toHaveBeenCalledTimes(1)
	})

	it(`skips an unchanged boolean when a pending atom resolves`, async () => {
		const { silo } = fixture()
		const ready = Promise.withResolvers<number>()
		const valueAtom = silo.atom<Loadable<number>>({
			key: `value`,
			default: () => ready.promise,
		})
		const positiveSelector = silo.selector<boolean>({
			key: `positive`,
			get: ({ get }) => {
				const value = get(valueAtom)
				return typeof value === `number` && value > 0
			},
		})
		const consume = vi.fn()
		silo.subscribe(positiveSelector, consume)
		expect(silo.getState(positiveSelector)).toBe(false)

		const pending = silo.getState(valueAtom)
		ready.resolve(-1)
		await pending
		expect(silo.getState(valueAtom)).toBe(-1)
		expect(silo.getState(positiveSelector)).toBe(false)
		expect(consume).not.toHaveBeenCalled()

		silo.setState(valueAtom, Promise.resolve(1))
		await silo.getState(valueAtom)
		expect(consume).toHaveBeenCalledExactlyOnceWith({
			oldValue: false,
			newValue: true,
		})
	})

	it(`applies writes immediately while notifying a resolved atom`, async () => {
		const { silo, countAtom } = fixture()
		const ready = Promise.withResolvers<number>()
		const valueAtom = silo.atom<Loadable<number>>({
			key: `value`,
			default: () => ready.promise,
		})
		const observed: number[] = []
		silo.subscribe(valueAtom, ({ newValue }) => {
			if (typeof newValue === `number`) {
				silo.setState(countAtom, newValue)
				observed.push(silo.getState(countAtom))
			}
		})
		silo.subscribe(valueAtom, () => {
			observed.push(silo.getState(countAtom))
		})

		const pending = silo.getState(valueAtom)
		ready.resolve(7)
		await pending
		expect(observed).toEqual([7, 7])
	})

	it(`tracks the new dependency after a transaction with an equal result`, () => {
		const { silo, countAtom } = fixture()
		const otherAtom = silo.atom<number>({ key: `other`, default: 0 })
		const toggleAtom = silo.atom<boolean>({ key: `toggle`, default: false })
		const selectedSelector = silo.selector<number>({
			key: `selected`,
			get: ({ get }) => get(get(toggleAtom) ? otherAtom : countAtom),
		})
		const consume = vi.fn()
		silo.subscribe(selectedSelector, consume)
		const changeTransaction = silo.transaction<() => void>({
			key: `change`,
			do: ({ set }) => {
				set(countAtom, 1)
				set(toggleAtom, true)
			},
		})
		silo.runTransaction(changeTransaction)()
		silo.setState(countAtom, 2)
		expect(consume).not.toHaveBeenCalled()
		silo.setState(otherAtom, 3)
		expect(consume).toHaveBeenCalledExactlyOnceWith({ oldValue: 0, newValue: 3 })
	})

	it(`uses Object.is and distinguishes cached undefined from missing history`, () => {
		const { silo, countAtom } = fixture()
		const values = [NaN, NaN, 0, -0, undefined, undefined, undefined]
		const selectedSelector = silo.selector<number | undefined>({
			key: `selected`,
			get: ({ get }) => values[get(countAtom)],
		})
		const consume = vi.fn()
		silo.subscribe(selectedSelector, consume)
		for (const index of [1, 2, 3, 4, 5]) silo.setState(countAtom, index)
		expect(consume.mock.calls.map(([update]) => update.newValue)).toEqual([
			0,
			-0,
			undefined,
		])
		silo.store.valueMap.delete(selectedSelector.key)
		silo.setState(countAtom, 6)
		expect(consume).toHaveBeenCalledTimes(4)
	})

	it(`keeps notifying when recomputation reuses a pending future`, async () => {
		const { silo, countAtom } = fixture()
		const ready = Promise.withResolvers<void>()
		const pendingSelector = silo.selector<Loadable<number>>({
			key: `pending`,
			get: async ({ get }) => {
				const count = get(countAtom)
				await ready.promise
				return count
			},
		})
		const consume = vi.fn()
		silo.subscribe(pendingSelector, consume)
		const pending = silo.getState(pendingSelector)
		silo.setState(countAtom, 1)
		expect(silo.getState(pendingSelector)).toBe(pending)
		expect(consume).toHaveBeenCalledTimes(1)
		ready.resolve()
		expect(await pending).toBe(1)
	})

	it(`keeps notifying when a mutable value retains its identity`, () => {
		const { silo } = fixture()
		const listAtom = silo.mutableAtom<UList<string>>({
			key: `list`,
			class: UList,
		})
		const selectedSelector = silo.selector<ViewOf<UList<string>>>({
			key: `selected`,
			get: ({ get }) => get(listAtom),
		})
		const consume = vi.fn()
		silo.subscribe(selectedSelector, consume)
		silo.setState(listAtom, (items) => items.add(`one`))
		silo.setState(listAtom, (items) => items.add(`two`))
		expect(consume).toHaveBeenCalledTimes(2)
	})
})

describe(`writable selector updates`, () => {
	it(`reads the written value through the selector inside the transaction`, () => {
		const { silo, countAtom } = fixture()
		const proxySelector = silo.selector<number>({
			key: `proxy`,
			get: ({ get }) => get(countAtom),
			set: ({ set }, value) => {
				set(countAtom, value)
			},
		})
		const updateTransaction = silo.transaction<() => [number, number]>({
			key: `update`,
			do: ({ get, set }) => {
				set(proxySelector, 5)
				return [get(countAtom), get(proxySelector)]
			},
		})

		expect(silo.runTransaction(updateTransaction)()).toEqual([5, 5])
	})

	it(`keeps tracking a nested selector read by both the getter and setter`, () => {
		const { silo, countAtom } = fixture()
		const innerSelector = silo.selector<number>({
			key: `inner`,
			get: ({ get }) => get(countAtom),
		})
		const proxySelector = silo.selector<number>({
			key: `proxy`,
			get: ({ get }) => get(innerSelector),
			set: ({ get, set }, value) => {
				if (get(innerSelector) !== value) set(countAtom, value)
			},
		})
		const consume = vi.fn()
		silo.subscribe(proxySelector, consume)

		silo.setState(proxySelector, 5)
		expect(silo.getState(proxySelector)).toBe(5)
		silo.setState(countAtom, 6)
		expect.soft(silo.getState(proxySelector)).toBe(6)
		expect(consume).toHaveBeenLastCalledWith({ oldValue: 5, newValue: 6 })
		silo.setState(countAtom, 7)
		expect(consume).toHaveBeenLastCalledWith({ oldValue: 6, newValue: 7 })
	})

	it(`allows unrelated writes after an unsubscribed selector gets invalid input`, () => {
		const { silo, countAtom } = fixture()
		const otherAtom = silo.atom<number>({ key: `other`, default: 0 })
		const invalid = new Error(`invalid count`)
		const proxySelector = silo.selector<number>({
			key: `proxy`,
			get: ({ get }) => {
				const value = get(countAtom)
				if (value === 1) throw invalid
				return value
			},
			set: ({ set }, value) => {
				set(countAtom, value)
			},
		})

		// An unsubscribed getter may not run until the next read.
		try {
			silo.setState(proxySelector, 1)
		} catch (error) {
			if (error !== invalid) throw error
		}
		silo.setState(otherAtom, 2)
		expect(silo.getState(otherAtom)).toBe(2)
	})

	it(`reports a downstream getter failure once and accepts subsequent writes`, () => {
		const { silo, countAtom } = fixture()
		const otherAtom = silo.atom<number>({ key: `other`, default: 0 })
		const failure = new Error(`invalid count`)
		const compute = vi.fn((count: number) => {
			if (count === 1) throw failure
			return count
		})
		const proxySelector = silo.selector<number>({
			key: `proxy`,
			get: ({ get }) => compute(get(countAtom)),
			set: ({ set }, value) => {
				set(countAtom, value)
			},
		})
		const doubledSelector = silo.selector<number>({
			key: `doubled`,
			get: ({ get }) => get(proxySelector) * 2,
		})
		silo.subscribe(doubledSelector, vi.fn())
		silo.subscribe(countAtom, () => {
			silo.setState(otherAtom, 7)
		})

		expect(() => {
			silo.setState(proxySelector, 1)
		}).toThrow(failure)
		expect(compute.mock.calls).toEqual([[0], [1]])
		expect(silo.getState(otherAtom)).toBe(7)
		silo.setState(otherAtom, 8)
		expect(silo.getState(otherAtom)).toBe(8)
	})

	it(`publishes committed object writes to direct and downstream subscribers after a throw`, () => {
		const { silo, countAtom } = fixture()
		const failure = new Error(`count exceeds limit`)
		const cappedSelector = silo.selector<{ count: number }>({
			key: `capped`,
			get: ({ get }) => ({ count: get(countAtom) }),
			set: ({ set }, { count }) => {
				set(countAtom, Math.min(count, 3))
				if (count > 3) throw failure
			},
		})
		const doubledSelector = silo.selector<number>({
			key: `doubled`,
			get: ({ get }) => get(cappedSelector).count * 2,
		})
		const direct = vi.fn()
		const downstream = vi.fn()
		silo.subscribe(cappedSelector, direct)
		silo.subscribe(doubledSelector, downstream)

		expect(() => {
			silo.setState(cappedSelector, { count: 10 })
		}).toThrow(failure)
		expect(direct).toHaveBeenCalledExactlyOnceWith({
			oldValue: { count: 0 },
			newValue: { count: 3 },
		})
		expect(downstream).toHaveBeenCalledExactlyOnceWith({
			oldValue: 0,
			newValue: 6,
		})
		silo.setState(countAtom, 2)
		expect(silo.getState(doubledSelector)).toBe(4)
	})

	it(`stays silent when a setter declines a change`, () => {
		const { silo, countAtom } = fixture()
		const positiveSelector = silo.selector<number>({
			key: `positive`,
			get: ({ get }) => get(countAtom),
			set: ({ set }, value) => {
				if (value > 0) set(countAtom, value)
			},
		})
		const consume = vi.fn()
		silo.subscribe(positiveSelector, consume)
		silo.setState(positiveSelector, -1)
		expect(silo.getState(positiveSelector)).toBe(0)
		expect(consume).not.toHaveBeenCalled()
	})

	it(`preserves the settled async result when a setter declines a write`, async () => {
		const { silo, countAtom } = fixture()
		const positiveSelector = silo.selector<Loadable<number>>({
			key: `positive`,
			get: ({ get }) => Promise.resolve(get(countAtom)),
			set: ({ set }, value) => {
				if (typeof value === `number` && value > 0) set(countAtom, value)
			},
		})
		expect(await silo.getState(positiveSelector)).toBe(0)
		const consume = vi.fn()
		silo.subscribe(positiveSelector, consume)

		silo.setState(positiveSelector, -1)
		expect(silo.getState(countAtom)).toBe(0)
		expect(silo.getState(positiveSelector)).toBe(0)
		expect(consume).not.toHaveBeenCalled()

		silo.setState(positiveSelector, 2)
		expect(silo.getState(positiveSelector)).toBe(2)
		expect(consume).toHaveBeenCalledExactlyOnceWith({ oldValue: 0, newValue: 2 })
	})

	it(`compares against the original value when a nested setter restores it and throws`, () => {
		const { silo, countAtom } = fixture()
		const failure = new Error(`nested setter`)
		const innerSelector = silo.selector<number>({
			key: `inner`,
			get: ({ get }) => get(countAtom),
			set: ({ set }, value) => {
				set(countAtom, value)
				throw failure
			},
		})
		const outerSelector = silo.selector<number>({
			key: `outer`,
			get: ({ get }) => get(countAtom),
			set: ({ set }, value) => {
				set(countAtom, 1)
				set(innerSelector, value)
			},
		})
		const consume = vi.fn()
		silo.subscribe(innerSelector, consume)

		expect(() => {
			silo.setState(outerSelector, 0)
		}).toThrow(failure)
		expect(silo.getState(innerSelector)).toBe(0)
		expect(consume).not.toHaveBeenCalled()
	})

	it(`updates a downstream selector with both writes made by its source setter`, () => {
		const { silo } = fixture()
		const firstAtom = silo.atom<string>({ key: `first`, default: `Grace` })
		const lastAtom = silo.atom<string>({ key: `last`, default: `Hopper` })
		const fullNameSelector = silo.selector<string>({
			key: `fullName`,
			get: ({ get }) => `${get(firstAtom)} ${get(lastAtom)}`,
			set: ({ set }, name) => {
				const [first, last] = name.split(` `)
				set(firstAtom, first)
				set(lastAtom, last)
			},
		})
		const greetingSelector = silo.selector<string>({
			key: `greeting`,
			get: ({ get }) => `Hi ${get(fullNameSelector)}`,
		})
		const consume = vi.fn()
		silo.subscribe(greetingSelector, consume)

		silo.setState(fullNameSelector, `Ada Lovelace`)
		expect(silo.getState(fullNameSelector)).toBe(`Ada Lovelace`)
		expect.soft(silo.getState(greetingSelector)).toBe(`Hi Ada Lovelace`)
		expect(consume).toHaveBeenCalledTimes(1)
		expect(consume).toHaveBeenLastCalledWith({
			oldValue: `Hi Grace Hopper`,
			newValue: `Hi Ada Lovelace`,
		})
	})

	it(`discards a selector result read between two writes in the same setter`, () => {
		const { silo, countAtom } = fixture()
		const otherAtom = silo.atom<number>({ key: `other`, default: 0 })
		const sumSelector = silo.selector<number>({
			key: `sum`,
			get: ({ get }) => get(countAtom) + get(otherAtom),
			set: ({ set }, sum) => {
				set(countAtom, sum / 2)
				set(otherAtom, sum / 2)
			},
		})
		const consume = vi.fn()
		silo.subscribe(sumSelector, consume)
		silo.subscribe(countAtom, () => {
			silo.getState(sumSelector)
		})

		silo.setState(sumSelector, 10)
		expect(silo.getState(sumSelector)).toBe(10)
		expect(consume).toHaveBeenCalledExactlyOnceWith({
			oldValue: 0,
			newValue: 10,
		})
	})

	it(`preserves both setter and deferred write failures during publication`, () => {
		const { silo, countAtom } = fixture()
		const original = new Error(`setter failed`)
		const deferred = new Error(`deferred write failed`)
		const proxySelector = silo.selector<number>({
			key: `proxy`,
			get: ({ get }) => get(countAtom),
			set: ({ set }, value) => {
				set(countAtom, value)
				throw original
			},
		})
		silo.subscribe(proxySelector, () => {
			silo.setState(countAtom, () => {
				throw deferred
			})
		})

		expect(() => {
			silo.setState(proxySelector, 5)
		}).toThrow(
			expect.objectContaining({
				name: `AggregateError`,
				errors: [original, deferred],
			}),
		)
		expect(silo.getState(countAtom)).toBe(5)
	})

	it(`makes a primitive written to an async selector immediately available`, async () => {
		const { silo } = fixture()
		const valueAtom = silo.atom<Loadable<number>>({ key: `value`, default: 0 })
		const asyncSelector = silo.selector<Loadable<number>>({
			key: `async`,
			get: ({ get }) => Promise.resolve(get(valueAtom)),
			set: ({ set }, value) => {
				set(valueAtom, value)
			},
		})
		expect(await silo.getState(asyncSelector)).toBe(0)

		silo.setState(asyncSelector, 5)
		expect(silo.getState(valueAtom)).toBe(5)
		expect(silo.getState(asyncSelector)).toBe(5)

		const writeTransaction = silo.transaction<() => Loadable<number>>({
			key: `write`,
			do: ({ get, set }) => {
				set(asyncSelector, 6)
				return get(asyncSelector)
			},
		})
		expect(silo.runTransaction(writeTransaction)()).toBe(6)
	})

	it(`keeps an aborted async read out of the parent's synchronous writes`, () => {
		const { silo, countAtom } = fixture()
		const proxySelector = silo.selector<Loadable<number>>({
			key: `proxy`,
			get: ({ get }) => {
				const count = get(countAtom)
				return count === 1 ? Promise.resolve(count) : count
			},
			set: ({ set }, value) => {
				if (typeof value === `number`) set(countAtom, Math.min(value, 3))
			},
		})
		expect(silo.getState(proxySelector)).toBe(0)
		const abortTransaction = silo.transaction<() => void>({
			key: `abort`,
			do: ({ get, set }) => {
				set(countAtom, 1)
				expect(get(proxySelector)).toBeInstanceOf(Promise)
				throw new Error(`abort`)
			},
		})
		expect(silo.runTransaction(abortTransaction)).toThrow(`abort`)

		silo.setState(proxySelector, 10)
		expect(silo.getState(proxySelector)).toBe(3)
	})

	it(`notifies subscribers of a source write that landed before the setter threw`, () => {
		const { silo, countAtom } = fixture()
		const failure = new Error(`setter failed`)
		const proxySelector = silo.selector<number>({
			key: `proxy`,
			get: ({ get }) => get(countAtom),
			set: ({ set }, value) => {
				set(countAtom, value)
				throw failure
			},
		})
		const observed: number[] = []
		silo.subscribe(proxySelector, ({ newValue }) => {
			observed.push(newValue)
		})

		expect(() => {
			silo.setState(proxySelector, 5)
		}).toThrow(failure)
		expect(silo.getState(countAtom)).toBe(5)
		expect(silo.getState(proxySelector)).toBe(5)
		expect(observed).toEqual([5])
	})
})

describe(`selector subscriptions`, () => {
	it.each([0, 1])(
		`keeps the other consumer subscribed when consumer %i unsubscribes`,
		(removed) => {
			const { silo, countAtom } = fixture()
			const compute = vi.fn((count: number) => count * 2)
			const doubledSelector = silo.selector<number>({
				key: `doubled`,
				get: ({ get }) => compute(get(countAtom)),
			})
			const consumers = [vi.fn(), vi.fn()]
			const stops = consumers.map((consumer) =>
				silo.subscribe(doubledSelector, consumer),
			)
			silo.setState(countAtom, 1)
			for (const consumer of consumers) {
				expect(consumer).toHaveBeenCalledExactlyOnceWith({
					oldValue: 0,
					newValue: 2,
				})
			}

			stops[removed]()
			stops[removed]()
			silo.setState(countAtom, 2)
			expect(consumers[removed]).toHaveBeenCalledTimes(1)
			expect(consumers[1 - removed]).toHaveBeenCalledTimes(2)
			expect(consumers[1 - removed]).toHaveBeenLastCalledWith({
				oldValue: 2,
				newValue: 4,
			})
			expect(compute).toHaveBeenCalledTimes(3)

			stops[1 - removed]()
			silo.setState(countAtom, 3)
			expect(compute).toHaveBeenCalledTimes(3)
			expect(silo.getState(doubledSelector)).toBe(6)
		},
	)

	it(`keeps a recreated family member subscribed when its old consumer leaves`, () => {
		const { silo, countAtom } = fixture()
		const doubledSelectors = silo.selectorFamily<number, string>({
			key: `doubled`,
			get:
				() =>
				({ get }) =>
					get(countAtom) * 2,
		})
		const originalSelector = silo.findState(doubledSelectors, `entry`)
		const stopOriginal = silo.subscribe(originalSelector, vi.fn())
		silo.disposeState(doubledSelectors, `entry`)
		const recreatedSelector = silo.findState(doubledSelectors, `entry`)
		const consume = vi.fn()
		const stopRecreated = silo.subscribe(recreatedSelector, consume)
		stopOriginal()
		silo.setState(countAtom, 1)
		expect(consume).toHaveBeenCalledExactlyOnceWith({
			oldValue: 0,
			newValue: 2,
		})
		stopRecreated()
	})

	it(`uses the current subscriber map when a subscription key is replaced or reused`, () => {
		const { silo, countAtom } = fixture()
		const doubledSelector = silo.selector<number>({
			key: `doubled`,
			get: ({ get }) => get(countAtom) * 2,
		})
		const first = vi.fn()
		const current = vi.fn()
		const stopFirst = silo.subscribe(doubledSelector, first, `view`)
		const stopCurrent = silo.subscribe(doubledSelector, current, `view`)
		stopFirst()
		silo.setState(countAtom, 1)
		expect(first).not.toHaveBeenCalled()
		expect(current).toHaveBeenCalledExactlyOnceWith({ oldValue: 0, newValue: 2 })
		stopCurrent()
		const stopNext = silo.subscribe(doubledSelector, current, `view`)
		stopCurrent()
		silo.setState(countAtom, 2)
		expect(current).toHaveBeenCalledTimes(2)
		expect(current).toHaveBeenLastCalledWith({ oldValue: 2, newValue: 4 })
		stopNext()
	})

	it(`tracks roots first read after an async selector resumes`, async () => {
		const { silo, countAtom } = fixture()
		const ready = Promise.withResolvers<void>()
		const doubledSelector = silo.selector<Loadable<number>>({
			key: `doubled`,
			get: async ({ get }) => {
				await ready.promise
				return get(countAtom) * 2
			},
		})
		const consume = vi.fn()
		const stop = silo.subscribe(doubledSelector, consume)
		ready.resolve()
		await silo.getState(doubledSelector)
		expect(consume).toHaveBeenLastCalledWith({
			oldValue: expect.any(Promise),
			newValue: 0,
		})
		silo.setState(countAtom, 2)
		await silo.getState(doubledSelector)
		expect(consume).toHaveBeenLastCalledWith({
			oldValue: expect.any(Promise),
			newValue: 4,
		})
		stop()
	})

	it(`reconciles conditional roots when a transaction notifies shared consumers`, () => {
		const { silo, countAtom } = fixture()
		const fallbackAtom = silo.atom<number>({ key: `fallback`, default: 10 })
		const useFallbackAtom = silo.atom<boolean>({
			key: `useFallback`,
			default: false,
		})
		const selectedSelector = silo.selector<number>({
			key: `selected`,
			get: ({ get }) =>
				get(useFallbackAtom) ? get(fallbackAtom) : get(countAtom),
		})
		const switchTransaction = silo.transaction<() => void>({
			key: `switch`,
			do: ({ set }) => {
				set(useFallbackAtom, true)
				set(fallbackAtom, 20)
			},
		})
		const first = vi.fn()
		const second = vi.fn()
		const stopFirst = silo.subscribe(selectedSelector, first)
		const stopSecond = silo.subscribe(selectedSelector, second)
		silo.runTransaction(switchTransaction)()
		expect(first).toHaveBeenCalledTimes(1)
		expect(second).toHaveBeenCalledExactlyOnceWith({ oldValue: 0, newValue: 20 })
		stopFirst()
		silo.setState(countAtom, 1)
		silo.setState(fallbackAtom, 30)
		expect(second).toHaveBeenCalledTimes(2)
		expect(second).toHaveBeenLastCalledWith({ oldValue: 20, newValue: 30 })
		stopSecond()
	})

	it(`reconciles shared conditional roots before and after a consumer leaves`, () => {
		const { silo, countAtom } = fixture()
		const fallbackAtom = silo.atom<number>({ key: `fallback`, default: 10 })
		const useFallbackAtom = silo.atom<boolean>({
			key: `useFallback`,
			default: false,
		})
		const selectedSelector = silo.selector<number>({
			key: `selected`,
			get: ({ get }) =>
				get(useFallbackAtom) ? get(fallbackAtom) : get(countAtom),
		})
		const first = vi.fn()
		const second = vi.fn()
		const stopFirst = silo.subscribe(selectedSelector, first)
		const stopSecond = silo.subscribe(selectedSelector, second)

		silo.setState(useFallbackAtom, true)
		expect(first).toHaveBeenCalledTimes(1)
		expect(second).toHaveBeenCalledTimes(1)
		stopFirst()
		silo.setState(fallbackAtom, 20)
		silo.setState(countAtom, 1)
		silo.setState(useFallbackAtom, false)
		silo.setState(fallbackAtom, 30)
		silo.setState(countAtom, 2)
		expect(first).toHaveBeenCalledTimes(1)
		expect(second.mock.calls.map(([update]) => update.newValue)).toEqual([
			10, 20, 1, 2,
		])
		stopSecond()
	})

	it.each([false, true])(
		`notifies held selector consumers when a source changes (writable: %s)`,
		(writable) => {
			const { silo, countAtom } = fixture()
			const constant = { doubled: 0 }
			const compute = vi.fn((count: number) => {
				constant.doubled = count * 2
			})
			const options: ReadonlyHeldSelectorOptions<{ doubled: number }> = {
				key: `held`,
				const: constant,
				get: ({ get }) => {
					compute(get(countAtom))
				},
			}
			const heldSelector = writable
				? silo.selector<{ doubled: number }>({
						...options,
						set: ({ set }, value) => {
							set(countAtom, value.doubled / 2)
						},
					})
				: silo.selector<{ doubled: number }>(options)
			const first = vi.fn(({ newValue }) => newValue.doubled)
			const second = vi.fn(({ newValue }) => newValue.doubled)
			const stopFirst = silo.subscribe(heldSelector, first)
			const stopSecond = silo.subscribe(heldSelector, second)
			expect(compute).toHaveBeenCalledTimes(1)
			silo.setState(countAtom, 1)
			expect(first).toHaveReturnedWith(2)
			expect(second).toHaveReturnedWith(2)
			expect(second.mock.calls[0][0].newValue).toBe(constant)

			stopFirst()
			silo.setState(countAtom, 2)
			expect(first).toHaveBeenCalledTimes(1)
			expect(second).toHaveBeenCalledTimes(2)
			expect(second).toHaveLastReturnedWith(4)
			expect(silo.getState(heldSelector)).toBe(constant)
			stopSecond()
			silo.setState(countAtom, 3)
			expect(compute).toHaveBeenCalledTimes(3)
		},
	)

	it(`notifies a held selector once after a transaction settles its roots`, () => {
		const { silo, countAtom } = fixture()
		const otherAtom = silo.atom<number>({ key: `other`, default: 0 })
		const heldSelector = silo.selector<{ total: number }>({
			key: `held`,
			const: { total: 0 },
			get: ({ get }, value) => {
				value.total = get(countAtom) + get(otherAtom)
			},
		})
		const changeTransaction = silo.transaction<() => void>({
			key: `change`,
			do: ({ set }) => {
				set(countAtom, 1)
				set(otherAtom, 2)
			},
		})
		const consume = vi.fn(({ newValue }) => newValue.total)
		const stop = silo.subscribe(heldSelector, consume)
		silo.runTransaction(changeTransaction)()
		expect(consume).toHaveBeenCalledTimes(1)
		expect(consume).toHaveReturnedWith(3)
		stop()
	})
})
