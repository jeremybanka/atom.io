import {
	preparePushStore,
	pullAtom,
	pushState,
	SUBSCRIPTION_COALESCE_MS,
} from "@atom.io/realtime/client"
import {
	type PushControls,
	usePullAtom,
	usePush,
	useRealtimeService,
} from "@atom.io/realtime/spa"
import { DeterministicSocket } from "@atom.io/realtime/testing/headless"
import { hydrate, render, Root, useGetter } from "@atom.io/spa"
import astroClient from "@atom.io/spa/astro-client"
import { createRenderer } from "@atom.io/spa/astro-server"
import { jsx } from "@atom.io/spa/jsx-runtime"
import { renderToString } from "@atom.io/spa/server"
import { atom, Silo } from "atom.io"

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
			return () => controls.getLease().state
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

const makeSilo = (name: string) =>
	new Silo({ name, lifespan: `ephemeral`, isProduction: false })

test(`a mounted null socket leaves services idle and writes disabled`, () => {
	const silo = makeSilo(`offline`)
	const countAtom = silo.atom<number>({ key: `count`, default: 4 })
	const host = document.createElement(`div`)
	const start = vi.fn(() => vi.fn())
	let controls!: PushControls<number>
	const root = render(
		() => {
			useRealtimeService(null, start)
			controls = usePush(null, countAtom)
			return usePullAtom(null, countAtom)
		},
		host,
		{ store: silo.store },
	)
	expect(start).not.toHaveBeenCalled()
	expect(controls.getOwnsLease()).toBe(false)
	expect(controls.push(2)).toBe(false)
	expect(host.textContent).toBe(`4`)
	root.dispose()
})

test(`a keyed root follows late and replacement sessions and retires previous controls`, () => {
	vi.useFakeTimers()
	const shell = makeSilo(`shell`)
	const sessionAtom = shell.atom<number>({ key: `session`, default: -1 })
	const sessionCountAtom = atom<number>({ key: `sessionCount`, default: 0 })
	const sessions = [makeSilo(`first`), makeSilo(`second`)].map((silo) => {
		silo.install([sessionCountAtom])
		const socket = socketForTest()
		const emitted = vi.fn()
		socket.onAnyOutgoing(emitted)
		return { silo, socket, emitted }
	})
	const host = document.createElement(`div`)
	let controls!: PushControls<number>
	const Counter = ({ socket }: { socket: DeterministicSocket }) => {
		controls = usePush(socket, sessionCountAtom)
		const getCount = usePullAtom(socket, sessionCountAtom)
		return () => `${getCount()}:${controls.getOwnsLease()}`
	}
	const root = render(
		() => {
			const getSession = useGetter(sessionAtom)
			return () => {
				const key = getSession()
				const session = sessions[key]
				return (
					session &&
					jsx(
						Root,
						{
							store: session.silo.store,
							children: jsx(Counter, { socket: session.socket }),
						},
						key,
					)
				)
			}
		},
		host,
		{ store: shell.store },
	)
	expect(host.textContent).toBe(``)
	shell.setState(sessionAtom, 0)
	root.flush()
	const [first, second] = sessions
	first.socket.receive(`claim-result:sessionCount`, [true])
	root.flush()
	expect(host.textContent).toBe(`0:true`)
	expect(controls.getLease().state).toBe(`idle`)
	expect(controls.push(23)).toBe(true)
	const firstControls = controls
	shell.setState(sessionAtom, 1)
	root.flush()
	expect(firstControls.push(24)).toBe(false)
	expect(controls.push(25)).toBe(false)
	first.socket.receive(`serve:sessionCount`, [31])
	second.socket.receive(`serve:sessionCount`, [7])
	root.flush()
	expect(host.textContent).toBe(`7:false`)
	shell.setState(sessionAtom, -1)
	root.flush()
	vi.advanceTimersByTime(SUBSCRIPTION_COALESCE_MS)
	for (const { emitted } of sessions) {
		expect(emitted).toHaveBeenCalledWith(`unsub:sessionCount`)
		expect(emitted).toHaveBeenCalledWith(`unclaim:sessionCount`)
	}
	root.dispose()
})

test(`one socket cannot silently reuse a rigid subscription from another store`, () => {
	vi.useFakeTimers()
	const first = makeSilo(`first`)
	const second = makeSilo(`second`)
	const countAtom = first.atom<number>({ key: `count`, default: 0 })
	second.install([countAtom], first.store)
	const socket = socketForTest()
	const stopPull = pullAtom(first.store, socket, countAtom)
	const stopPush = pushState(first.store, socket, countAtom)
	expect(() => pullAtom(second.store, socket, countAtom)).toThrow(
		/another store/,
	)
	expect(() => pushState(second.store, socket, countAtom)).toThrow(
		/another store/,
	)
	socket.receive(`claim-result:count`, [true])
	preparePushStore(first.store)
	const published = vi.fn()
	socket.onAnyOutgoing(published)
	first.setState(countAtom, 6)
	expect(published).toHaveBeenCalledWith(`pub:count`, 6)
	stopPush()
	stopPull()
	vi.advanceTimersByTime(SUBSCRIPTION_COALESCE_MS)
})

test(`Astro preflights recorded lease reads in a freshly prepared custom store`, async () => {
	const islandCountAtom = atom<number>({ key: `islandCount`, default: 0 })
	const socket = socketForTest()
	const emitted = vi.fn()
	socket.onAnyOutgoing(emitted)
	const Island = () => {
		const { getLease, getOwnsLease } = usePush(socket, islandCountAtom)
		return () => `${getLease().state}:${getOwnsLease()}`
	}
	Island.createStore = () => {
		const silo = makeSilo(`island`)
		silo.install([islandCountAtom])
		return silo.store
	}
	Island.prepareStore = preparePushStore
	const markup = await createRenderer(true).renderToStaticMarkup.call(
		{} as any,
		Island,
		{},
		{},
	)
	const host = document.createElement(`div`)
	host.innerHTML = markup.html
	const reads = markup.attrs?.[`data-spa-reads`]
	expect(reads).toContain(`realtimeLease`)
	expect(reads).toContain(`mutex`)
	host.setAttribute(`data-spa-reads`, String(reads))
	expect(emitted).not.toHaveBeenCalled()
	const text = host.firstChild?.nextSibling
	await astroClient(host)(Island, {}, {}, { client: `load` })
	expect(host.firstChild?.nextSibling).toBe(text)
	expect(host.textContent).toBe(`idle:false`)
	expect(emitted).toHaveBeenCalledWith(`claim:islandCount`)
	host.dispatchEvent(new Event(`astro:unmount`))
})
