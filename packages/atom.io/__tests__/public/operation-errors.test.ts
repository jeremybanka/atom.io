import type { Loadable } from "atom.io"
import { Silo } from "atom.io"
import { storageSync } from "atom.io/web"
import { describe, expect, it, vi } from "vitest"

function fixture() {
	const silo = new Silo({
		name: `operation-errors`,
		lifespan: `ephemeral`,
		isProduction: false,
	})
	for (const logger of silo.store.loggers) logger.logLevel = null
	const countAtom = silo.atom<number>({ key: `count`, default: 0 })
	return { silo, countAtom }
}

describe(`operation errors`, () => {
	it(`reports a full storage effect after notifying the remaining subscribers`, () => {
		const { silo, countAtom } = fixture()
		const quota = new DOMException(`Storage full`, `QuotaExceededError`)
		const storage: Storage = {
			length: 0,
			clear: vi.fn(),
			key: () => null,
			getItem: () => null,
			removeItem: vi.fn(),
			setItem: () => {
				throw quota
			},
		}
		const draftAtom = silo.atom<string>({
			key: `draft`,
			default: ``,
			effects: [storageSync(storage, JSON, `draft`)],
		})
		const consume = vi.fn()
		silo.subscribe(draftAtom, consume)
		expect(() => {
			silo.setState(draftAtom, `hello`)
		}).toThrow(quota)
		expect(silo.getState(draftAtom)).toBe(`hello`)
		expect(consume).toHaveBeenCalledExactlyOnceWith({
			oldValue: ``,
			newValue: `hello`,
		})
		silo.setState(countAtom, 1)
		expect(silo.getState(countAtom)).toBe(1)
	})

	it(`drains deferred writes and accepts a transaction after a subscriber throws`, () => {
		const { silo, countAtom } = fixture()
		const otherAtom = silo.atom<number>({ key: `other`, default: 0 })
		silo.subscribe(countAtom, () => {
			silo.setState(otherAtom, 1)
			silo.setState(otherAtom, (value) => value + 1)
			throw new Error(`subscriber`)
		})
		expect(() => {
			silo.setState(countAtom, 1)
		}).toThrow(`subscriber`)
		expect(silo.getState(otherAtom)).toBe(2)
		const incrementTransaction = silo.transaction<() => void>({
			key: `increment`,
			do: ({ set }) => {
				set(otherAtom, (value) => value + 1)
			},
		})
		silo.runTransaction(incrementTransaction)()
		expect(silo.getState(otherAtom)).toBe(3)
	})

	it(`reports each failing selector once and finishes a transaction commit`, () => {
		const { silo, countAtom } = fixture()
		const pending = Promise.withResolvers<number>()
		const pendingFailure = new Error(`pending`)
		const syncFailure = new Error(`synchronous`)
		const pendingSelector = silo.selector<Loadable<number>>({
			key: `pending`,
			get: ({ get }) => {
				const count = get(countAtom)
				if (count === 1) throw pendingFailure
				return count === 0 ? pending.promise : count
			},
		})
		const doubledSelector = silo.selector<number>({
			key: `doubled`,
			get: ({ get }) => {
				const count = get(countAtom)
				if (count === 1) throw syncFailure
				return count * 2
			},
		})
		const incrementTransaction = silo.transaction<() => void>({
			key: `increment`,
			do: ({ set }) => {
				set(countAtom, (count) => count + 1)
			},
		})
		const consumePending = vi.fn()
		const consumeDoubled = vi.fn()
		const consumeCommit = vi.fn()
		silo.subscribe(pendingSelector, consumePending)
		silo.subscribe(doubledSelector, consumeDoubled)
		const stop = silo.subscribe(incrementTransaction, consumeCommit)
		const increment = silo.runTransaction(incrementTransaction)

		expect(increment).toThrow(
			expect.objectContaining({
				name: `AggregateError`,
				errors: [pendingFailure, syncFailure],
			}),
		)
		expect(silo.getState(countAtom)).toBe(1)
		expect(consumeCommit).toHaveBeenCalledTimes(1)
		expect(consumePending).not.toHaveBeenCalled()
		expect(consumeDoubled).not.toHaveBeenCalled()

		stop()
		increment()
		expect(consumeCommit).toHaveBeenCalledTimes(1)
		expect(consumePending).toHaveBeenCalledExactlyOnceWith({
			oldValue: undefined,
			newValue: 2,
		})
		expect(consumeDoubled).toHaveBeenCalledExactlyOnceWith({
			oldValue: undefined,
			newValue: 4,
		})
	})

	it(`notifies a pending selector when a subscriber corrects a failed commit value`, () => {
		const { silo, countAtom } = fixture()
		const pending = Promise.withResolvers<number>()
		const failure = new Error(`invalid count`)
		const pendingSelector = silo.selector<Loadable<number>>({
			key: `pending`,
			get: ({ get }) => {
				const count = get(countAtom)
				if (count === 1) throw failure
				return count === 0 ? pending.promise : count
			},
		})
		const consume = vi.fn()
		silo.subscribe(pendingSelector, consume)
		silo.subscribe(countAtom, ({ newValue }) => {
			if (newValue === 1) silo.setState(countAtom, 2)
		})
		const updateTransaction = silo.transaction<() => void>({
			key: `update`,
			do: ({ set }) => {
				set(countAtom, 1)
			},
		})

		expect(silo.runTransaction(updateTransaction)).toThrow(failure)
		expect(silo.getState(countAtom)).toBe(2)
		expect(silo.getState(pendingSelector)).toBe(2)
		expect(consume).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ newValue: 2 }),
		)
	})

	it(`settles history and runs later effects when an onRecord callback throws`, () => {
		const { silo, countAtom } = fixture()
		const failure = new Error(`onRecord`)
		const historyTimeline = silo.timeline({
			key: `history`,
			scope: [countAtom],
			effects: [
				({ onRecord, cullUndoSteps }) => {
					onRecord(() => {
						throw failure
					})
					onRecord(() => {
						cullUndoSteps(0)
					})
				},
			],
		})
		const consume = vi.fn()
		silo.subscribe(historyTimeline, consume)

		expect(() => {
			silo.setState(countAtom, 1)
		}).toThrow(failure)
		expect(silo.getState(countAtom)).toBe(1)
		expect(silo.inspectTimeline(historyTimeline)).toEqual({ at: 0, length: 0 })
		expect(consume).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ at: 0, length: 0 }),
		)
	})

	it(`drains deferred writes before reporting a timeline subscriber error`, () => {
		const { silo, countAtom } = fixture()
		const otherAtom = silo.atom<number>({ key: `other`, default: 0 })
		const proxySelector = silo.selector<number>({
			key: `proxy`,
			get: ({ get }) => get(countAtom),
			set: ({ set }, value) => {
				set(countAtom, value)
			},
		})
		const historyTimeline = silo.timeline({ key: `history`, scope: [countAtom] })
		const consumeHistory = vi.fn()
		silo.subscribe(historyTimeline, () => {
			throw new Error(`timeline subscriber`)
		})
		silo.subscribe(historyTimeline, consumeHistory)
		silo.subscribe(countAtom, () => {
			silo.setState(otherAtom, 10)
		})

		expect(() => {
			silo.setState(proxySelector, 1)
		}).toThrow(`timeline subscriber`)
		expect.soft(silo.getState(otherAtom)).toBe(10)
		silo.setState(otherAtom, 20)
		expect(silo.getState(otherAtom)).toBe(20)
		expect(consumeHistory).toHaveBeenCalledTimes(1)
	})

	it(`finishes notifying undo listeners and records later edits if one throws`, () => {
		const { silo, countAtom } = fixture()
		const historyTimeline = silo.timeline({ key: `history`, scope: [countAtom] })
		silo.setState(countAtom, 1)
		const failure = new Error(`undo listener`)
		const stop = silo.subscribe(historyTimeline, () => {
			throw failure
		})
		const consume = vi.fn()
		silo.subscribe(historyTimeline, consume)

		expect(() => {
			silo.undo(historyTimeline)
		}).toThrow(failure)
		stop()
		expect
			.soft(consume)
			.toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({ event: `undo` }),
			)
		silo.setState(countAtom, 2)
		expect
			.soft(silo.inspectTimeline(historyTimeline))
			.toEqual({ at: 1, length: 1 })
		expect.soft(consume).toHaveBeenCalledTimes(2)
		silo.undo(historyTimeline)
		expect(silo.getState(countAtom)).toBe(0)
	})

	it(`recovers when a subscribed selector throws during recomputation`, () => {
		const { silo, countAtom } = fixture()
		const doubledSelector = silo.selector<number>({
			key: `doubled`,
			get: ({ get }) => {
				const count = get(countAtom)
				if (count === 1) throw new Error(`selector`)
				return count * 2
			},
		})
		const consume = vi.fn()
		silo.subscribe(doubledSelector, consume)
		expect(() => {
			silo.setState(countAtom, 1)
		}).toThrow(`selector`)
		silo.setState(countAtom, 2)
		expect(consume).toHaveBeenCalledExactlyOnceWith({
			oldValue: undefined,
			newValue: 4,
		})
	})

	it(`observes the new dependency after a selector changes branches and throws`, () => {
		const { silo, countAtom } = fixture()
		const otherAtom = silo.atom<number>({ key: `other`, default: 0 })
		const selectedSelector = silo.selector<number>({
			key: `selected`,
			get: ({ get }) => {
				if (get(countAtom) === 0) return -1
				const other = get(otherAtom)
				if (other === 0) throw new Error(`missing value`)
				return other
			},
		})
		const consume = vi.fn()
		silo.subscribe(selectedSelector, consume)

		expect(() => {
			silo.setState(countAtom, 1)
		}).toThrow(`missing value`)
		silo.setState(otherAtom, 1)
		expect(silo.getState(selectedSelector)).toBe(1)
		expect(consume).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ newValue: 1 }),
		)
	})

	it(`keeps direct listeners on a failed dependency switch seen downstream first`, () => {
		const { silo, countAtom } = fixture()
		const otherAtom = silo.atom<number>({ key: `other`, default: 0 })
		const selectedSelector = silo.selector<number>({
			key: `selected`,
			get: ({ get }) => {
				if (get(countAtom) === 0) return -1
				const other = get(otherAtom)
				if (other === 0) throw new Error(`missing value`)
				return other
			},
		})
		const doubledSelector = silo.selector<number>({
			key: `doubled`,
			get: ({ get }) => get(selectedSelector) * 2,
		})
		const doubled = vi.fn()
		const direct = vi.fn()
		silo.subscribe(doubledSelector, doubled)
		silo.subscribe(selectedSelector, direct)

		expect(() => {
			silo.setState(countAtom, 1)
		}).toThrow(`missing value`)
		silo.setState(otherAtom, 1)
		expect(doubled).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ newValue: 2 }),
		)
		expect(direct).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ newValue: 1 }),
		)
	})

	it(`keeps tracking nested dependencies after a selector throws`, () => {
		const { silo, countAtom } = fixture()
		const innerSelector = silo.selector<number>({
			key: `inner`,
			get: ({ get }) => get(countAtom),
		})
		const doubledSelector = silo.selector<number>({
			key: `doubled`,
			get: ({ get }) => {
				const count = get(innerSelector)
				if (count === 1) throw new Error(`outer selector`)
				return count * 2
			},
		})
		const consume = vi.fn()
		silo.subscribe(doubledSelector, consume)

		expect(() => {
			silo.setState(countAtom, 1)
		}).toThrow(`outer selector`)
		silo.setState(countAtom, 2)
		expect(silo.getState(doubledSelector)).toBe(4)
		silo.setState(countAtom, 3)
		expect(silo.getState(doubledSelector)).toBe(6)
		expect(consume).toHaveBeenCalledTimes(2)
	})

	it(`notifies the source and updates siblings when a pending selector throws`, () => {
		const { silo, countAtom } = fixture()
		const pending = Promise.withResolvers<number>()
		const pendingSelector = silo.selector<Loadable<number>>({
			key: `pending`,
			get: ({ get }) => {
				if (get(countAtom) === 1) throw new Error(`pending selector`)
				return pending.promise
			},
		})
		const doubledSelector = silo.selector<number>({
			key: `doubled`,
			get: ({ get }) => get(countAtom) * 2,
		})
		const consumeCount = vi.fn()
		const consumeDoubled = vi.fn()
		silo.subscribe(pendingSelector, vi.fn())
		silo.subscribe(doubledSelector, consumeDoubled)
		silo.subscribe(countAtom, consumeCount)

		expect(() => {
			silo.setState(countAtom, 1)
		}).toThrow(`pending selector`)
		expect(silo.getState(countAtom)).toBe(1)
		expect.soft(consumeCount).toHaveBeenCalledExactlyOnceWith({
			oldValue: 0,
			newValue: 1,
		})
		expect.soft(silo.getState(doubledSelector)).toBe(2)
		expect(consumeDoubled).toHaveBeenCalledExactlyOnceWith({
			oldValue: 0,
			newValue: 2,
		})
	})

	it(`reports the original failure once when two pending selectors share it`, () => {
		const { silo, countAtom } = fixture()
		const pending = Promise.withResolvers<number>()
		const failure = new Error(`inner selector`)
		const evaluate = vi.fn((count: number) => {
			if (count === 1) throw failure
			return pending.promise
		})
		const innerSelector = silo.selector<Loadable<number>>({
			key: `inner`,
			get: ({ get }) => evaluate(get(countAtom)),
		})
		const outerSelector = silo.selector<Loadable<number>>({
			key: `outer`,
			get: ({ get }) => get(innerSelector),
		})
		silo.subscribe(innerSelector, vi.fn())
		silo.subscribe(outerSelector, vi.fn())

		let thrown: unknown
		try {
			silo.setState(countAtom, 1)
		} catch (error) {
			thrown = error
		}
		expect(thrown).toBe(failure)
		expect(evaluate).toHaveBeenCalledTimes(2)
	})

	it(`discards the old pending value if its recomputation fails`, async () => {
		const { silo, countAtom } = fixture()
		const pending = Promise.withResolvers<number>()
		const failure = new Error(`pending selector`)
		const pendingSelector = silo.selector<Loadable<number>>({
			key: `pending`,
			get: ({ get }) => {
				const count = get(countAtom)
				if (count === 1) throw failure
				return count === 0 ? pending.promise : count
			},
		})
		const consume = vi.fn()
		silo.subscribe(pendingSelector, consume)
		const previous = silo.getState(pendingSelector)
		expect(() => {
			silo.setState(countAtom, 1)
		}).toThrow(failure)
		pending.resolve(0)
		await previous
		expect(consume).not.toHaveBeenCalled()
		expect(() => silo.getState(pendingSelector)).toThrow(failure)
		silo.setState(countAtom, 2)
		expect(silo.getState(pendingSelector)).toBe(2)
		expect(consume).toHaveBeenCalledTimes(1)
	})

	it(`lets effects write synchronously when a source resolves`, async () => {
		const { silo, countAtom } = fixture()
		const sourceAtom = silo.atom<Loadable<number>>({
			key: `source`,
			default: () => Promise.resolve(1),
			effects: [
				({ onSet }) => {
					onSet(({ newValue }) => {
						if (typeof newValue === `number`) silo.setState(countAtom, newValue)
					})
				},
			],
		})
		const consume = vi.fn()
		silo.subscribe(sourceAtom, () => {
			consume(silo.getState(countAtom))
		})
		await silo.getState(sourceAtom)
		expect(consume).toHaveBeenCalledExactlyOnceWith(1)
	})

	it(`reports each failure once when a source resolves`, async () => {
		const { silo } = fixture()
		const log = vi.spyOn(silo.store.logger, `error`)
		const sourceAtom = silo.atom<Loadable<number>>({
			key: `source`,
			default: () => Promise.resolve(1),
		})
		const pending = Promise.withResolvers<number>()
		const failure = new Error(`pending selector`)
		const subscriberFailure = new Error(`subscriber`)
		const derivedSelector = silo.selector<Loadable<number>>({
			key: `derived`,
			get: ({ get }) => {
				if (get(sourceAtom) === 1) throw failure
				return pending.promise
			},
		})
		silo.subscribe(derivedSelector, vi.fn())
		silo.subscribe(sourceAtom, () => {
			throw subscriberFailure
		})
		const consume = vi.fn()
		silo.subscribe(sourceAtom, consume)
		await silo.getState(sourceAtom)
		expect(consume).toHaveBeenCalledTimes(1)
		await vi.waitFor(() => {
			expect(log.mock.calls.at(-1)?.at(-1)).toMatchObject({
				name: `AggregateError`,
				errors: [failure, subscriberFailure],
			})
		})
	})

	it(`accepts writes after a selector throws as its source resolves`, async () => {
		const { silo, countAtom } = fixture()
		const sourceAtom = silo.atom<Loadable<number>>({
			key: `source`,
			default: () => Promise.resolve(1),
		})
		const pending = Promise.withResolvers<number>()
		const compute = vi.fn((source: Loadable<number>) => {
			if (source === 1) throw new Error(`failed on resolution`)
			return pending.promise
		})
		const derivedSelector = silo.selector<Loadable<number>>({
			key: `derived`,
			get: ({ get }) => compute(get(sourceAtom)),
		})

		expect(silo.getState(derivedSelector)).toBeInstanceOf(Promise)
		await silo.getState(sourceAtom)
		expect(compute).toHaveBeenLastCalledWith(1)
		expect.soft(silo.store.operation.open).toBe(false)
		silo.setState(countAtom, 1)
		expect(silo.getState(countAtom)).toBe(1)
	})

	it(`closes the operation even if the updater itself fails`, () => {
		const { silo, countAtom } = fixture()
		expect(() => {
			silo.setState(countAtom, () => {
				throw new Error(`updater`)
			})
		}).toThrow(`updater`)
		silo.setState(countAtom, 2)
		expect(silo.getState(countAtom)).toBe(2)
	})

	it(`leaves cleanup to the writable selector when a joined update fails`, () => {
		const { silo, countAtom } = fixture()
		const failure = new Error(`joined updater`)
		const proxySelector = silo.selector<number>({
			key: `proxy`,
			get: ({ get }) => get(countAtom),
			set: ({ set }) => {
				set(countAtom, () => {
					throw failure
				})
			},
		})
		const closed = vi.fn()
		silo.store.on.operationClose.subscribe(`observe close`, closed)
		expect(() => {
			silo.setState(proxySelector, 1)
		}).toThrow(failure)
		expect(closed).toHaveBeenCalledTimes(1)
		expect(silo.getState(countAtom)).toBe(0)
		expect.soft(silo.getState(proxySelector)).toBe(0)
		silo.setState(countAtom, 2)
		expect(silo.getState(proxySelector)).toBe(2)
	})

	it(`tracks nested dependencies after a setter reads one and throws`, () => {
		const { silo, countAtom } = fixture()
		const innerSelector = silo.selector<number>({
			key: `inner`,
			get: ({ get }) => get(countAtom),
		})
		const proxySelector = silo.selector<number>({
			key: `proxy`,
			get: ({ get }) => get(innerSelector),
			set: ({ get }) => {
				get(innerSelector)
				throw new Error(`setter`)
			},
		})
		const consume = vi.fn()
		silo.subscribe(proxySelector, consume)

		expect(() => {
			silo.setState(proxySelector, 0)
		}).toThrow(`setter`)
		expect(silo.getState(proxySelector)).toBe(0)
		silo.setState(countAtom, 2)
		expect(silo.getState(proxySelector)).toBe(2)
		expect(consume).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ newValue: 2 }),
		)
		silo.setState(countAtom, 3)
		expect(silo.getState(proxySelector)).toBe(3)
		expect(consume).toHaveBeenCalledTimes(2)
		expect(consume).toHaveBeenLastCalledWith({ oldValue: 2, newValue: 3 })
	})

	it(`retains the value before the first write when a nested setter throws`, () => {
		const { silo, countAtom } = fixture()
		const failure = new Error(`inner setter`)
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
			get: ({ get }) => get(innerSelector),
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
		// Equal primitive values may suppress the update entirely.
		expect.soft(consume.mock.calls.length).toBeLessThanOrEqual(1)
		for (const [update] of consume.mock.calls) {
			expect.soft(update).toEqual({ oldValue: 0, newValue: 0 })
		}
		consume.mockClear()
		expect(() => {
			silo.setState(outerSelector, 2)
		}).toThrow(failure)
		expect(silo.getState(innerSelector)).toBe(2)
		expect(consume).toHaveBeenCalledExactlyOnceWith({ oldValue: 0, newValue: 2 })
	})

	it(`reads downstream selectors from the writes a failed setter committed`, () => {
		const { silo, countAtom } = fixture()
		const cappedSelector = silo.selector<number>({
			key: `capped`,
			get: ({ get }) => get(countAtom),
			set: ({ set }, value) => {
				set(countAtom, Math.min(value, 3))
				if (value > 3) throw new Error(`count exceeds limit`)
			},
		})
		const doubledSelector = silo.selector<number>({
			key: `doubled`,
			get: ({ get }) => get(cappedSelector) * 2,
		})
		const direct = vi.fn()
		const doubled = vi.fn()
		silo.subscribe(cappedSelector, direct)
		silo.subscribe(doubledSelector, doubled)

		expect(() => {
			silo.setState(cappedSelector, 10)
		}).toThrow(`count exceeds limit`)
		expect(silo.getState(countAtom)).toBe(3)
		expect(silo.getState(cappedSelector)).toBe(3)
		expect(silo.getState(doubledSelector)).toBe(6)
		expect(direct).toHaveBeenCalledExactlyOnceWith({ oldValue: 0, newValue: 3 })
		expect(doubled).toHaveBeenCalledExactlyOnceWith({ oldValue: 0, newValue: 6 })
	})

	it(`publishes committed values after an object setter rejects its proposal`, () => {
		const { silo, countAtom } = fixture()
		const cappedSelector = silo.selector<{ n: number }>({
			key: `capped`,
			get: ({ get }) => ({ n: get(countAtom) }),
			set: ({ set }, value) => {
				set(countAtom, Math.min(value.n, 3))
				if (value.n > 3) throw new Error(`count exceeds limit`)
			},
		})
		const doubledSelector = silo.selector<number>({
			key: `doubled`,
			get: ({ get }) => get(cappedSelector).n * 2,
		})
		const direct = vi.fn()
		const doubled = vi.fn()
		silo.subscribe(cappedSelector, direct)
		silo.subscribe(doubledSelector, doubled)

		expect(() => {
			silo.setState(cappedSelector, { n: 10 })
		}).toThrow(`count exceeds limit`)
		expect(silo.getState(countAtom)).toBe(3)
		expect(silo.getState(cappedSelector)).toEqual({ n: 3 })
		expect(silo.getState(doubledSelector)).toBe(6)
		expect(direct).toHaveBeenCalledExactlyOnceWith({
			oldValue: { n: 0 },
			newValue: { n: 3 },
		})
		expect(doubled).toHaveBeenCalledExactlyOnceWith({ oldValue: 0, newValue: 6 })
	})

	it.each([`inner`, `outer`])(
		`reports a failed setter and getter once with %s subscribed first`,
		(first) => {
			const { silo, countAtom } = fixture()
			const setterFailure = new Error(`setter`)
			const getterFailure = new Error(`getter`)
			const proxySelector = silo.selector<number>({
				key: `proxy`,
				get: ({ get }) => get(countAtom),
				set: ({ set }, value) => {
					set(countAtom, value)
					throw setterFailure
				},
			})
			const checkedSelector = silo.selector<number>({
				key: `checked`,
				get: ({ get }) => {
					const count = get(proxySelector)
					if (count === 1) throw getterFailure
					return count
				},
			})
			const outerSelector = silo.selector<number>({
				key: `outer`,
				get: ({ get }) => get(checkedSelector),
			})
			const consume = vi.fn()
			if (first === `inner`) silo.subscribe(checkedSelector, vi.fn())
			silo.subscribe(outerSelector, vi.fn())
			if (first === `outer`) silo.subscribe(checkedSelector, vi.fn())
			silo.subscribe(proxySelector, consume)
			expect(() => {
				silo.setState(proxySelector, 1)
			}).toThrow(
				expect.objectContaining({
					name: `AggregateError`,
					errors: [setterFailure, getterFailure],
				}),
			)
			expect(consume).toHaveBeenCalledExactlyOnceWith({
				oldValue: 0,
				newValue: 1,
			})
			silo.setState(countAtom, 2)
			expect(silo.getState(outerSelector)).toBe(2)
		},
	)

	it(`keeps both errors when a deferred write also fails`, () => {
		const { silo, countAtom } = fixture()
		const otherAtom = silo.atom<number>({ key: `other`, default: 0 })
		const original = new Error(`original`)
		const deferred = new Error(`deferred`)
		silo.subscribe(countAtom, () => {
			silo.setState(otherAtom, 1)
			throw original
		})
		silo.subscribe(otherAtom, () => {
			throw deferred
		})
		expect(() => {
			silo.setState(countAtom, 1)
		}).toThrow(
			expect.objectContaining({
				name: `AggregateError`,
				errors: [original, deferred],
			}),
		)
	})

	it(`reports multiple observer errors together`, () => {
		const { silo, countAtom } = fixture()
		const errors = [new Error(`first`), new Error(`second`)]
		for (const error of errors) {
			silo.subscribe(countAtom, () => {
				throw error
			})
		}
		expect(() => {
			silo.setState(countAtom, 1)
		}).toThrow(expect.objectContaining({ name: `AggregateError`, errors }))
	})
})
