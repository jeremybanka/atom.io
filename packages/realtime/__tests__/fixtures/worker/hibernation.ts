import type { RealtimeResourceAddress, Socket } from "@atom.io/realtime"
import type {
	HibernatingRealtimeWebSocket,
	RealtimeSqliteStorage,
} from "@atom.io/realtime/server/cloudflare"
import {
	createHibernatingRealtimeHost,
	createSqliteMosaicCheckpointStorage,
	serveRealtimeRoutes,
} from "@atom.io/realtime/server/cloudflare"

type Peer = WebSocket & HibernatingRealtimeWebSocket
declare const WebSocketPair: new () => { 0: Peer; 1: Peer }

type State = {
	acceptWebSocket(peer: Peer): void
	blockConcurrencyWhile(callback: () => Promise<void>): void
	getWebSockets(): Peer[]
	readonly storage: RealtimeSqliteStorage & {
		readonly kv: {
			get<T>(key: string): T | undefined
			put(key: string, value: unknown): void
			delete(key: string): void
		}
	}
}
const domain = { definition: { key: `local-test`, version: 1 }, instance: `one` }

export class Room {
	private readonly kv: State[`storage`][`kv`]
	private readonly host: ReturnType<
		typeof createHibernatingRealtimeHost<Peer, string>
	>
	public constructor(state: State) {
		const boot = crypto.randomUUID()
		const subscriptions = new Map<string, Socket>()
		this.kv = state.storage.kv
		const store = createSqliteMosaicCheckpointStorage(state.storage)
		this.host = createHibernatingRealtimeHost({
			acceptWebSocket: (peer) => {
				state.acceptWebSocket(peer)
			},
			authenticate: (request) => {
				const actor = request.headers.get(`x-test-actor`)
				if (actor !== `alice` && actor !== `bob`)
					throw new Error(`Invalid test identity`)
				return Promise.resolve(actor)
			},
			restore: (session) => Promise.resolve(session),
			onClose: async ({ connection }) => {
				await store.deleteCheckpointRetentionLease(domain, connection)
				this.kv.delete(`routes:${connection}`)
				this.kv.put(`closed:${connection}`, true)
			},
			setup: (socket, actor) => {
				const connection = socket.id!
				const routeKey = `routes:${connection}`
				const router = serveRealtimeRoutes({
					socket,
					authorize: (address) =>
						address.kind === `room` && address.key === `cart`,
					attach() {
						subscriptions.set(connection, socket)
						return () => {
							subscriptions.delete(connection)
						}
					},
					persistence: {
						load: () => this.kv.get<RealtimeResourceAddress[]>(routeKey) ?? [],
						save: (addresses) => {
							this.kv.put(routeKey, addresses)
						},
					},
				})
				socket.on(`publish`, () => {
					if (!subscriptions.has(connection)) return
					for (const member of subscriptions.values())
						member.emit(`published`, { boot, connection })
				})
				socket.on(`ping`, () => {
					void Promise.resolve(
						store.upsertCheckpointRetentionLease(domain, {
							id: connection,
							kind: `session`,
							minimumRevision: 0,
						}),
					).then((epoch) => {
						socket.emit(`pong`, { actor, boot, epoch, connection })
					})
				})
				return router.dispose
			},
		})
		state.blockConcurrencyWhile(() => this.host.resume(state.getWebSockets()))
	}

	public async fetch(request: Request): Promise<Response> {
		const url = new URL(request.url)
		if (url.pathname === `/closed`)
			return Response.json(
				this.kv.get(`closed:${url.searchParams.get(`id`)}`) ?? false,
			)
		const pair = new WebSocketPair()
		try {
			await this.host.accept(request, pair[1])
		} catch {
			return new Response(null, { status: 403 })
		}
		return new Response(null, {
			status: 101,
			webSocket: pair[0],
		} as ResponseInit)
	}
	public webSocketMessage(
		peer: Peer,
		data: string | ArrayBuffer,
	): Promise<void> {
		return this.host.webSocketMessage(peer, data)
	}
	public webSocketClose(peer: Peer, code: number): Promise<void> {
		return this.host.webSocketClose(peer, code)
	}
	public webSocketError(peer: Peer): Promise<void> {
		return this.host.webSocketError(peer)
	}
}

export default {
	fetch(
		request: Request,
		env: {
			ROOMS: {
				getByName(name: string): { fetch(request: Request): Promise<Response> }
			}
		},
	): Promise<Response> {
		return env.ROOMS.getByName(`test`).fetch(request)
	},
}
