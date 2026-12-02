import type { Socket } from "@atom.io/realtime"
import {
	createSubscriber,
	getSubMap,
	observeSocketWindDown,
} from "@atom.io/realtime/client"
import {
	createDeterministicTransport,
	VirtualClock,
} from "@atom.io/realtime/testing/headless"

describe(`createSubscriber clock injection`, () => {
	test(`coalesces unsubscribe and resubscribe under virtual time`, () => {
		const clock = new VirtualClock()
		const network = createDeterministicTransport({ clock })
		const socket: Socket = network.createDuplex(
			{ id: `client`, role: `client` },
			{ id: `server`, role: `server` },
		).left
		let opens = 0
		let closes = 0
		const open = () => {
			opens++
			return () => {
				closes++
			}
		}

		const releaseFirst = createSubscriber(socket, `document`, open, { clock })
		releaseFirst()
		expect(clock.pending()).toMatchObject([
			{ dueAt: 50, label: `subscription:document` },
		])
		clock.advance(49)
		const releaseSecond = createSubscriber(socket, `document`, open, { clock })
		expect(opens).toBe(1)
		expect(clock.pending()).toEqual([])

		releaseSecond()
		clock.advance(50)
		expect(closes).toBe(1)
	})

	test(`resolves an observed wind-down when resubscription cancels it`, async () => {
		const clock = new VirtualClock()
		const socket: Socket = createDeterministicTransport({ clock }).createDuplex(
			{ id: `client`, role: `client` },
			{ id: `server`, role: `server` },
		).left
		const open = () => () => {}

		const releaseFirst = createSubscriber(socket, `document`, open, { clock })
		releaseFirst()
		const windDown = observeSocketWindDown(socket)
		const releaseSecond = createSubscriber(socket, `document`, open, { clock })

		await expect(windDown).resolves.toEqual([`document`])
		releaseSecond()
		clock.runUntilIdle()
	})

	test(`keeps release idempotent and rejects active timing changes`, () => {
		const clock = new VirtualClock()
		const otherClock = new VirtualClock()
		const socket: Socket = createDeterministicTransport({ clock }).createDuplex(
			{ id: `client`, role: `client` },
			{ id: `server`, role: `server` },
		).left
		let closes = 0
		const release = createSubscriber(
			socket,
			`document`,
			() => () => {
				closes++
			},
			{ clock, coalesceMs: 25 },
		)

		expect(() =>
			createSubscriber(socket, `document`, () => () => {}, {
				clock: otherClock,
				coalesceMs: 25,
			}),
		).toThrow(`cannot change its clock or coalescing delay while active`)
		expect(() =>
			createSubscriber(socket, `document`, () => () => {}, {
				clock,
				coalesceMs: 50,
			}),
		).toThrow(`cannot change its clock or coalescing delay while active`)

		release()
		release()
		clock.advance(25)
		expect(closes).toBe(1)
	})

	test(`settles wind-down and clears bookkeeping when close throws`, async () => {
		const clock = new VirtualClock()
		const socket: Socket = createDeterministicTransport({ clock }).createDuplex(
			{ id: `client`, role: `client` },
			{ id: `server`, role: `server` },
		).left
		const release = createSubscriber(
			socket,
			`document`,
			() => () => {
				throw new Error(`close failed`)
			},
			{ clock },
		)

		release()
		const windDown = observeSocketWindDown(socket)
		expect(() => clock.advance(50)).toThrow(`close failed`)

		await expect(windDown).resolves.toEqual([`document`])
		expect(getSubMap(socket).has(`document`)).toBe(false)
	})
})

test(`fences old status updates, restores after a grace-period reconnect, and releases observers`, () => {
	const clock = new VirtualClock()
	const socket = createDeterministicTransport({ clock }).createDuplex(
		{ id: `first`, role: `client` },
		{ id: `server`, role: `server` },
	).left
	const close = vi.fn()
	const open = vi.fn(
		(_key: string, report: (status: `active` | `rejected`) => void) => {
			report(`active`)
			return close
		},
	)
	const first = createSubscriber(socket, `room`, open, { clock })
	const second = createSubscriber(socket, `room`, open, { clock })
	const changed = vi.fn()
	second.observe(changed)
	expect(second.status).toBe(`active`)
	open.mock.calls[0][1](`rejected`)
	expect(changed).toHaveBeenCalledWith(`rejected`)
	socket.receive(`disconnect`, [])
	expect(first.status).toBe(`disconnected`)
	first()
	second()
	Object.defineProperty(socket, `id`, { value: `other` })
	socket.receive(`connect`, [])
	expect(open).toHaveBeenCalledTimes(1)
	const next = createSubscriber(socket, `room`, open, { clock })
	expect(open).toHaveBeenCalledTimes(2)
	open.mock.calls[0][1](`rejected`)
	expect(next.status).toBe(`active`)
	expect(first.status).toBe(`released`)
	next()
	clock.runUntilIdle()
	expect(close).toHaveBeenCalledTimes(2)
})

