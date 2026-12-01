import { StoreProvider } from "@atom.io/react"
import {
	createRigidStateClient,
	mySocketKeyAtom,
} from "@atom.io/realtime/client"
import {
	RealtimeContext,
	RealtimeProvider,
	type RealtimeServiceKey,
	usePush,
	usePushStatus,
	useRealtimeService,
	useRigidState,
} from "@atom.io/realtime/react"
import { DeterministicSocket } from "@atom.io/realtime/testing/headless"
import { act, cleanup, render } from "@testing-library/react"
import * as AtomIO from "atom.io"
import { IMPLICIT } from "atom.io/internal"
import { useId } from "react"
import { renderToString } from "react-dom/server"
import type { Socket } from "socket.io-client"
import { vi } from "vitest"
import { z } from "zod"

import { createSubscriber } from "../../src/client/create-subscriber.ts"

function setNodeEnv(value: `development` | `production`) {
	// @ts-expect-error – test override
	globalThis.env = { NODE_ENV: value }
}

describe(`useRealtimeService`, () => {
	beforeEach(() => {
		cleanup()
	})

	const fakeSocket = {} as unknown as Socket

	const services = new Map<
		RealtimeServiceKey,
		{ consumerCount: number; dispose: () => void }
	>()

	const setupService = vi.fn((_id: string) => () => {})

	function ServiceConsumer() {
		const userId = useId()
		useRealtimeService(`a`, () => setupService(userId))

		return <div data-testid="mounted" />
	}

	test(`refcounting`, () => {
		setNodeEnv(`development`)

		render(
			<RealtimeContext.Provider value={{ socket: fakeSocket, services }}>
				<ServiceConsumer />
				<ServiceConsumer />
			</RealtimeContext.Provider>,
			{
				reactStrictMode: true,
			},
		)
		expect(setupService).toHaveBeenCalledTimes(1)
	})
})

describe(`RealtimeProvider`, () => {
	beforeEach(() => {
		cleanup()
	})

	function fakeRealtimeSocket(id: string) {
		const listeners = new Map<string, Set<(...args: never[]) => void>>()
		return {
			id,
			on: vi.fn((event: string, listener: (...args: never[]) => void) => {
				let eventListeners = listeners.get(event)
				if (!eventListeners) {
					eventListeners = new Set()
					listeners.set(event, eventListeners)
				}
				eventListeners.add(listener)
			}),
			off: vi.fn((event: string, listener: (...args: never[]) => void) => {
				listeners.get(event)?.delete(listener)
			}),
			listeners,
		} as unknown as Socket & {
			listeners: Map<string, Set<(...args: never[]) => void>>
		}
	}

	it(`cleans up listeners in Strict Mode and when replacing sockets`, () => {
		setNodeEnv(`development`)
		const silo = new AtomIO.Silo(
			{
				name: `realtime-provider-test`,
				lifespan: `ephemeral`,
				isProduction: false,
			},
			IMPLICIT.STORE,
		)
		const first = fakeRealtimeSocket(`first`)
		const second = fakeRealtimeSocket(`second`)
		silo.getState(mySocketKeyAtom)
		const { rerender, unmount } = render(
			<StoreProvider store={silo.store}>
				<RealtimeProvider socket={first}>child</RealtimeProvider>
			</StoreProvider>,
			{ reactStrictMode: true },
		)

		expect(first.listeners.get(`connect`)?.size).toBe(1)
		expect(first.listeners.get(`disconnect`)?.size).toBe(1)
		rerender(
			<StoreProvider store={silo.store}>
				<RealtimeProvider socket={second}>child</RealtimeProvider>
			</StoreProvider>,
		)
		expect(first.listeners.get(`connect`)?.size ?? 0).toBe(0)
		expect(first.listeners.get(`disconnect`)?.size ?? 0).toBe(0)
		expect(second.listeners.get(`connect`)?.size).toBe(1)
		expect(second.listeners.get(`disconnect`)?.size).toBe(1)

		unmount()
		expect(second.listeners.get(`connect`)?.size ?? 0).toBe(0)
		expect(second.listeners.get(`disconnect`)?.size ?? 0).toBe(0)
	})
})

test(`a React provider can claim and observe a lease in a bare Silo`, () => {
	setNodeEnv(`production`)
	const silo = new AtomIO.Silo({
		name: `writer`,
		lifespan: `ephemeral`,
		isProduction: false,
	})
	const countAtom = silo.atom<number>({ key: `count`, default: 0 })
	const socket = new DeterministicSocket({
		id: `client`,
		role: `client`,
		session: `test`,
	})
	function Writer() {
		const status = usePushStatus(countAtom)
		const push = usePush(countAtom)
		return (
			<output>
				{status.state}:{String(push !== null)}
			</output>
		)
	}
	const view = render(
		<StoreProvider store={silo.store}>
			<RealtimeProvider socket={socket}>
				<Writer />
			</RealtimeProvider>
		</StoreProvider>,
	)
	expect(view.container.textContent).toBe(`idle:false`)
	act(() => {
		socket.receive(`claim-result:count`, [true])
	})
	expect(view.container.textContent).toBe(`idle:true`)
	expect(silo.getState(mySocketKeyAtom)).toBe(`socket::client`)
	view.unmount()
})

describe(`createSubscriber`, () => {
	it(`does not reopen an unreferenced subscription during coalesced cleanup`, async () => {
		const listeners = new Map<string, Set<() => void>>()
		const socket = {
			id: `first`,
			on: (event: string, listener: () => void) => {
				let eventListeners = listeners.get(event)
				if (!eventListeners) {
					eventListeners = new Set()
					listeners.set(event, eventListeners)
				}
				eventListeners.add(listener)
			},
			off: (event: string, listener: () => void) => {
				listeners.get(event)?.delete(listener)
			},
		} as unknown as Socket
		const close = vi.fn()
		const open = vi.fn(() => close)
		const unsubscribe = createSubscriber(socket, `state`, open)

		unsubscribe()
		socket.id = `second`
		for (const listener of listeners.get(`connect`) ?? []) listener()

		expect(open).toHaveBeenCalledTimes(1)
		await new Promise((resolve) => setTimeout(resolve, 60))
		expect(close).toHaveBeenCalledTimes(1)
		expect(listeners.get(`connect`)?.size ?? 0).toBe(0)
	})
})

test(`useRigidState reads the server snapshot and observes its caller-owned controller`, () => {
	const silo = new AtomIO.Silo({
		name: `rigid-view`,
		lifespan: `ephemeral`,
		isProduction: false,
	})
	const socket = new DeterministicSocket({
		id: `client`,
		role: `client`,
		session: `view`,
	})
	const client = createRigidStateClient({
		socket,
		store: silo.store,
		schema: z.number(),
		token: silo.atom<number>({ key: `value`, default: 1 }),
	})
	const View = () => <span>{useRigidState(client).status}</span>
	try {
		expect(renderToString(<View />)).toContain(`hydrating`)
		const view = render(<View />)
		act(() => {
			socket.receive(`disconnect`, [])
		})
		expect(view.container.textContent).toBe(`disconnected`)
		view.unmount()
		act(() => {
			socket.receive(`connect`, [])
		})
		expect(client.state.status).toBe(`hydrating`)
	} finally {
		client.dispose()
	}
})
