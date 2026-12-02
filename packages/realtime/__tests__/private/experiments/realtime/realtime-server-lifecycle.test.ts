import * as http from "node:http"

import {
	createRealtimeSessionRegistry,
	type RoomKey,
	type UserKey,
	usersInRooms,
} from "@atom.io/realtime"
import {
	onlineUsersAtom,
	realtime,
	socketKeysAtom,
	usersOfSockets,
} from "@atom.io/realtime/server"
import { Silo } from "atom.io"
import type { Json } from "atom.io/foundations/json"
import {
	editRelationsInStore,
	findRelationsInStore,
	getFromStore,
	IMPLICIT,
	subscribeToState,
} from "atom.io/internal"
import { Server } from "socket.io"
import { io, type Socket } from "socket.io-client"

const userKey = `user::same-identity` as UserKey
const roomKey = `room::persistent-membership` as RoomKey

const connect = (
	port: number,
	auth: Record<string, unknown> = { username: userKey },
): Promise<Socket> =>
	new Promise((resolve, reject) => {
		const socket = io(`http://localhost:${port}`, {
			auth,
			forceNew: true,
		})
		socket.once(`connect`, () => {
			resolve(socket)
		})
		socket.once(`connect_error`, (error) => {
			socket.close()
			reject(error)
		})
	})

const disconnect = (socket: Socket): Promise<void> =>
	new Promise((resolve) => {
		socket.once(`disconnect`, () => {
			resolve()
		})
		socket.disconnect()
	})

const setup = (
	onConnect: Parameters<typeof realtime>[2] = () => () => {},
	auth: Parameters<typeof realtime>[1] = (handshake) =>
		handshake.auth[`username`] as UserKey,
	options?: Parameters<typeof realtime>[4],
) => {
	const silo = new Silo(
		{
			name: `realtime-server-lifecycle`,
			lifespan: `ephemeral`,
			isProduction: false,
		},
		IMPLICIT.STORE,
	)
	const httpServer = http.createServer()
	const ioServer = new Server(httpServer)
	const dispose = realtime(ioServer, auth, onConnect, silo.store, options)
	httpServer.listen()
	const address = httpServer.address()
	if (address === null || typeof address === `string`) throw new Error(`No port`)
	return { silo, port: address.port, dispose }
}

