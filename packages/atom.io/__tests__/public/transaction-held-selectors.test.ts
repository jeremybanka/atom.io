import { Silo } from "atom.io"
import { UList } from "atom.io/transceivers/u-list"
import { describe, expect, it } from "vitest"

function fixture() {
	const silo = new Silo({
		name: `transaction-held-selectors`,
		lifespan: `ephemeral`,
		isProduction: false,
	})
	for (const logger of silo.store.loggers) logger.logLevel = null
	const countAtom = silo.atom<number>({ key: `count`, default: 0 })

	function read<T>(select: (get: typeof silo.getState) => T): T {
		const readTransaction = silo.transaction<() => T>({
			key: `read`,
			do: ({ get }) => select(get),
		})
		return silo.runTransaction(readTransaction)()
	}
	return { silo, countAtom, read }
}

describe(`held selectors in transactions`, () => {
	it(`rolls back changes to a function's own properties`, () => {
		const { silo, countAtom } = fixture()
		const data = { action: Object.assign(() => 1, { count: 0 }) }
		const actionSelector = silo.selector<typeof data>({
			key: `action`,
			const: data,
			get: ({ get }, self) => {
				self.action.count = get(countAtom)
			},
		})
		const original = silo.getState(actionSelector)
		const abortTransaction = silo.transaction<() => void>({
			key: `abort`,
			do: ({ get, set }) => {
				set(countAtom, 5)
				get(actionSelector)
				throw new Error(`abort`)
			},
		})

		expect(silo.runTransaction(abortTransaction)).toThrow(`abort`)
		expect(silo.getState(countAtom)).toBe(0)
		expect(original.action.count).toBe(0)
	})

	it(`finds a held Map entry by the object key from another atom`, () => {
		const { silo, countAtom, read } = fixture()
		type User = { id: string }
		const userAtom = silo.atom<User>({ key: `user`, default: { id: `one` } })
		const countsSelector = silo.selector<Map<User, number>>({
			key: `counts`,
			const: new Map<User, number>(),
			get: ({ get }, self) => {
				self.set(get(userAtom), get(countAtom))
			},
		})

		expect(silo.getState(countsSelector).get(silo.getState(userAtom))).toBe(0)
		expect(read((get) => get(countsSelector).get(get(userAtom)))).toBe(0)
	})

	it(`keeps typed array views on the same buffer on the first read`, () => {
		const { silo, countAtom, read } = fixture()
		const buffer = new ArrayBuffer(1)
		const views = {
			first: new Uint8Array(buffer),
			second: new Uint8Array(buffer),
		}
		const viewsSelector = silo.selector<typeof views>({
			key: `views`,
			const: views,
			get: ({ get }, self) => {
				self.first[0] = get(countAtom) + 5
			},
		})

		expect(read((get) => get(viewsSelector).second[0])).toBe(5)
	})

	it(`returns the same held object directly and through a cached selector`, () => {
		const { silo, countAtom, read } = fixture()
		const heldSelector = silo.selector<{ count: number }>({
			key: `held`,
			const: { count: 0 },
			get: ({ get }, self) => {
				self.count = get(countAtom)
			},
		})
		const wrappedSelector = silo.selector<{ count: number }>({
			key: `wrapped`,
			get: ({ get }) => get(heldSelector),
		})

		expect(silo.getState(wrappedSelector)).toBe(silo.getState(heldSelector))
		expect(read((get) => get(heldSelector) === get(wrappedSelector))).toBe(true)
	})

	it(`can read a held object containing a promise`, async () => {
		const { silo, countAtom, read } = fixture()
		const data = { result: Promise.resolve(5), count: 0 }
		const resultSelector = silo.selector<typeof data>({
			key: `result`,
			const: data,
			get: ({ get }, self) => {
				self.count = get(countAtom)
			},
		})

		const result = read((get) => get(resultSelector).result)
		await expect(result).resolves.toBe(5)
	})

	it(`can read a held object containing a WeakMap`, () => {
		const { silo, countAtom, read } = fixture()
		const user = { id: `one` }
		const data = { counts: new WeakMap<typeof user, number>() }
		const countsSelector = silo.selector<typeof data>({
			key: `counts`,
			const: data,
			get: ({ get }, self) => {
				self.counts.set(user, get(countAtom))
			},
		})

		expect(read((get) => get(countsSelector).counts.get(user))).toBe(0)
	})

	it(`can call held object methods that access private fields`, () => {
		const { silo, countAtom, read } = fixture()
		class Counter {
			#count = 0

			public update(count: number): void {
				this.#count = count
			}

			public get count(): number {
				return this.#count
			}
		}
		const counterSelector = silo.selector<Counter>({
			key: `counter`,
			const: new Counter(),
			get: ({ get }, self) => {
				self.update(get(countAtom) + 1)
			},
		})

		expect(read((get) => get(counterSelector).count)).toBe(1)
	})

	it(`can call methods defined by a held Set subclass`, () => {
		const { silo, countAtom, read } = fixture()
		class Counts extends Set<number> {
			public replace(count: number): void {
				this.clear()
				this.add(count)
			}
		}
		const countsSelector = silo.selector<Counts>({
			key: `counts`,
			const: new Counts(),
			get: ({ get }, self) => {
				self.replace(get(countAtom))
			},
		})

		expect(read((get) => get(countsSelector).has(0))).toBe(true)
	})

	it(`retains the subscription API of a held UList`, () => {
		const { silo, countAtom, read } = fixture()
		const countsSelector = silo.selector<UList<number>>({
			key: `counts`,
			const: new UList<number>(),
			get: ({ get }, self) => {
				self.add(get(countAtom))
			},
		})

		const counts = read((get) => get(countsSelector))
		expect(counts.has(0)).toBe(true)
		expect(counts.subscribe).toBeTypeOf(`function`)
	})
})
