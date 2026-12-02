import { EventEmitter } from "node:events"

import type { Socket } from "@atom.io/realtime"
import { pullSelector, pullSelectorFamilyMember } from "@atom.io/realtime/client"
import { type ReadonlyPureSelectorOptions, Silo } from "atom.io"
import { vi } from "vitest"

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
				const pickSecond = silo.atom({ key: `pickSecond`, default: false })
				const first = silo.atom({ key: `first`, default: 1 })
				const second = silo.atom({ key: `second`, default: 2 })
				const get: ReadonlyPureSelectorOptions<number>[`get`] = ({ get }) =>
					get(get(pickSecond) ? second : first)
				const family = silo.selectorFamily<number, string>({
					key: `family`,
					get: () => get,
				})
				const selected =
					kind === `selector`
						? silo.selector({ key: `selector`, get })
						: silo.findState(family, `member`)
				const pull = () =>
					kind === `selector`
						? pullSelector(silo.store, socket, selected)
						: pullSelectorFamilyMember(silo.store, socket, family, `member`)
				const releases = [pull(), pull()] as const
				const [release, releaseRemaining] =
					releasedIndex === 0 ? releases : [releases[1], releases[0]]
				try {
					expect(emit.mock.calls).toEqual([[`sub:pickSecond`], [`sub:first`]])
					release()
					release()
					vi.runAllTimers()
					expect(emit.mock.calls).toEqual([[`sub:pickSecond`], [`sub:first`]])

					silo.setState(pickSecond, true)
					expect(emit).toHaveBeenCalledWith(`sub:second`)
					events.emit(`serve:second`, 42)
					expect(silo.getState(selected)).toBe(42)
					vi.runAllTimers()
					expect(emit).toHaveBeenCalledWith(`unsub:first`)
					expect(events.listenerCount(`serve:first`)).toBe(0)

					emit.mockClear()
					releaseRemaining()
					silo.setState(pickSecond, false)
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
