import { EventEmitter } from "node:events"

import type { Socket } from "@atom.io/realtime"
import { pullSelector, pullSelectorFamilyMember } from "@atom.io/realtime/client"
import { type ReadonlyPureSelectorOptions, Silo } from "atom.io"
import { vi } from "vitest"

function testSocket() {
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
	return { socket, events, emit }
}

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
				const { socket, events, emit } = testSocket()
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

test.each([
	{ name: `the same initial atom`, replaceRoot: false },
	{ name: `a different initial atom`, replaceRoot: true },
])(`tracks a recreated selector-family member with $name`, ({ replaceRoot }) => {
	vi.useFakeTimers()
	const silo = new Silo({
		name: `recreated-selector-pull`,
		lifespan: `ephemeral`,
		isProduction: false,
	})
	const { socket, events, emit } = testSocket()
	const pickSecond = silo.atomFamily<boolean, string>({
		key: `pickSecond`,
		default: false,
	})
	const first = silo.atom({ key: `first`, default: 1 })
	const alternate = silo.atom({ key: `alternate`, default: 2 })
	const second = silo.atom({ key: `second`, default: 3 })
	let initial = first
	const family = silo.selectorFamily<number, string>({
		key: `family`,
		get: (key) => {
			const root = initial
			return ({ get }) => get(get(pickSecond, key) ? second : root)
		},
	})
	const releaseOriginal = pullSelectorFamilyMember(
		silo.store,
		socket,
		family,
		`member`,
	)
	silo.disposeState(family, `member`)
	silo.disposeState(pickSecond, `member`)
	if (replaceRoot) initial = alternate
	const releaseReplacement = pullSelectorFamilyMember(
		silo.store,
		socket,
		family,
		`member`,
	)
	const branch = silo.findState(pickSecond, `member`)
	try {
		releaseOriginal()
		vi.runAllTimers()
		expect(events.listenerCount(`serve:${branch.key}`)).toBe(1)
		expect(events.listenerCount(`serve:${initial.key}`)).toBe(1)
		events.emit(`serve:${initial.key}`, 10)
		expect(silo.getState(family, `member`)).toBe(10)

		silo.setState(branch, true)
		expect(emit).toHaveBeenCalledWith(`sub:second`)
		events.emit(`serve:second`, 42)
		expect(silo.getState(family, `member`)).toBe(42)
		vi.runAllTimers()
		expect(events.listenerCount(`serve:${initial.key}`)).toBe(0)

		releaseReplacement()
		vi.runAllTimers()
		expect(events.listenerCount(`serve:${branch.key}`)).toBe(0)
		expect(events.listenerCount(`serve:second`)).toBe(0)
	} finally {
		releaseOriginal()
		releaseReplacement()
		vi.runAllTimers()
		vi.useRealTimers()
	}
})
