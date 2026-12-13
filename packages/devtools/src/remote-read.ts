import type { WebSocket } from "ws"

import type { RelayStore } from "./bridge-protocol.ts"
import { projectRemoteEcology } from "./remote-ecology.ts"
import type {
	RemoteHistoryUpdate,
	RemoteStoreSnapshot,
	RemoteStoreUpdate,
} from "./remote-protocol.ts"
import { REMOTE_PROTOCOL_VERSION } from "./remote-protocol.ts"
import { relayAddress, targetConnector } from "./remote-target.ts"
import { decodeStandaloneFrame } from "./standalone-wire.ts"

const decode = (data: unknown, binary: boolean) => {
	if (binary) throw new Error(`Expected a text frame`)
	// ws delivers text frames as a Buffer on Node.
	return decodeStandaloneFrame((data as Buffer).toString())
}

/**
 * Connect and wait for the target's opening store frame. `opened` runs in the same
 * turn as that frame, so a listener it attaches misses no later frame.
 */
function openRemoteStore(
	address: string,
	token: string | undefined,
	timeout: number,
	opened: (socket: WebSocket, snapshot: RemoteStoreSnapshot) => void,
	reject: (error: Error) => void,
): (message: string, cause?: unknown) => void {
	const socket = targetConnector(address, token)()
	const fail = (message: string, cause?: unknown) => {
		clearTimeout(timer)
		socket.terminate()
		reject(new Error(message, { cause }))
	}
	const timer = setTimeout(() => {
		fail(`Timed out waiting for the Devtools target's store`)
	}, timeout)
	const closed = (_: number, reason: Buffer) => {
		// A relay says why it has no store to offer.
		fail(
			reason.toString() ||
				`The Devtools target closed the connection before sending its store`,
		)
	}
	socket.on(`error`, (error) => {
		fail(`The connection to the Devtools target failed: ` + String(error), error)
	})
	socket.once(`close`, closed)
	socket.once(`message`, (data, binary) => {
		let snapshot: RemoteStoreSnapshot
		try {
			const frame = decode(data, binary)
			if (frame.type !== `store` || frame.version !== REMOTE_PROTOCOL_VERSION)
				throw new Error(`Expected a version 1 store frame`)
			snapshot = frame.snapshot
		} catch (error) {
			fail(
				`The Devtools target sent a store this CLI cannot read. Update both to the same version.`,
				error,
			)
			return
		}
		clearTimeout(timer)
		socket.off(`close`, closed)
		opened(socket, snapshot)
	})
	return fail
}

/**
 * Read the target's opening store frame, then disconnect. Sends no commands, so
 * the target evaluates nothing and its state stays as it was.
 */
export function readRemoteStore(
	address: string,
	token: string | undefined,
	timeout = 10_000,
): Promise<RemoteStoreSnapshot> {
	return new Promise((resolve, reject) => {
		openRemoteStore(
			address,
			token,
			timeout,
			(socket, snapshot) => {
				socket.terminate()
				resolve(snapshot)
			},
			reject,
		)
	})
}

/** List the browser stores connected to a relay target. */
export function listRelayStores(
	address: string,
	token: string | undefined,
	timeout = 10_000,
): Promise<RelayStore[]> {
	const socket = targetConnector(relayAddress(address, `/stores`), token)()
	return new Promise((resolve, reject) => {
		const fail = (cause: unknown) => {
			clearTimeout(timer)
			socket.terminate()
			reject(
				new Error(
					`Could not list stores. Only a relay for browser stores lists them: ` +
						String(cause),
					{ cause },
				),
			)
		}
		const timer = setTimeout(fail, timeout, `Timed out`)
		socket.on(`error`, fail)
		socket.once(`close`, () => {
			fail(`The target closed the connection`)
		})
		socket.once(`message`, (data) => {
			try {
				const stores: unknown = JSON.parse((data as Buffer).toString())
				if (!Array.isArray(stores)) throw new Error(`Expected a list`)
				clearTimeout(timer)
				socket.terminate()
				resolve(stores as RelayStore[])
			} catch (error) {
				fail(error)
			}
		})
	})
}

type State = RemoteStoreSnapshot[`states`][number]
type Transaction = RemoteStoreSnapshot[`transactions`][number]
type RecordedOutcome = Transaction[`history`][number]
/** One state's appearances in update frames: how many, and the latest few. */
type RecordedTrail = { frames: number; recent: State[] }

