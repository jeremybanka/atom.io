import { Silo } from "atom.io"
import {
	closeOperation,
	JOIN_OP,
	openOperation,
	operateOnStore,
} from "atom.io/internal"
import { expect, it, vi } from "vitest"

it.each([false, true])(
	`publishes joined selector writes once at operation close (throwing setter %s)`,
	(fail) => {
		const silo = new Silo({
			name: `joined`,
			lifespan: `ephemeral`,
			isProduction: false,
		})
		for (const logger of silo.store.loggers) logger.logLevel = null
		const countAtom = silo.atom<number>({ key: `count`, default: 0 })
		const failure = new Error(`setter`)
		const proxySelector = silo.selector<number>({
			key: `proxy`,
			get: ({ get }) => get(countAtom),
			set: ({ set }, value) => {
				set(countAtom, value)
				if (fail) throw failure
			},
		})
		const doubledSelector = silo.selector<number>({
			key: `doubled`,
			get: ({ get }) => get(proxySelector) * 2,
		})
		const direct = vi.fn(),
			downstream = vi.fn()
		silo.subscribe(proxySelector, direct)
		silo.subscribe(doubledSelector, downstream)
		openOperation(silo.store, proxySelector)
		const update = () => {
			operateOnStore(JOIN_OP, silo.store, proxySelector, 5)
		}
		if (fail) expect(update).toThrow(failure)
		else update()
		expect(silo.store.operation.open).toBe(true)
		closeOperation(silo.store)
		expect(direct).toHaveBeenCalledExactlyOnceWith({ oldValue: 0, newValue: 5 })
		expect(downstream).toHaveBeenCalledExactlyOnceWith({
			oldValue: 0,
			newValue: 10,
		})
	},
)
