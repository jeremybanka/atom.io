import { COURSE_LENGTH, HALF_WIDTH, roadAt } from "./course.ts"

export const TICK_HZ = 30
export const TICK_MS = 1000 / TICK_HZ
export const COUNTDOWN = 3 * TICK_HZ
export const LAPS = 3
export const GRID = 4
export const DRIFT_READY = 8
export const DRIFT_FULL = 18
export const NEUTRAL = { seq: 0, steer: 0, drift: false }

export type Input = { seq: number; steer: number; drift: boolean }
export type Driver = {
	id: number
	bot: boolean
	distance: number
	lane: number
	lateral: number
	yaw: number
	slip: number
	speed: number
	drifting: boolean
	charge: number
	boost: number
	finished: number
	ack: number
}
export type Race = {
	round: number
	tick: number
	phase: "lobby" | "countdown" | "racing" | "finished"
	drivers: Driver[]
}
export const EMPTY_RACE: Race = {
	round: 0,
	tick: 0,
	phase: "lobby",
	drivers: [],
}

export function gridDriver(id: number, bot: boolean): Driver {
	return {
		id,
		bot,
		distance: -Math.floor(id / 2) * 2.9,
		lane: id % 2 ? 1.15 : -1.15,
		lateral: 0,
		yaw: 0,
		slip: 0,
		speed: 0,
		drifting: false,
		charge: 0,
		boost: 0,
		finished: 0,
		ack: 0,
	}
}

const clamp = (value: number, lo: number, hi: number) =>
	Math.min(hi, Math.max(lo, value))

export function readInput(value: unknown): Input | undefined {
	if (
		!value ||
		typeof value !== "object" ||
		!("seq" in value) ||
		!("steer" in value) ||
		!("drift" in value)
	)
		return
	const { seq, steer, drift } = value
	if (
		typeof seq !== "number" ||
		!Number.isSafeInteger(seq) ||
		seq < 1 ||
		typeof steer !== "number" ||
		!Number.isFinite(steer) ||
		Math.abs(steer) > 1 ||
		typeof drift !== "boolean"
	)
		return
	return { seq, steer, drift }
}

export function drive(driver: Driver, input: Input): Driver {
	const { steer, drift } = input
	const { curvature } = roadAt(driver.distance)
	const sliding =
		drift && driver.speed >= 5 && (driver.drifting || Math.abs(steer) >= 0.23)
	const released = driver.drifting && !drift && driver.charge >= DRIFT_READY
	const boost = released ? 22 + driver.charge : Math.max(0, driver.boost - 1)
	const targetSpeed =
		(boost ? 25.5 : sliding ? 18.6 : 20) - Math.abs(curvature) * 17
	let speed =
		driver.speed + (targetSpeed - driver.speed) * 0.043 + (released ? 2.2 : 0)

	// Steering builds a heading error and grip gradually pulls the velocity into line.
	const bend = clamp(curvature * speed * 0.07, -0.21, 0.21)
	const yaw =
		driver.yaw +
		(steer * (sliding ? 0.19 : 0.28) - bend - driver.yaw) *
			(sliding ? 0.14 : 0.24)
	const slideDirection = driver.drifting
		? Math.sign(driver.slip) || Math.sign(steer)
		: Math.sign(steer)
	const targetSlip = sliding
		? slideDirection * (0.2 + 0.15 * Math.abs(steer))
		: 0
	const slip = driver.slip + (targetSlip - driver.slip) * (sliding ? 0.16 : 0.25)
	let lateral =
		driver.lateral +
		(Math.sin(yaw) * speed - driver.lateral) * (sliding ? 0.14 : 0.27)

	const maxLane = HALF_WIDTH - 0.45
	const desiredLane = driver.lane + lateral / TICK_HZ
	const lane = clamp(desiredLane, -maxLane, maxLane)
	if (lane !== desiredLane) {
		speed = Math.max(0, speed - Math.abs(lateral) * 0.28)
		lateral *= -0.35
	}
	// An inside line covers more centerline distance for the same speed.
	const roadScale = Math.max(0.58, 1 - lane * curvature)
	const distance =
		driver.distance + (Math.cos(yaw) * speed) / (TICK_HZ * roadScale)
	const charge = sliding ? Math.min(DRIFT_FULL, driver.charge + 1) : 0
	return {
		...driver,
		distance,
		lane,
		lateral,
		yaw,
		slip,
		speed,
		drifting: sliding,
		charge,
		boost,
		ack: input.seq,
	}
}

function botInput(driver: Driver, tick: number): Input {
	const phase = (tick + driver.id * 31) / 58
	const groove = (driver.id % 2 ? 0.9 : -0.9) + Math.sin(phase) * 0.55
	const { curvature } = roadAt(driver.distance + 2)
	return {
		seq: tick,
		steer: clamp((groove - driver.lane) * 0.58 + curvature * 4.1, -1, 1),
		drift: Math.abs(curvature) > 0.07 && Math.cos(phase) > 0.2,
	}
}

export function stepRace(
	previous: Race,
	inputs: ReadonlyMap<number, Input>,
): Race {
	if (previous.phase === "lobby" || previous.phase === "finished")
		return previous
	const tick = previous.tick + 1
	if (tick <= COUNTDOWN)
		return {
			...previous,
			tick,
			phase: tick === COUNTDOWN ? "racing" : "countdown",
		}
	const drivers = previous.drivers.map((driver) =>
		driver.finished
			? driver
			: drive(
					driver,
					driver.bot
						? botInput(driver, tick)
						: (inputs.get(driver.id) ?? { ...NEUTRAL, seq: driver.ack }),
				),
	)
	for (const [index, a] of drivers.entries()) {
		if (a.finished) continue
		for (const b of drivers.slice(index + 1)) {
			const difference = a.distance - b.distance
			const separation =
				difference - Math.round(difference / COURSE_LENGTH) * COURSE_LENGTH
			if (
				b.finished ||
				Math.abs(separation) > 1.65 ||
				Math.abs(a.lane - b.lane) > 0.7
			)
				continue
			const side = a.lane <= b.lane ? 1 : -1
			a.lateral -= side * 1.6
			b.lateral += side * 1.6
			if (separation <= 0) a.speed *= 0.92
			else b.speed *= 0.92
		}
	}
	for (const driver of drivers) {
		if (!driver.finished && driver.distance >= COURSE_LENGTH * LAPS)
			driver.finished = tick - COUNTDOWN
	}
	return {
		...previous,
		tick,
		drivers,
		phase: drivers.every((driver) => driver.finished) ? "finished" : "racing",
	}
}

export function standings(race: Race): Driver[] {
	return race.drivers.toSorted((a, b) => {
		if (a.finished && b.finished)
			return a.finished - b.finished || b.distance - a.distance
		if (a.finished || b.finished) return a.finished ? -1 : 1
		return b.distance - a.distance || a.id - b.id
	})
}

export function startRace(round: number, humans: ReadonlySet<number>): Race {
	return {
		round,
		tick: 0,
		phase: "countdown",
		drivers: Array.from({ length: GRID }, (_, id) =>
			gridDriver(id, !humans.has(id)),
		),
	}
}