describe(`realtime server lifecycle`, () => {
	test(`rejects invalid service policy before installing connection listeners`, () => {
		const socketServer = new Server()
		expect(() =>
			realtime(
				socketServer,
				() => userKey,
				() => () => {},
				IMPLICIT.STORE,
				{
					policy: {
						events: { invalid: { traffic: `persistent`, maxPayloadBytes: 0 } },
					},
				},
			),
		).toThrow(/event limits/)
		expect(socketServer.listeners(`connection`)).toEqual([])
	})
	test(`keeps an identity online until its final socket disconnects`, async () => {
		const { silo, port, dispose } = setup()
		const tab0 = await connect(port)
		const tab1 = await connect(port)
		await vi.waitFor(() => {
			expect([...getFromStore(silo.store, onlineUsersAtom)]).toEqual([userKey])
			expect(getFromStore(silo.store, socketKeysAtom).size).toBe(2)
			expect(
				getFromStore(
					silo.store,
					findRelationsInStore(silo.store, usersOfSockets, userKey)
						.socketKeysOfUser,
				).length,
			).toBe(2)
		})
		editRelationsInStore(silo.store, usersInRooms, (relations) => {
			relations.set({ room: roomKey, user: userKey })
		})

		await disconnect(tab0)
		await vi.waitFor(() => {
			expect([...getFromStore(silo.store, onlineUsersAtom)]).toEqual([userKey])
			expect(getFromStore(silo.store, socketKeysAtom).size).toBe(1)
		})

		const reconnectedTab0 = await connect(port)
		await vi.waitFor(() => {
			expect(getFromStore(silo.store, socketKeysAtom).size).toBe(2)
		})
		await disconnect(tab1)
		await vi.waitFor(() => {
			expect([...getFromStore(silo.store, onlineUsersAtom)]).toEqual([userKey])
			expect(getFromStore(silo.store, socketKeysAtom).size).toBe(1)
		})
		await disconnect(reconnectedTab0)
		await vi.waitFor(() => {
			expect(getFromStore(silo.store, onlineUsersAtom).size).toBe(0)
			expect(getFromStore(silo.store, socketKeysAtom).size).toBe(0)
		})
		expect(
			getFromStore(
				silo.store,
				findRelationsInStore(silo.store, usersInRooms, userKey).roomKeyOfUser,
			),
		).toBe(roomKey)
		const finalReconnect = await connect(port)
		await vi.waitFor(() => {
			expect(getFromStore(silo.store, onlineUsersAtom).size).toBe(1)
		})
		await disconnect(finalReconnect)
		await dispose()
		await dispose()
	})

	test(`observes disconnect during setup and runs late cleanup exactly once`, async () => {
		let resolveSetup: (cleanup: () => void) => void = () => {}
		const cleanup = vi.fn()
		const { silo, port, dispose } = setup(
			() => new Promise((resolve) => (resolveSetup = resolve)),
		)
		const socket = await connect(port)
		await disconnect(socket)
		resolveSetup(cleanup)
		await vi.waitFor(() => {
			expect(cleanup).toHaveBeenCalledOnce()
		})
		expect(getFromStore(silo.store, onlineUsersAtom).size).toBe(0)
		expect(getFromStore(silo.store, socketKeysAtom).size).toBe(0)
		await dispose()
		expect(cleanup).toHaveBeenCalledOnce()
	})

	test(`unwinds rejected setup and close waits for asynchronous cleanup`, async () => {
		const rejected = setup(() => Promise.reject(new Error(`setup rejected`)))
		await connect(rejected.port)
		await vi.waitFor(() => {
			expect(getFromStore(rejected.silo.store, onlineUsersAtom).size).toBe(0)
			expect(getFromStore(rejected.silo.store, socketKeysAtom).size).toBe(0)
		})
		await rejected.dispose()

		let cleanupFinished = false
		const closing = setup(() => async () => {
			await new Promise((resolve) => setTimeout(resolve, 15))
			cleanupFinished = true
		})
		await connect(closing.port)
		await closing.dispose()
		expect(cleanupFinished).toBe(true)
		expect(getFromStore(closing.silo.store, onlineUsersAtom).size).toBe(0)
		expect(getFromStore(closing.silo.store, socketKeysAtom).size).toBe(0)
	})

	test(`reports authentication and cleanup failures without leaking state`, async () => {
		const authentication = setup(
			() => () => {},
			() => Promise.reject(new Error(`auth rejected`)),
		)
		await expect(connect(authentication.port)).rejects.toThrow(
			`Authentication failed.`,
		)
		expect(getFromStore(authentication.silo.store, onlineUsersAtom).size).toBe(0)
		expect(getFromStore(authentication.silo.store, socketKeysAtom).size).toBe(0)
		await authentication.dispose()
		const denied = setup(
			() => () => {},
			() => new Error(`auth denied`),
		)
		await expect(connect(denied.port)).rejects.toThrow(`Authentication failed.`)
		await denied.dispose()
		const nonError = setup(
			() => () => {},
			() => Promise.reject(`auth string rejection`),
		)
		await expect(connect(nonError.port)).rejects.toThrow(
			`Authentication failed.`,
		)
		await nonError.dispose()

		const cleanup = setup(() => () => {
			throw new Error(`cleanup rejected`)
		})
		const socket = await connect(cleanup.port)
		await disconnect(socket)
		await vi.waitFor(() => {
			expect(getFromStore(cleanup.silo.store, onlineUsersAtom).size).toBe(0)
			expect(getFromStore(cleanup.silo.store, socketKeysAtom).size).toBe(0)
		})
		await cleanup.dispose()
	})
})

