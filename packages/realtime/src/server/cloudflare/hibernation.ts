import {
	createWebSocketTransport,
	type WebSocketTransport,
} from "@atom.io/realtime"

export type RealtimeConnectionAttachment = {
	readonly version: 1
	readonly session: string
	readonly connection: string
}

/** Structural subset of the Durable Object hibernation API. */
export interface HibernatingRealtimeWebSocket {
	readonly readyState: number
	send(data: string): void
	close(code?: number, reason?: string): void
	serializeAttachment(value: RealtimeConnectionAttachment): void
	deserializeAttachment(): unknown
}

function readAttachment(peer: HibernatingRealtimeWebSocket) {
	const value =
		peer.deserializeAttachment() as Partial<RealtimeConnectionAttachment> | null
	if (
		value?.version !== 1 ||
		typeof value.session !== `string` ||
		!value.session ||
		value.session.length > 512 ||
		typeof value.connection !== `string` ||
		!value.connection ||
		value.connection.length > 512
	)
		throw new Error(`Invalid realtime attachment.`)
	return {
		version: 1,
		session: value.session,
		connection: value.connection,
	} as const
}

/** A Durable Object delivers messages to handlers instead of WebSocket listeners. */
class HibernatingWire extends EventTarget {
	private readonly peer: HibernatingRealtimeWebSocket
	private readonly report: (error: unknown) => void
	public closed = false
	public constructor(
		peer: HibernatingRealtimeWebSocket,
		report: (error: unknown) => void,
	) {
		super()
		this.peer = peer
		this.report = report
	}
	public get readyState(): number {
		return this.peer.readyState
	}
	public send(data: string): void {
		this.peer.send(data)
	}
	public close(code?: number, reason?: string): void {
		if (this.closed) return
		this.closed = true
		try {
			this.peer.close(code, reason)
		} catch (error) {
			this.report(error)
		}
	}
}

export function createHibernatingRealtimeHost<
	Peer extends HibernatingRealtimeWebSocket,
	Identity,
>(options: {
	readonly acceptWebSocket: (peer: Peer) => void
	/** Return a durable session reference after verifying the upgrade request. */
	readonly authenticate: (request: Request) => Promise<string>
	/** Recheck the persisted session and restore subscriptions before delivery. */
	readonly restore: (session: string) => Promise<Identity>
	readonly setup: (
		socket: WebSocketTransport,
		identity: Identity,
	) => (() => void) | Promise<() => void>
	/** Release durable resources even when a connection closes before setup runs. */
	readonly onClose?: (
		attachment: RealtimeConnectionAttachment,
	) => void | Promise<void>
	readonly onError?: (error: unknown) => void
	readonly maxMessageBytes?: number
}): {
	accept(request: Request, peer: Peer): Promise<void>
	/** Reinstall every retained socket before handling the event that woke the object. */
	resume(peers: Iterable<Peer>): Promise<void>
	webSocketMessage(peer: Peer, data: string | ArrayBuffer): Promise<void>
	webSocketClose(peer: Peer, code: number): Promise<void>
	webSocketError(peer: Peer): Promise<void>
} {
	type Connection = { wire: HibernatingWire; dispose(): void }
	const connections = new WeakMap<Peer, Promise<Connection>>()
	const closed = new WeakSet<Peer>()
	const report = (error: unknown): void => {
		try {
			options.onError?.(error)
		} catch {
			/* Observers do not control connection lifecycle. */
		}
	}
	const forget = async (
		attachment: RealtimeConnectionAttachment,
	): Promise<void> => {
		try {
			await options.onClose?.(attachment)
		} catch (error) {
			report(error)
		}
	}
	const connect = (peer: Peer): Promise<Connection> => {
		const existing = connections.get(peer)
		if (existing) return existing
		let attachment: RealtimeConnectionAttachment | undefined
		const operation = (async () => {
			attachment = readAttachment(peer)
			const identity = await options.restore(attachment.session)
			if (closed.has(peer)) throw new Error(`Realtime connection closed.`)
			const wire = new HibernatingWire(peer, report)
			const transport = createWebSocketTransport(wire, {
				sessionId: attachment.connection,
				onError: report,
				...(options.maxMessageBytes === undefined
					? {}
					: { maxMessageBytes: options.maxMessageBytes }),
			})
			let release: () => void
			try {
				release = await options.setup(transport, identity)
			} catch (error) {
				const failedHere = !closed.has(peer)
				closed.add(peer)
				try {
					if (failedHere) wire.close(4011, `Realtime setup failed`)
				} finally {
					try {
						transport.dispose()
					} finally {
						if (failedHere) await forget(attachment)
					}
				}
				throw error
			}
			return {
				wire,
				dispose() {
					try {
						release()
					} finally {
						transport.dispose()
					}
				},
			}
		})().catch(async (error: unknown) => {
			report(error)
			if (!closed.has(peer)) {
				closed.add(peer)
				try {
					peer.close(4008, `Realtime session unavailable`)
				} catch (closeError) {
					report(closeError)
				}
				if (attachment) await forget(attachment)
			}
			throw error
		})
		connections.set(peer, operation)
		return operation
	}
	const close = async (peer: Peer, code: number): Promise<void> => {
		if (closed.has(peer)) return
		closed.add(peer)
		const current = connections.get(peer)
		connections.delete(peer)
		try {
			const connection = await current?.catch(() => undefined)
			if (connection) connection.dispose()
			else if (code !== 1006) peer.close()
		} catch (error) {
			report(error)
		} finally {
			if (options.onClose) {
				try {
					await forget(readAttachment(peer))
				} catch (error) {
					report(error)
				}
			}
		}
	}
	return {
		async accept(request, peer) {
			const session = await options.authenticate(request)
			if (typeof session !== `string` || !session || session.length > 512)
				throw new Error(`Invalid durable realtime session.`)
			options.acceptWebSocket(peer)
			try {
				peer.serializeAttachment({
					version: 1,
					session,
					connection: crypto.randomUUID(),
				})
			} catch (error) {
				closed.add(peer)
				peer.close(4011, `Realtime attachment failed`)
				throw error
			}
			await connect(peer)
		},
		async resume(peers) {
			await Promise.allSettled(
				Array.from(peers, (peer) =>
					closed.has(peer) ? undefined : connect(peer),
				),
			)
		},
		async webSocketMessage(peer, data) {
			if (closed.has(peer)) return
			const connection = await connect(peer)
			if (closed.has(peer)) return
			connection.wire.dispatchEvent(new MessageEvent(`message`, { data }))
			if (connection.wire.closed) await close(peer, 4008)
		},
		webSocketClose: close,
		webSocketError: (peer) => close(peer, 1011),
	}
}