export interface StoreRecording {
	/** The store when the recording began. */
	before: RemoteStoreSnapshot
	/** The store when the recording ended. */
	after: RemoteStoreSnapshot
	/** Every transaction that ran during the recording, in the order it arrived. */
	outcomes: RecordedOutcome[]
	/** By state key, the values each changed state passed through. */
	trails: Map<string, RecordedTrail>
	/** Update frames received. */
	updates: number
	/** Milliseconds between the opening store frame and the end. */
	elapsed: number
	ended: `closed` | `duration` | `stopped`
}

function splice<Event>(
	previous: readonly Event[],
	{ start, length, append }: RemoteHistoryUpdate<Event>,
): Event[] {
	return previous.slice(start, start + length).concat(append)
}

/** @internal Keep a store snapshot current as its updates arrive. Exported for tests. */
export function followStore(before: RemoteStoreSnapshot): {
	outcomes: RecordedOutcome[]
	trails: Map<string, RecordedTrail>
	update(change: RemoteStoreUpdate): void
	read(): RemoteStoreSnapshot
} {
	const states = new Map(before.states.map((state) => [state.token.key, state]))
	const transactions = new Map(
		before.transactions.map((entry) => [entry.token.key, entry]),
	)
	const timelines = new Map(
		before.timelines.map((entry) => [entry.token.key, entry]),
	)
	const ecology = projectRemoteEcology(before.ecology)
	const outcomes: RecordedOutcome[] = []
	const trails = new Map<string, RecordedTrail>()
	return {
		outcomes,
		trails,
		update(change: RemoteStoreUpdate): void {
			for (const key of change.removedStates) states.delete(key)
			for (const state of change.states) {
				const { key } = state.token
				states.set(key, state)
				const trail = trails.get(key) ?? { frames: 0, recent: [] }
				trails.set(key, trail)
				trail.frames++
				trail.recent.push(state)
				if (trail.recent.length > 5) trail.recent.shift()
			}
			for (const key of change.removedTimelines) timelines.delete(key)
			for (const timeline of change.timelines) {
				const { key } = timeline.token
				const history = timelines.get(key)?.history ?? []
				timelines.set(key, {
					...timeline,
					history: splice(history, timeline.history),
				})
			}
			for (const { token, history } of change.transactions) {
				const previous = transactions.get(token.key)?.history ?? []
				transactions.set(token.key, {
					token,
					history: splice(previous, history),
				})
				outcomes.push(...history.append)
			}
			if (change.ecology) ecology.update(change.ecology)
		},
		read: (): RemoteStoreSnapshot => ({
			control: before.control,
			states: [...states.values()],
			transactions: [...transactions.values()],
			timelines: [...timelines.values()],
			ecology: ecology.read(),
		}),
	}
}

/**
 * Stay connected for `duration` milliseconds and follow the target's updates.
 * Sends no commands. While connected, the target records what its transactions
 * write, which a single read of an unobserved store cannot show.
 */
export function recordRemoteStore(
	address: string,
	token: string | undefined,
	duration: number,
	/** Runs once the opening store has arrived. `stop` ends the recording early. */
	started?: (stop: () => void) => void,
	timeout = 10_000,
): Promise<StoreRecording> {
	return new Promise((resolve, reject) => {
		const fail = openRemoteStore(
			address,
			token,
			timeout,
			(socket, before) => {
				const begun = performance.now()
				const store = followStore(before)
				let updates = 0
				const finish = (ended: StoreRecording[`ended`]) => {
					clearTimeout(timer)
					socket.terminate()
					resolve({
						before,
						after: store.read(),
						outcomes: store.outcomes,
						trails: store.trails,
						updates,
						elapsed: performance.now() - begun,
						ended,
					})
				}
				const timer = setTimeout(finish, duration, `duration`)
				socket.once(`close`, () => {
					finish(`closed`)
				})
				socket.on(`message`, (data, binary) => {
					try {
						const frame = decode(data, binary)
						if (frame.type === `close`) {
							finish(`closed`)
							return
						}
						if (frame.type !== `store-update`) return
						if (frame.sequence !== updates + 1)
							throw new Error(`Expected update ${updates + 1}`)
						store.update(frame.update)
						updates++
					} catch (error) {
						clearTimeout(timer)
						fail(
							`The Devtools target sent an update this CLI cannot read. Update both to the same version.`,
							error,
						)
					}
				})
				started?.(() => {
					finish(`stopped`)
				})
			},
			reject,
		)
	})
}