test(`rolls back bookkeeping when opening a subscription throws`, () => {
	const clock = new VirtualClock()
	const socket = createDeterministicTransport({ clock }).createDuplex(
		{ id: `first`, role: `client` },
		{ id: `server`, role: `server` },
	).left
	expect(() =>
		createSubscriber(socket, `x`, () => {
			throw new Error(`open`)
		}),
	).toThrow(`open`)
	expect(getSubMap(socket).size).toBe(0)
})

test(`a late first connection uses its buffered subscription, and independent observers can unsubscribe`, () => {
	const clock = new VirtualClock()
	const socket = createDeterministicTransport({ clock }).createDuplex(
		{ id: `a`, role: `client` },
		{ id: `b`, role: `server` },
	).left
	Object.defineProperty(socket, `id`, { value: undefined, configurable: true })
	const open = vi.fn((_key: string, report: (status: `active`) => void) => {
		report(`active`)
		return () => {}
	})
	const handle = createSubscriber(socket, `buffered`, open, { clock })
	expect(handle.status).toBe(`disconnected`)
	const change = vi.fn()
	handle.observe(() => {
		throw new Error(`observer unavailable`)
	})
	const detach = handle.observe(change)
	Object.defineProperty(socket, `id`, { value: `first` })
	socket.receive(`connect`, [])
	expect(change).toHaveBeenCalledWith(`active`)
	expect(open).toHaveBeenCalledTimes(1)
	detach()
	socket.receive(`disconnect`, [])
	expect(change).toHaveBeenCalledTimes(1)
	handle()
	handle.observe(change)()
	clock.runUntilIdle()
})

test(`rejected reconnects release cleanly and a new subscription can start during cleanup`, () => {
	const clock = new VirtualClock()
	const socket = createDeterministicTransport({ clock }).createDuplex(
		{ id: `a`, role: `client` },
		{ id: `b`, role: `server` },
	).left
	let attempts = 0
	const sub = createSubscriber(
		socket,
		`recover`,
		() => {
			if (++attempts === 2) throw new Error(`route unavailable`)
			return () => {}
		},
		{ clock, coalesceMs: 0 },
	)
	socket.receive(`disconnect`, [])
	socket.receive(`connect`, [])
	expect(sub.status).toBe(`rejected`)
	const second = createSubscriber(socket, `recover`, () => () => {}, {
		clock,
		coalesceMs: 0,
	})
	expect(attempts).toBe(3)
	expect(second.status).toBe(`subscribing`)
	second()
	sub()
	let release: (() => void) | undefined
	const other = createSubscriber(
		socket,
		`recover`,
		() => () => {
			release = createSubscriber(socket, `recover`, () => () => {}, { clock })
		},
		{ clock, coalesceMs: 0 },
	)
	other()
	expect(getSubMap(socket).get(`recover`)?.refcount).toBe(1)
	release?.()
	clock.runUntilIdle()
	expect(getSubMap(socket).size).toBe(0)
})

test(`a failing per-consumer release still closes the shared subscription`, () => {
	const clock = new VirtualClock()
	const socket = createDeterministicTransport({ clock }).createDuplex(
		{ id: `a`, role: `client` },
		{ id: `b`, role: `server` },
	).left
	const close = vi.fn()
	const release = createSubscriber(socket, `resource`, () => close, {
		clock,
		waitForConnection: true,
		onRelease() {
			throw new Error(`consumer cleanup failed`)
		},
	})
	expect(() =>
		createSubscriber(socket, `resource`, () => close, { clock }),
	).toThrow(`connection policy`)
	expect(release).toThrow(`consumer cleanup failed`)
	expect(release.status).toBe(`released`)
	clock.runUntilIdle()
	expect(close).toHaveBeenCalledOnce()
	expect(getSubMap(socket).size).toBe(0)
})

test(`synchronous observer release fences opening and skips detached observers`, () => {
	const clock = new VirtualClock()
	const socket = createDeterministicTransport({ clock }).createDuplex(
		{ id: `a`, role: `client` },
		{ id: `b`, role: `server` },
	).left
	Object.defineProperties(socket, {
		buffersDisconnectedEmits: { value: false },
		id: { value: undefined, configurable: true },
	})
	const close = vi.fn()
	const open = vi.fn(() => close)
	const handle = createSubscriber(socket, `room`, open, {
		clock,
		coalesceMs: 0,
	})
	handle.observe(() => {
		handle()
	})
	const releasedObserver = vi.fn()
	handle.observe(releasedObserver)
	Object.defineProperty(socket, `id`, { value: `first` })
	socket.receive(`connect`, [])
	expect(open).not.toHaveBeenCalled()
	expect(releasedObserver).not.toHaveBeenCalled()
	expect(getSubMap(socket).size).toBe(0)

	Object.defineProperty(socket, `id`, { value: undefined })
	const synchronous = createSubscriber(
		socket,
		`room`,
		(_key, report) => {
			report(`active`)
			return close
		},
		{ clock, coalesceMs: 0, waitForConnection: true },
	)
	synchronous.observe((status) => {
		if (status === `active`) synchronous()
	})
	Object.defineProperty(socket, `id`, { value: `second` })
	socket.receive(`connect`, [])
	expect(close).toHaveBeenCalledOnce()
	expect(getSubMap(socket).size).toBe(0)
})
