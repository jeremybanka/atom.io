import type { IncomingHttpHeaders } from "node:http"
import type { ParsedUrlQuery } from "node:querystring"

import type {
	RealtimeProtocolOffer,
	RealtimeProtocolSelection,
	RealtimeServicePolicy,
	RealtimeSessionHandle,
	RealtimeSessionRegistry,
	SocketKey,
	UserKey,
} from "@atom.io/realtime"
import {
	createRealtimeSessionRegistry,
	myRealtimeSessionAtom,
	myUserKeyAtom,
	negotiateRealtimeProtocol,
	prepareRealtimeServiceSocket,
} from "@atom.io/realtime"
import type { Loadable } from "atom.io"
import { Realm } from "atom.io/experiments/realms"
import type { RootStore } from "atom.io/internal"
import {
	editRelationsInStore,
	findInStore,
	IMPLICIT,
	setIntoStore,
} from "atom.io/internal"
import type { Server, Socket as IOSocket } from "socket.io"

import { realtimeStateProvider } from "./realtime-state-provider.ts"
import type { UserServerConfig } from "./server-connection-types.ts"
import type { SocketSystemHierarchy } from "./server-socket-state.ts"
import {
	onlineUsersAtom,
	socketAtoms,
	socketKeysAtom,
	usersOfSockets,
} from "./server-socket-state.ts"

export type {
	ServerConfig,
	UserServerConfig,
} from "./server-connection-types.ts"

/** Socket Handshake details--taken from socket.io */
export type Handshake = {
	/** The headers sent as part of the handshake */
	headers: IncomingHttpHeaders
	/** The date of creation (as string) */
	time: string
	/** The ip of the client */
	address: string
	/** Whether the connection is cross-domain */
	xdomain: boolean
	/** Whether the connection is secure */
	secure: boolean
	/** The date of creation (as unix timestamp) */
	issued: number
	/** The request URL string */
	url: string
	/** The query object */
	query: ParsedUrlQuery
	/** The auth object */
	auth: {
		[key: string]: any
	}
}

