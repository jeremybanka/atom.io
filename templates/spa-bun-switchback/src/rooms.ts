import type { Socket } from "@atom.io/realtime"
import { realtimeStateProvider } from "@atom.io/realtime/server"
import { IMPLICIT, setIntoStore, Store, type RootStore } from "atom.io/internal"

import {
	EMPTY_RACE,
	GRID,
	LAPS,
	NEUTRAL,
	readInput,
	startRace,
	stepRace,
	TICK_MS,
	type Input,
	type Race,
} from "./race.ts"
import { lobbyAtom, raceAtom } from "./state.ts"

const IDLE_MS = 120_000
const INPUT_EXPIRY_MS = 300
const MAX_ROOMS = 24

type Seat = {
	id: number
	ticket: string
	socket?: Socket
	lastSeen: number
	lastInput: number
	input?: Input
}

export class Room {
	private readonly store: RootStore
	private readonly seats = new Map<string, Seat>()
	private race: Race
	private lastHuman = performance.now()
	private nextTick = 0

	constructor(
		readonly code: string,
		private readonly finish: (code: string, race: Race) => void,
		// Each room races on its own seeded track; a new room gets a new one.
		readonly seed: number = crypto.getRandomValues(new Uint32Array(1))[0],
		private readonly laps = LAPS,
	) {
		this.store = new Store(
			{ name: code, lifespan: "ephemeral", isProduction: true },
			IMPLICIT.STORE,
		) as RootStore
		this.race = { ...EMPTY_RACE, seed, laps }
		setIntoStore(this.store, raceAtom, this.race)
	}

	get active(): boolean {
		return this.race.phase === "countdown" || this.race.phase === "racing"
	}

	get expired(): boolean {
		return (
			!this.active &&
			![...this.seats.values()].some((seat) => seat.socket) &&
			performance.now() - this.lastHuman > IDLE_MS
		)
	}

	private publishLobby() {
		const seats = [...this.seats.values()].map(({ id, socket }) => ({
			id,
			online: !!socket,
		}))
		setIntoStore(this.store, lobbyAtom, {
			host: seats.find((seat) => seat.online)?.id ?? -1,
			seats,
		})
	}

	join(ticket: string | undefined): { id: number; ticket: string } | undefined {
		const now = performance.now()
		const held = ticket ? this.seats.get(ticket) : undefined
		if (held && (held.socket || this.active || now - held.lastSeen <= 45_000))
			return { id: held.id, ticket: held.ticket }
		if (this.active) return
		for (const [key, seat] of this.seats) {
			if (!seat.socket && now - seat.lastSeen > 45_000) this.seats.delete(key)
		}
		const occupied = new Set([...this.seats.values()].map((seat) => seat.id))
		const id = Array.from({ length: GRID }, (_, index) => index).find(
			(index) => !occupied.has(index),
		)
		if (id === undefined) return
		const seat = {
			id,
			ticket: crypto.randomUUID(),
			lastSeen: now,
			lastInput: -Infinity,
		}
		this.seats.set(seat.ticket, seat)
		this.lastHuman = now
		this.publishLobby()
		return { id, ticket: seat.ticket }
	}

	admit(ticket: string): boolean {
		const seat = this.seats.get(ticket)
		return (
			!!seat &&
			!seat.socket &&
			(this.active || performance.now() - seat.lastSeen <= 45_000)
		)
	}

	connect(ticket: string, socket: Socket): (() => void) | undefined {
		const seat = this.seats.get(ticket)
		if (!seat || !this.admit(ticket)) return
		seat.socket = socket
		delete seat.input
		seat.lastInput = -Infinity
		this.publishLobby()
		const provide = realtimeStateProvider({
			socket,
			consumer: `user::${seat.id}`,
			store: this.store,
		})
		const stopLobby = provide(lobbyAtom)
		const stopRace = provide(raceAtom)
		socket.on("drive", (round, value) => {
			const now = performance.now()
			if (
				round !== this.race.round ||
				this.race.phase !== "racing" ||
				now - seat.lastInput < 12
			)
				return
			const input = readInput(value)
			if (!input || input.seq <= (seat.input?.seq ?? 0)) return
			seat.lastInput = now
			seat.input = input
		})
		socket.on("start", () => {
			if (
				this.active ||
				[...this.seats.values()].find((other) => other.socket) !== seat
			)
				return
			const humans = new Set(
				[...this.seats.values()]
					.filter((other) => other.socket)
					.map((other) => other.id),
			)
			for (const other of this.seats.values()) delete other.input
			this.race = startRace(this.race.round + 1, humans, this.seed, this.laps)
			this.nextTick = performance.now() + TICK_MS
			setIntoStore(this.store, raceAtom, this.race)
		})
		return () => {
			stopLobby()
			stopRace()
			delete seat.socket
			delete seat.input
			seat.lastSeen = performance.now()
			this.lastHuman = seat.lastSeen
			this.publishLobby()
		}
	}

	advance(now: number) {
		if (!this.active || now < this.nextTick) return
		if ([...this.seats.values()].some((seat) => seat.socket))
			this.lastHuman = now
		const inputs = new Map<number, Input>()
		const online = new Set<number>()
		for (const seat of this.seats.values()) {
			if (!seat.socket) continue
			online.add(seat.id)
			if (seat.input)
				inputs.set(
					seat.id,
					now - seat.lastInput <= INPUT_EXPIRY_MS
						? seat.input
						: { ...NEUTRAL, seq: seat.input.seq },
				)
		}
		for (
			let steps = 0;
			steps < 4 && now >= this.nextTick && this.active;
			steps++
		) {
			// A disconnected driver hands over to the bot until their seat reconnects.
			this.race = stepRace(
				{
					...this.race,
					drivers: this.race.drivers.map((driver) => ({
						...driver,
						bot: !online.has(driver.id),
					})),
				},
				inputs,
			)
			this.nextTick += TICK_MS
			if (this.race.tick % 2 === 0 || this.race.phase === "finished")
				setIntoStore(this.store, raceAtom, this.race)
			if (this.race.phase === "finished") this.finish(this.code, this.race)
		}
		if (this.nextTick < now - TICK_MS * 4) this.nextTick = now + TICK_MS
	}
}

export function createRooms(
	finish: (code: string, race: Race) => void,
	laps = LAPS,
) {
	const rooms = new Map<string, Room>()
	rooms.set("practice", new Room("practice", finish, undefined, laps))
	return {
		get: (code: string) => rooms.get(code),
		create() {
			if (rooms.size >= MAX_ROOMS) return
			const code = crypto.randomUUID().slice(0, 8)
			rooms.set(code, new Room(code, finish, undefined, laps))
			return code
		},
		advance() {
			const now = performance.now()
			for (const [code, room] of rooms) {
				if (code !== "practice" && room.expired) rooms.delete(code)
				else room.advance(now)
			}
		},
	}
}