test(`admits authenticated services only after negotiation and fences replaced sockets`, async () => {
	const offer = { versions: [1, 2], capabilities: [`mosaic`, `rigid`] }
	const handlers = vi.fn()
	const denied = vi.fn()
	const serverDisconnect = vi.fn()
	const sessions = createRealtimeSessionRegistry()
	let granted = true
	const { port, dispose } = setup(
		(config) => {
			handlers(config.session, config.protocol)
			config.socket.on(`echo`, (value) => {
				config.socket.emit(`reply`, value)
			})
			config.socket.on(`special`, () => {
				const date = new Date(0) as unknown as Json.Serializable
				const custom = {
					toJSON: () => `encoded`,
				} as unknown as Json.Serializable
				config.socket.emit(
					`special`,
					{ subtitle: undefined } as unknown as Json.Serializable,
					date,
					custom,
				)
			})
			config.socket.on(`disconnect`, serverDisconnect)
			return () => {}
		},
		() => ({ user: userKey, session: `verified-tab` }),
		{
			protocol: offer,
			sessions,
			policy: {
				authorize: (_session, _direction, event) => granted || event !== `echo`,
				onReject: denied,
			},
		},
	)
	try {
		await expect(connect(port)).rejects.toMatchObject({
			data: { code: `invalid-offer` },
		})
		expect(handlers).not.toHaveBeenCalled()
		const auth = { atomIoProtocol: { ...offer, versions: [1] } }
		const first = await connect(port, auth)
		const old = handlers.mock.calls[0][0]
		expect(handlers.mock.calls[0][1].version).toBe(1)
		const received = new Promise((resolve) => first.once(`reply`, resolve))
		first.emit(`echo`, 5)
		expect(await received).toBe(5)
		const special = new Promise<unknown[]>((resolve) => {
			first.once(`special`, (...values: unknown[]) => {
				resolve(values)
			})
		})
		first.emit(`special`)
		expect(await special).toEqual([{}, new Date(0).toISOString(), `encoded`])
		granted = false
		first.emit(`echo`, 7)
		await vi.waitFor(() => {
			expect(denied).toHaveBeenCalledWith(old, `unauthorized`, {
				direction: `receive`,
				event: `echo`,
			})
		})
		const firstClosed = new Promise((resolve) =>
			first.once(`disconnect`, resolve),
		)
		const second = await connect(port, auth)
		expect(await firstClosed).toBe(`io server disconnect`)
		expect(first.active).toBe(false)
		expect(old.signal.aborted).toBe(true)
		expect(serverDisconnect).toHaveBeenNthCalledWith(1, `replaced`)
		const secondClosed = new Promise((resolve) =>
			second.once(`disconnect`, resolve),
		)
		expect(sessions.retire(userKey, `verified-tab`)).toBe(true)
		expect(await secondClosed).toBe(`io server disconnect`)
		expect(second.active).toBe(false)
		expect(serverDisconnect).toHaveBeenNthCalledWith(2, `retired`)
	} finally {
		await dispose()
		sessions.dispose()
	}
})

test.each([`open`, `publish`])(
	`retirement during %s disconnects before installing Node services`,
	async (phase) => {
		const sessions = createRealtimeSessionRegistry({
			onChange: ({ kind, actor, session }) => {
				if (phase === `open` && kind === `created`)
					sessions.retire(actor, session)
			},
		})
		const services = vi.fn(() => () => {})
		const { silo, port, dispose } = setup(
			services,
			() => ({ user: userKey, session: `tab` }),
			{ sessions },
		)
		const unsubscribe = subscribeToState(
			silo.store,
			socketKeysAtom,
			`retire`,
			() => {
				if (phase === `publish`) sessions.retire(userKey, `tab`)
			},
		)
		const client = io(`http://localhost:${port}`, {
			autoConnect: false,
			reconnection: false,
		})
		try {
			const closed = new Promise((resolve) => client.once(`disconnect`, resolve))
			client.connect()
			await closed
			expect(services).not.toHaveBeenCalled()
			expect(sessions.online(userKey)).toBe(false)
			expect(getFromStore(silo.store, onlineUsersAtom).size).toBe(0)
			expect(getFromStore(silo.store, socketKeysAtom).size).toBe(0)
		} finally {
			client.close()
			unsubscribe()
			await dispose()
			sessions.dispose()
		}
	},
)
