import type {
	RealtimeProtocolOffer,
	RealtimeProtocolSelection,
	RealtimeSessionHandle,
	RealtimeSessionRegistry,
	RealtimeWebSocket,
	WebSocketTransport,
} from "@atom.io/realtime"
import {
	createWebSocketTransport,
	negotiateRealtimeProtocol,
} from "@atom.io/realtime"

export type AcceptedRealtimeWebSocket = RealtimeWebSocket & { accept(): void }
export type CloudflareRealtimeConnection<Identity> = {
	readonly session?: RealtimeSessionHandle
	readonly protocol?: RealtimeProtocolSelection
	readonly identity: Identity
	readonly socket: WebSocketTransport
	dispose(): Promise<void>
}

/**
 * Standard (non-hibernating) Workers WebSocket connection. Authenticate before
 * accept; install services before returning the upgrade response to the browser.
 */
export async function acceptCloudflareRealtimeConnection<Identity>(options: {
	readonly webSocket: AcceptedRealtimeWebSocket
	readonly request: Request
	readonly authenticate: (request: Request) => Promise<Identity>
	readonly sessionId: string
	readonly sessions?: {
		readonly registry: RealtimeSessionRegistry
		identify(identity: Identity): { actor: string; session: string }
	}
	readonly protocol?: {
		readonly local: RealtimeProtocolOffer
		readonly remote: unknown
	}
	readonly setup: (
		socket: WebSocketTransport,
		identity: Identity,
		session?: RealtimeSessionHandle,
		protocol?: RealtimeProtocolSelection,
	) => (() => void | Promise<void>) | Promise<() => void | Promise<void>>
	readonly maxMessageBytes?: number
	readonly onError?: (error: Error) => void
}): Promise<CloudflareRealtimeConnection<Identity>> {
	const identity = await options.authenticate(options.request)
	const protocol =
		options.protocol &&
		negotiateRealtimeProtocol(options.protocol.local, options.protocol.remote)
	if (protocol?.status === `rejected`)
		throw Object.assign(new Error(protocol.reason), { data: protocol })
	const report = (error: unknown): void => {
		try {
			options.onError?.(
				error instanceof Error ? error : new Error(String(error)),
			)
		} catch {
			/* diagnostics cannot prevent cleanup */
		}
	}
	let socket: WebSocketTransport
	let session: RealtimeSessionHandle | undefined
	try {
		const sessions = options.sessions
		if (sessions)
			session = sessions.registry.open({
				...sessions.identify(identity),
				connection: options.sessionId,
			})
		if (session?.signal.aborted) throw new Error(`Realtime session has ended.`)
		options.webSocket.accept()
		socket = createWebSocketTransport(options.webSocket, {
			sessionId: options.sessionId,
			...(options.maxMessageBytes === undefined
				? {}
				: { maxMessageBytes: options.maxMessageBytes }),
			onError: report,
		})
	} catch (error) {
		session?.disconnect()
		try {
			options.webSocket.close(4011, `Realtime setup failed`)
		} catch (closeError) {
			report(closeError)
		}
		throw error
	}
	let cleanup: (() => void | Promise<void>) | undefined
	let disposed: Promise<void> | undefined
	let finishSetup!: () => void
	const setupDone = new Promise<void>((resolve) => {
		finishSetup = resolve
	})
	const dispose = (): Promise<void> => {
		disposed ??= (async () => {
			await setupDone
			try {
				await cleanup?.()
			} finally {
				socket.dispose()
				session?.disconnect()
			}
		})()
		return disposed
	}
	session?.signal.addEventListener(
		`abort`,
		() => {
			try {
				socket.dispose(4009, `Realtime session ended`)
			} catch (error) {
				report(error)
			}
		},
		{
			once: true,
		},
	)
	socket.on(`disconnect`, (reason) => {
		session?.disconnect(typeof reason === `string` ? reason : undefined)
		void dispose().catch(report)
	})
	try {
		if (session?.signal.aborted) throw new Error(`Realtime session has ended.`)
		cleanup = await options.setup(socket, identity, session, protocol)
	} catch (error) {
		finishSetup()
		await dispose()
		throw error
	} finally {
		finishSetup()
	}
	return {
		identity,
		socket,
		dispose,
		...(session && { session }),
		...(protocol && { protocol }),
	}
}
