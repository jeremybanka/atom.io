import { SUBSCRIPTION_COALESCE_MS } from "@atom.io/realtime/client"
import { usePullAtom, usePush } from "@atom.io/realtime/spa"
import { DeterministicSocket } from "@atom.io/realtime/testing/headless"
import { hydrate, render } from "@atom.io/spa"
import { renderToString } from "@atom.io/spa/server"
import { Silo } from "atom.io"

const socketForTest = () =>
	new DeterministicSocket({ id: `client`, role: `client`, session: `test` })

afterEach(() => vi.useRealTimers())

test(`hydrated consumers share a subscription in their selected store`, () => {
	vi.useFakeTimers()
	const silo = new Silo({
		name: `spa`,
		lifespan: `ephemeral`,
		isProduction: false,
	})
	const countAtom = silo.atom<number>({ default: 1, key: `count` })
	silo.setState(countAtom, 7)
	const socket = socketForTest()
	const emitted = vi.fn()
	socket.onAnyOutgoing(emitted)
	const setup = () => usePullAtom(socket, countAtom)
	const host = document.createElement(`div`)
	host.innerHTML = renderToString(setup, { store: silo.store })
	expect(host.textContent).toBe(`7`)
	expect(emitted).not.toHaveBeenCalled()
	const first = hydrate(setup, host, { store: silo.store })
	const other = document.createElement(`div`)
	const second = render(setup, other, { store: silo.store })
	expect(emitted.mock.calls).toEqual([[`sub:count`]])
	first.dispose()
	vi.advanceTimersByTime(SUBSCRIPTION_COALESCE_MS)
	socket.receive(`serve:count`, [11])
	second.flush()
	expect(other.textContent).toBe(`11`)
	expect(silo.getState(countAtom)).toBe(11)
	second.dispose()
	vi.advanceTimersByTime(SUBSCRIPTION_COALESCE_MS)
	expect(emitted.mock.calls).toEqual([[`sub:count`], [`unsub:count`]])
	socket.receive(`serve:count`, [12])
	expect(silo.getState(countAtom)).toBe(11)
})

test(`push checks the current lease and stops accepting writes on disposal`, () => {
	vi.useFakeTimers()
	const socket = socketForTest()
	const emitted = vi.fn()
	socket.onAnyOutgoing(emitted)
	const silo = new Silo({
		name: `writer`,
		lifespan: `ephemeral`,
		isProduction: false,
	})
	const countAtom = silo.atom<number>({ default: 1, key: `count` })
	const host = document.createElement(`div`)
	let push!: ReturnType<typeof usePush<number>>[`push`]
	const root = render(
		() => {
			const controls = usePush(socket, countAtom)
			push = controls.push
			return () => controls.lease().state
		},
		host,
		{ store: silo.store },
	)
	expect(emitted).toHaveBeenCalledWith(`claim:count`)
	expect(push(100)).toBe(false)
	const lease = {
		state: `owned`,
		leaseId: `lease`,
		generation: 1,
		expiresAt: 1000,
		renewAfterMs: 500,
	}
	socket.receive(`lease-status:count`, [lease])
	root.flush()
	expect(host.textContent).toBe(`owned`)
	expect(push((value) => value + 1)).toBe(true)
	expect(emitted).toHaveBeenCalledWith(`pub:count`, {
		generation: 1,
		leaseId: `lease`,
		sequence: 1,
		value: 2,
	})
	socket.receive(`disconnect`, [])
	expect(push(100)).toBe(false)
	socket.receive(`lease-status:count`, [lease])
	root.dispose()
	expect(push(100)).toBe(false)
	vi.advanceTimersByTime(SUBSCRIPTION_COALESCE_MS)
	expect(emitted).toHaveBeenCalledWith(`unclaim:count`, {
		generation: 1,
		leaseId: `lease`,
	})
	expect(silo.getState(countAtom)).toBe(2)
})
