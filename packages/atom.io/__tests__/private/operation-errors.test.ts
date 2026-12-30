import type { Loadable } from "atom.io"
import { Silo } from "atom.io"
import {
	closeOperation,
	JOIN_OP,
	openOperation,
	operateOnStore,
} from "atom.io/internal"
import { describe, expect, it, vi } from "vitest"

function fixture() {
	const silo = new Silo({
		name: `manual operations`,
		lifespan: `ephemeral`,
		isProduction: false,
	})
	for (const logger of silo.store.loggers) logger.logLevel = null
	const countAtom = silo.atom<number>({ key: `count`, default: 0 })
	return { silo, countAtom }
}

describe(`manually opened operations`, () => {
	it(`defers a resolved Future until the owner closes its operation`, async () => {
		const { silo, countAtom } = fixture()
		const pending = Promise.withResolvers<number>()
		const sourceAtom = silo.atom<Loadable<number>>({
			key: `source`,
			default: () => pending.promise,
		})
		const consume = vi.fn()
		silo.subscribe(sourceAtom, consume)
		const source = silo.getState(sourceAtom)

		openOperation(silo.store, countAtom)
		const owner = silo.store.operation
		pending.resolve(1)
		await source
		expect(silo.store.operation).toBe(owner)
		expect(silo.getState(sourceAtom)).toBe(source)
		expect(consume).not.toHaveBeenCalled()

		closeOperation(silo.store)
		expect(silo.store.operation.open).toBe(false)
		expect(silo.store.on.operationClose.subscribers.size).toBe(0)
		expect(silo.getState(sourceAtom)).toBe(1)
		expect(consume).toHaveBeenCalledExactlyOnceWith({
			oldValue: source,
			newValue: 1,
		})
	})

	it(`updates conditional subscriptions without an error buffer`, () => {
		const { silo, countAtom } = fixture()
		const enabledAtom = silo.atom<boolean>({ key: `enabled`, default: false })
		const selectedSelector = silo.selector<number>({
			key: `selected`,
			get: ({ get }) => (get(enabledAtom) ? get(countAtom) : -1),
		})
		const consume = vi.fn()
		silo.subscribe(selectedSelector, consume)

		openOperation(silo.store, enabledAtom)
		operateOnStore(JOIN_OP, silo.store, enabledAtom, true)
		expect(silo.store.operation.open).toBe(true)
		expect(consume).toHaveBeenCalledExactlyOnceWith({
			oldValue: -1,
			newValue: 0,
		})
		closeOperation(silo.store)
		silo.setState(countAtom, 1)
		expect(consume).toHaveBeenLastCalledWith({ oldValue: 0, newValue: 1 })
	})

	it(`propagates a pending selector failure directly to an unbuffered owner`, () => {
		const { silo, countAtom } = fixture()
		const pending = Promise.withResolvers<number>()
		const failure = new Error(`pending`)
		const pendingSelector = silo.selector<Loadable<number>>({
			key: `pending`,
			get: ({ get }) => {
				const count = get(countAtom)
				if (count === 1) throw failure
				return count === 0 ? pending.promise : count
			},
		})
		expect(silo.getState(pendingSelector)).toBeInstanceOf(Promise)
		openOperation(silo.store, countAtom)
		expect(() => {
			operateOnStore(JOIN_OP, silo.store, countAtom, 1)
		}).toThrow(failure)
		expect(silo.store.operation.open).toBe(true)
		closeOperation(silo.store)
		silo.setState(countAtom, 2)
		expect(silo.getState(pendingSelector)).toBe(2)
	})
})
