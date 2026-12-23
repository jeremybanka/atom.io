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

	it(`preserves aliased views and function properties without sharing writes`, () => {
		const { silo, countAtom } = fixture()
		const buffer = new ArrayBuffer(4)
		const data = {
			write: Object.assign((value: number) => value + 1, { count: 0 }),
			bytes: new Uint8Array(buffer, 1, 2),
			view: new DataView(buffer, 1, 2),
		}
		const bytesSelector = silo.selector<typeof data>({
			key: `bytes`,
			const: data,
			get: ({ get }, self) => {
				self.write.count = self.write(get(countAtom))
				self.bytes[1] = self.write.count
			},
		})
		const abortTransaction = silo.transaction<() => void>({
			key: `abort`,
			do: ({ get, set }) => {
				set(countAtom, 5)
				expect(get(bytesSelector).view.getUint8(1)).toBe(6)
				throw new Error(`abort`)
			},
		})

		expect(silo.runTransaction(abortTransaction)).toThrow(`abort`)
		expect(data.view.getUint8(1)).toBe(0)
		expect(data.write.count).toBe(0)
	})

	it(`isolates mutations and deletions of preexisting WeakMap entries`, () => {
		const { silo, countAtom } = fixture()
		const user = {}
		const original = { count: 0 }
		const data = { counts: new WeakMap([[user, original]]) }
		const countsSelector = silo.selector<typeof data>({
			key: `counts`,
			const: data,
			get: ({ get }, self) => {
				const entry = self.counts.get(user)!
				entry.count = get(countAtom)
				expect(self.counts.get(user)).toBe(entry)
			},
		})
		const abortTransaction = silo.transaction<() => void>({
			key: `abort`,
			do: ({ get, set }) => {
				set(countAtom, 5)
				const { counts } = get(countsSelector)
				expect(counts.get(user)?.count).toBe(5)
				expect(counts.delete(user)).toBe(true)
				expect(counts.has(user)).toBe(false)
				throw new Error(`abort`)
			},
		})

		expect(silo.runTransaction(abortTransaction)).toThrow(`abort`)
		expect(data.counts.get(user)).toBe(original)
		expect(original.count).toBe(0)
	})

	it(`identifies the selector if its held value cannot be isolated`, () => {
		const { silo, countAtom, read } = fixture()
		const data = { ref: new WeakRef({}), count: 0 }
		const resourceSelector = silo.selector<typeof data>({
			key: `resource`,
			const: data,
			get: ({ get }, self) => {
				self.count = get(countAtom)
			},
		})

		expect(() => read((get) => get(resourceSelector))).toThrow(`resource`)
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

	it(`reads cached private state without rerunning the constructor`, () => {
		const { silo, countAtom, read } = fixture()
		let constructions = 0
		class Counter {
			#count = 0
			public constructor() {
				constructions++
			}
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
				self.update(get(countAtom))
			},
		})

		silo.setState(countAtom, 7)
		expect(silo.getState(counterSelector).count).toBe(7)
		expect(read((get) => get(counterSelector).count)).toBe(7)
		expect(constructions).toBe(1)

		const abortTransaction = silo.transaction<() => void>({
			key: `abort`,
			do: ({ get, set }) => {
				set(countAtom, 8)
				get(counterSelector)
			},
		})
		let failure: unknown
		try {
			silo.runTransaction(abortTransaction)()
		} catch (error) {
			failure = error
		}
		expect(failure).toMatchObject({
			message: expect.stringContaining(`counter`),
			cause: expect.any(TypeError),
		})
		expect(silo.getState(countAtom)).toBe(7)
		expect(silo.getState(counterSelector).count).toBe(7)
	})

	it(`keeps defaults read through a class instance in the transaction until commit`, () => {
		const { silo } = fixture()
		let initializations = 0
		const idAtom = silo.atom<number>({
			key: `id`,
			default: () => ++initializations,
		})
		class Entry {
			public id = 0
		}
		const entry = new Entry()
		const entrySelector = silo.selector<Entry>({
			key: `entry`,
			const: entry,
			get: ({ get }, self) => {
				self.id = get(idAtom)
			},
		})
		const abortTransaction = silo.transaction<() => void>({
			key: `abort`,
			do: ({ get }) => {
				expect(get(entrySelector).id).toBe(1)
				throw new Error(`abort`)
			},
		})

		expect(silo.runTransaction(abortTransaction)).toThrow(`abort`)
		expect(entry.id).toBe(0)
		expect(silo.getState(idAtom)).toBe(2)
	})

	it(`preserves unrelated TypeErrors thrown by held getters`, () => {
		const { silo, read } = fixture()
		let calls = 0
		const invalid = new TypeError(`invalid input`)
		const invalidSelector = silo.selector<{ count: number }>({
			key: `invalid`,
			const: { count: 0 },
			get: () => {
				calls++
				throw invalid
			},
		})
		let failure: unknown
		try {
			read((get) => get(invalidSelector))
		} catch (error) {
			failure = error
		}
		expect(failure).toBe(invalid)
		expect(calls).toBe(1)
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

	it(`can construct a class stored on a held object`, () => {
		const { silo, countAtom, read } = fixture()
		class Entry {
			public count: number
			public constructor(count: number) {
				this.count = count
			}
		}
		const data = { Entry, count: 0 }
		const registrySelector = silo.selector<typeof data>({
			key: `registry`,
			const: data,
			get: ({ get }, self) => {
				self.count = get(countAtom)
			},
		})

		const entry = read((get) => new (get(registrySelector).Entry)(5))
		expect(entry).toBeInstanceOf(Entry)
		expect(entry.count).toBe(5)
	})

	it(`recognizes existing instances of a class stored on a held object`, () => {
		const { silo, countAtom, read } = fixture()
		class Entry {}
		const entry = new Entry()
		const data = { Entry, count: 0 }
		const registrySelector = silo.selector<typeof data>({
			key: `registry`,
			const: data,
			get: ({ get }, self) => {
				self.count = get(countAtom)
			},
		})

		expect(read((get) => entry instanceof get(registrySelector).Entry)).toBe(
			true,
		)
	})

	it(`finds a callback in a held Set by its original reference`, () => {
		const { silo, countAtom, read } = fixture()
		const callback = () => {}
		const data = { callbacks: new Set([callback]), count: 0 }
		const callbacksSelector = silo.selector<typeof data>({
			key: `callbacks`,
			const: data,
			get: ({ get }, self) => {
				self.count = get(countAtom)
			},
		})

		expect(read((get) => get(callbacksSelector).callbacks.has(callback))).toBe(
			true,
		)
	})

	it(`can call held object methods that use private methods`, () => {
		const { silo, countAtom, read } = fixture()
		class Counter {
			public count = 0

			public update(count: number): void {
				this.count = this.#increment(count)
			}

			#increment(count: number): number {
				return count + 1
			}
		}
		const counterSelector = silo.selector<Counter>({
			key: `counter`,
			const: new Counter(),
			get: ({ get }, self) => {
				self.update(get(countAtom))
			},
		})

		expect(read((get) => get(counterSelector).count)).toBe(1)
	})

	it(`shares a held AbortController with the transaction`, () => {
		const { silo, countAtom, read } = fixture()
		const data = { controller: new AbortController(), count: 0 }
		const requestSelector = silo.selector<typeof data>({
			key: `request`,
			const: data,
			get: ({ get }, self) => {
				self.count = get(countAtom)
			},
		})

		expect(read((get) => get(requestSelector).controller)).toBe(data.controller)
		expect(data.controller.signal.aborted).toBe(false)
	})

	it(`identifies the selector if a private method cannot run after a write`, () => {
		const { silo, countAtom } = fixture()
		class Counter {
			public count = 0
			public update(count: number): void {
				this.count = this.#increment(count)
			}
			#increment(count: number): number {
				return count + 1
			}
		}
		const counter = new Counter()
		const counterSelector = silo.selector<Counter>({
			key: `counter`,
			const: counter,
			get: ({ get }, self) => {
				self.update(get(countAtom))
			},
		})
		const writeTransaction = silo.transaction<() => void>({
			key: `write`,
			do: ({ get, set }) => {
				set(countAtom, 5)
				get(counterSelector)
			},
		})

		expect(silo.runTransaction(writeTransaction)).toThrow(
			`Cannot isolate held selector "counter"`,
		)
		expect(counter.count).toBe(0)
	})

	it(`rolls back changes to a held Date subclass and keeps its methods`, () => {
		const { silo, countAtom } = fixture()
		class Deadline extends Date {
			public label = { text: `original` }
			public postpone(milliseconds: number): void {
				this.setTime(this.getTime() + milliseconds)
				this.label.text = `postponed`
			}
		}
		const deadline = new Deadline(0)
		const deadlineSelector = silo.selector<Deadline>({
			key: `deadline`,
			const: deadline,
			get: ({ get }, self) => {
				self.postpone(get(countAtom))
			},
		})
		const abortTransaction = silo.transaction<() => void>({
			key: `abort`,
			do: ({ get, set }) => {
				set(countAtom, 5)
				expect(get(deadlineSelector).getTime()).toBe(5)
				expect(get(deadlineSelector).label.text).toBe(`postponed`)
				throw new Error(`abort`)
			},
		})

		expect(silo.runTransaction(abortTransaction)).toThrow(`abort`)
		expect(deadline.getTime()).toBe(0)
		expect(deadline.label.text).toBe(`original`)
	})

	it(`identifies the selector if a held EventTarget would lose its behavior`, () => {
		const { silo, countAtom, read } = fixture()
		const data = { target: new EventTarget(), count: 0 }
		const targetSelector = silo.selector<typeof data>({
			key: `target`,
			const: data,
			get: ({ get }, self) => {
				self.count = get(countAtom)
			},
		})

		expect(() => read((get) => get(targetSelector))).toThrow(
			`Cannot isolate held selector "target"`,
		)
	})
})
