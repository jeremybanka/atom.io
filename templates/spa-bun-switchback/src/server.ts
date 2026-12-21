import { Database } from "bun:sqlite"

import { createWebSocketTransport } from "@atom.io/realtime"
import { Elysia, t } from "elysia"

import page from "../index.html"
import { standings, TICK_MS } from "./race.ts"
import { createRooms, type Room } from "./rooms.ts"

type Connection = {
	room: Room
	ticket: string
	messages: EventTarget
	dispose?: () => void
}

const db = new Database(process.env["SWITCHBACK_DB"] ?? "switchback.sqlite")
db.exec(`CREATE TABLE IF NOT EXISTS races (
	id INTEGER PRIMARY KEY, room TEXT NOT NULL, standings TEXT NOT NULL, finished_at TEXT NOT NULL
)`)
const insert = db.query(
	"INSERT INTO races (room, standings, finished_at) VALUES (?, ?, ?)",
)
const latest = db.query<{ standings: string }, [string]>(
	"SELECT standings FROM races WHERE room = ? ORDER BY id DESC LIMIT 1",
)
// Short races keep automated checks quick; players get the full three laps.
const laps = Number(process.env["SWITCHBACK_LAPS"]) || undefined
const rooms = createRooms((code, race) => {
	insert.run(
		code,
		JSON.stringify(
			standings(race).map(({ id, bot, finished }) => ({ id, bot, finished })),
		),
		new Date().toISOString(),
	)
}, laps)

const api = new Elysia({ prefix: "/api" })
	.post("/rooms", ({ status }) => {
		const room = rooms.create()
		return room ? { room } : status(503, { message: "Rooms are full" })
	})
	.post(
		"/rooms/:room/join",
		({ params, body, status }) => {
			const room = rooms.get(params.room)
			if (!room)
				return status(404, { message: "Room expired or does not exist" })
			return (
				room.join(body.ticket) ?? status(409, { message: "Room full or racing" })
			)
		},
		{ body: t.Object({ ticket: t.Optional(t.String({ format: "uuid" })) }) },
	)
	.get("/rooms/:room/results", ({ params }) => {
		const row = latest.get(params.room)
		return Response.json(row ? JSON.parse(row.standings) : [])
	})

const server = Bun.serve({
	hostname: process.env["HOST"] ?? "127.0.0.1",
	port: process.env["PORT"] ?? 4322,
	development: process.env["NODE_ENV"] !== "production",
	routes: { "/": page },
	fetch(request, host) {
		const url = new URL(request.url)
		if (url.pathname !== "/race") return api.fetch(request)
		const origin = request.headers.get("origin")
		// A TLS tunnel forwards plain HTTP, so compare hosts and ignore the scheme.
		if (origin !== null && URL.parse(origin)?.host !== url.host)
			return new Response("Invalid origin", { status: 403 })
		const room = rooms.get(url.searchParams.get("room") ?? "")
		const ticket = url.searchParams.get("ticket") ?? ""
		if (!room?.admit(ticket))
			return new Response("Seat unavailable", { status: 403 })
		if (
			host.upgrade(request, {
				data: { room, ticket, messages: new EventTarget() },
			})
		)
			return
		return new Response("Expected WebSocket", { status: 426 })
	},
	websocket: {
		data: {} as Connection,
		maxPayloadLength: 4096,
		backpressureLimit: 32768,
		closeOnBackpressureLimit: true,
		open(ws) {
			const { room, ticket, messages } = ws.data
			const socket = createWebSocketTransport(
				{
					get readyState() {
						return ws.readyState
					},
					get bufferedAmount() {
						return ws.getBufferedAmount()
					},
					addEventListener: (type, listener) =>
						messages.addEventListener(type, listener),
					removeEventListener: (type, listener) =>
						messages.removeEventListener(type, listener),
					send: (message) => {
						ws.send(message)
					},
					close: (code, reason) => {
						ws.close(code, reason)
					},
				},
				{
					sessionId: crypto.randomUUID(),
					maxMessageBytes: 4096,
					maxBufferedBytes: 32768,
				},
			)
			const leave = room.connect(ticket, socket)
			if (!leave) {
				socket.dispose(4003, "Seat unavailable")
				return
			}
			ws.data.dispose = () => {
				leave()
				socket.dispose()
			}
		},
		message(ws, frame) {
			ws.data.messages.dispatchEvent(
				new MessageEvent("message", { data: frame }),
			)
		},
		close(ws) {
			ws.data.messages.dispatchEvent(new Event("close"))
			ws.data.dispose?.()
		},
	},
})

setInterval(() => {
	rooms.advance()
}, TICK_MS / 3).unref()
console.log(`Switchback is running at ${server.url}`)
process.send?.(server.url.href)
