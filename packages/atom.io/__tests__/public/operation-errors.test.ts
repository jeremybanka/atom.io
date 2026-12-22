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
		silo.setState(countAtom, 2)
		expect(silo.getState(proxySelector)).toBe(2)
	})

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
