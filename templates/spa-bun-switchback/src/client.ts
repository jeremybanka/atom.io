import {
	createWebSocketTransport,
	type WebSocketTransport,
} from "@atom.io/realtime"
import { pullAtom } from "@atom.io/realtime/client"
import { atom, getState, setState } from "atom.io"
import { IMPLICIT, subscribeToState } from "atom.io/internal"

import { RacePresentation } from "./presentation.ts"
import { TICK_MS, type Input } from "./race.ts"
import { lobbyAtom, raceAtom } from "./state.ts"

export const room = new URL(location.href).searchParams.get("room") ?? "practice"
export const connectionAtom = atom<{ id: number; status: string }>({
	key: "connection",
	default: { id: -1, status: "Connecting…" },
})
const steeringAtom = atom<{ steer: number; drift: boolean }>({
	key: "steering",
	default: { steer: 0, drift: false },
})

let transport: WebSocketTransport | undefined
let sequence = 0
let round = 0
let pending: Input[] = []
const presentation = new RacePresentation()
const storageKey = `switchback-seat:${room}`

subscribeToState(
	IMPLICIT.STORE,
	raceAtom,
	"switchback:prediction",
	({ newValue }) => {
		if (newValue.round !== round) {
			round = newValue.round
			pending = []
		}
		const driver = newValue.drivers.find(
			(entry) => entry.id === getState(connectionAtom).id,
		)
		if (driver) pending = pending.filter((input) => input.seq > driver.ack)
		presentation.receive(newValue, performance.now())
	},
)

export async function connect() {
	try {
		const ticket = sessionStorage.getItem(storageKey)
		const response = await fetch(`/api/rooms/${encodeURIComponent(room)}/join`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(ticket ? { ticket } : {}),
		})
		const seat = (await response.json()) as {
			ticket?: string
			id?: number
			message?: string
		}
		if (!response.ok || !seat.ticket || seat.id === undefined)
			throw new Error(seat.message ?? "Could not join")
		sessionStorage.setItem(storageKey, seat.ticket)
		const url = new URL("/race", location.href)
		url.protocol = location.protocol === "https:" ? "wss:" : "ws:"
		url.searchParams.set("room", room)
		url.searchParams.set("ticket", seat.ticket)
		const raw = new WebSocket(url)
		setState(connectionAtom, { id: seat.id, status: "Connecting…" })
		raw.addEventListener("open", () => {
			setState(connectionAtom, { id: seat.id!, status: "Connected" })
		})
		raw.addEventListener("close", () => {
			setState(connectionAtom, { id: seat.id!, status: "Reconnecting…" })
			setTimeout(() => {
				void connect()
			}, 900)
		})
		if (transport) transport.replace(raw, sessionId())
		else {
			transport = createWebSocketTransport(raw, {
				sessionId: sessionId(),
				maxMessageBytes: 4096,
			})
			pullAtom(IMPLICIT.STORE, transport, lobbyAtom)
			pullAtom(IMPLICIT.STORE, transport, raceAtom)
		}
	} catch (error) {
		setState(connectionAtom, {
			id: -1,
			status: error instanceof Error ? error.message : "Could not connect",
		})
	}
}

// crypto.randomUUID only exists in secure contexts, and a phone joining over plain
// HTTP on a LAN or tailnet is not one. A session id only has to be unique.
function sessionId() {
	return [...crypto.getRandomValues(new Uint32Array(4))]
		.map((part) => part.toString(36))
		.join("-")
}

export function start() {
	transport?.emit("start")
}

export async function createRoom() {
	const response = await fetch("/api/rooms", { method: "POST" })
	const data = (await response.json()) as { room?: string; message?: string }
	if (!response.ok || !data.room) {
		setState(connectionAtom, (old) => ({
			...old,
			status: data.message ?? "Could not create room",
		}))
		return
	}
	const url = new URL("/", location.href)
	url.searchParams.set("room", data.room)
	location.assign(url)
}

export function steer(steer: number, drift: boolean) {
	setState(steeringAtom, { steer, drift })
}

window.addEventListener("blur", () => {
	steer(0, false)
})
setInterval(() => {
	if (!transport?.id || getState(raceAtom).phase !== "racing") return
	const control = getState(steeringAtom)
	const input = { seq: ++sequence, ...control }
	pending.push(input)
	if (pending.length > 12) pending.shift()
	try {
		transport.emit("drive", round, input)
	} catch {
		/* The next sample supersedes this input. */
	}
}, TICK_MS)

export function displayDrivers(localId: number) {
	return presentation.frame(
		performance.now(),
		localId,
		{ seq: sequence, ...getState(steeringAtom) },
		pending,
	)
}