export function realtime(
	server: Server,
	auth: (
		handshake: Handshake,
	) => Loadable<Error | UserKey | { user: UserKey; session: string }>,
	onConnect: (config: UserServerConfig) => Loadable<() => Loadable<void>>,
	store: RootStore = IMPLICIT.STORE,
	options: {
		readonly sessions?: RealtimeSessionRegistry
		readonly protocol?: RealtimeProtocolOffer
		readonly policy?: RealtimeServicePolicy
	} = {},
): () => Promise<void> {
	const serviceSocket = options.policy
		? prepareRealtimeServiceSocket(options.policy)
		: undefined
	const socketRealm = new Realm<SocketSystemHierarchy>(store)
	const sessions = options.sessions ?? createRealtimeSessionRegistry()
	const protocol = options.protocol && structuredClone(options.protocol)
	const authenticatedUsers = new WeakMap<
		IOSocket,
		{ user: UserKey; session?: string; protocol?: RealtimeProtocolSelection }
	>()
	const identities = new Map<
		UserKey,
		{
			sockets: Set<SocketKey>
			indexed: boolean
		}
	>()
	const claimedUsers = new Set<UserKey>()
	const cleanupBySocket = new Map<SocketKey, () => Promise<void>>()

	const messageOf = (error: unknown): string =>
		error instanceof Error ? error.message : String(error)
	const reportFailure = (
		phase: `authenticate` | `connect` | `disconnect`,
		socketId: string,
		error: unknown,
	): void => {
		store.logger.error(
			`📡`,
			`socket`,
			socketId,
			`failed to ${phase}`,
			messageOf(error),
		)
	}

	server.use((socket, next) => {
		void Promise.resolve()
			.then(() => auth(socket.handshake))
			.then((result) => {
				if (result instanceof Error) {
					reportFailure(`authenticate`, socket.id, result)
					next(new Error(`Authentication failed.`))
					return
				}
				const selected =
					protocol &&
					negotiateRealtimeProtocol(
						protocol,
						socket.handshake.auth[`atomIoProtocol`],
					)
				if (selected?.status === `rejected`) {
					next(Object.assign(new Error(selected.reason), { data: selected }))
					return
				}
				authenticatedUsers.set(socket, {
					...(typeof result === `string` ? { user: result } : result),
					...(selected && { protocol: selected }),
				})
				next()
			})
			.catch((error: unknown) => {
				reportFailure(`authenticate`, socket.id, error)
				next(new Error(`Authentication failed.`))
			})
	})

	server.on(`connection`, (socket) => {
		const authenticated = authenticatedUsers.get(socket)
		authenticatedUsers.delete(socket)
		if (authenticated === undefined) {
			reportFailure(
				`connect`,
				socket.id,
				new Error(`Authenticated identity was unavailable.`),
			)
			socket.disconnect(true)
			return
		}

		const userKey = authenticated.user
		let session: RealtimeSessionHandle
		try {
			const identity = {
				actor: userKey,
				session: authenticated.session ?? socket.id,
				connection: socket.id,
			}
			if (options.sessions || authenticated.session !== undefined) {
				session = sessions.open(identity, {
					retainOnDisconnect: authenticated.session !== undefined,
				})
			} else {
				const controller = new AbortController()
				session = Object.freeze({
					...identity,
					signal: controller.signal,
					disconnect(reason?: string) {
						controller.abort(reason ?? `disconnected`)
					},
				})
			}
			if (session.signal.aborted) throw new Error(`Realtime session has ended.`)
		} catch (error) {
			reportFailure(`connect`, socket.id, error)
			socket.disconnect()
			return
		}
		const socketKey = `socket::${socket.id}` satisfies SocketKey
		let socketClaimAllocated = false
		let relationCreated = false
		let socketIndexed = false
		let unsubFromMyUserKey: (() => void) | undefined
		let unsubFromSession: (() => void) | undefined
		let disposeServices: (() => Loadable<void>) | undefined
		let cleanupPromise: Promise<void> | undefined
		let resolveSetup: () => void = () => {}
		const setupSettled = new Promise<void>((resolve) => {
			resolveSetup = resolve
		})

		const safely = async (
			phase: `connect` | `disconnect`,
			operation: (() => Loadable<void>) | undefined,
		): Promise<void> => {
			if (operation === undefined) return
			try {
				await operation()
			} catch (error) {
				reportFailure(phase, socket.id, error)
			}
		}

		const cleanup = (): Promise<void> => {
			cleanupPromise ??= (async () => {
				await setupSettled
				store.logger.info(`📡`, `socket`, socketKey, `👤 ${userKey} disconnects`)
				await safely(`disconnect`, disposeServices)
				await safely(`disconnect`, unsubFromMyUserKey)
				await safely(`disconnect`, unsubFromSession)

				if (relationCreated) {
					editRelationsInStore(store, usersOfSockets, (relations) => {
						relations.delete(socketKey)
					})
					relationCreated = false
				}
				if (socketIndexed) {
					setIntoStore(
						store,
						socketKeysAtom,
						(keys) => (keys.delete(socketKey), keys),
					)
					socketIndexed = false
				}
				if (socketClaimAllocated) {
					socketRealm.deallocate(socketKey)
					socketClaimAllocated = false
				}

				const identity = identities.get(userKey)
				identity?.sockets.delete(socketKey)
				if (identity?.sockets.size === 0) {
					identities.delete(userKey)
					if (identity.indexed) {
						setIntoStore(
							store,
							onlineUsersAtom,
							(keys) => (keys.delete(userKey), keys),
						)
						identity.indexed = false
					}
				}
				cleanupBySocket.delete(socketKey)
			})()
			return cleanupPromise
		}

		cleanupBySocket.set(socketKey, cleanup)
		socket.once(`disconnect`, (reason) => {
			session.disconnect(reason)
			void cleanup()
		})
		session.signal.addEventListener(
			`abort`,
			() => {
				if (socket.connected) socket.disconnect()
			},
			{ once: true },
		)

		void (async () => {
			try {
				let identity = identities.get(userKey)
				if (identity === undefined) {
					identity = {
						sockets: new Set(),
						indexed: false,
					}
					identities.set(userKey, identity)
					if (!claimedUsers.has(userKey)) {
						socketRealm.allocate(`root`, userKey)
						claimedUsers.add(userKey)
					}
					setIntoStore(store, onlineUsersAtom, (keys) => keys.add(userKey))
					identity.indexed = true
				}
				identity.sockets.add(socketKey)

				socketRealm.allocate(`root`, socketKey)
				socketClaimAllocated = true
				const socketState = findInStore(store, socketAtoms, socketKey)
				setIntoStore(store, socketState, socket)
				editRelationsInStore(store, usersOfSockets, (relations) => {
					relations.set(userKey, socketKey)
				})
				relationCreated = true
				setIntoStore(store, socketKeysAtom, (keys) => keys.add(socketKey))
				socketIndexed = true

				const serverConfig: UserServerConfig = {
					store,
					socket: serviceSocket?.(socket, session) ?? socket,
					session,
					...(authenticated.protocol && { protocol: authenticated.protocol }),
					consumer: userKey,
				}
				socket.emit(`atom.io:session`, {
					actor: userKey,
					session: session.session,
					connection: socket.id,
					...(authenticated.protocol && { protocol: authenticated.protocol }),
				})
				const provideState = realtimeStateProvider(serverConfig)
				unsubFromSession = provideState(myRealtimeSessionAtom, {
					actor: userKey,
					session: session.session,
					connection: socket.id,
				})
				unsubFromMyUserKey = provideState(myUserKeyAtom, userKey)
				if (!session.signal.aborted)
					disposeServices = await onConnect(serverConfig)
			} catch (error) {
				reportFailure(`connect`, socket.id, error)
				socket.disconnect(true)
			} finally {
				resolveSetup()
			}
		})()
	})

	let disposePromise: Promise<void> | undefined
	const disposeAll = (): Promise<void> => {
		disposePromise ??= (async () => {
			try {
				await server.close()
			} finally {
				if (!options.sessions) sessions.dispose()
				await Promise.all(
					[...cleanupBySocket.values()].map((cleanup) => cleanup()),
				)
			}
		})()
		return disposePromise
	}
	return disposeAll
}
