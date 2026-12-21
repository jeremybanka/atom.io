import {
	courseFor,
	DEFAULT_SEED,
	EDGE,
	HALF_WIDTH,
	PANEL_HALF_WIDTH,
	PANEL_LENGTH,
	type Course,
} from "./course.ts"

export const TICK_HZ = 30
export const TICK_MS = 1000 / TICK_HZ
export const COUNTDOWN = 3 * TICK_HZ
export const LAPS = 3
export const GRID = 4
export const DRIFT_READY = 8
export const DRIFT_FULL = 18
/** A fall and the balloon ride back to the road take four seconds. */
export const RECOVERY = 4 * TICK_HZ
/** The first part of a recovery is the drop; the rest is the ride back. */
export const DROP = Math.round(1.4 * TICK_HZ)
const CARRY_HEIGHT = 7
export const KART_RADIUS = 0.55
export const NEUTRAL = { seq: 0, steer: 0, drift: false }

const DT = 1 / TICK_HZ
const TOP_SPEED = 15
const BOOST_SPEED = 22
const PANEL_BOOST = 36
const GRAVITY = 32
/** The share of each bend the assist steers through by itself. */
const ASSIST = 0.85
/** How quickly an unsteered kart turns back to face along the road. */
const ALIGN = 1.1
const PANEL_IMPULSE = 6

export type Input = { seq: number; steer: number; drift: boolean }
export type Driver = {
	id: number
	bot: boolean
	/** World position. y is height above the road surface. */
	x: number
	y: number
	z: number
	vx: number
	vy: number
	vz: number
	/** The direction the body faces, as atan2 of its x and z components. */
	heading: number
	/** Road progress, counting every lap, and the offset to the right of center. */
	distance: number
	lane: number
	speed: number
	drifting: boolean
	/** The side a drift started toward, which it holds until released. */
	driftSide: number
	charge: number
	boost: number
	/** Ticks left in a fall-and-recovery, or 0 while driving. */
	fall: number
	/** The last distance where the kart was safely on the road. */
	safe: number
	finished: number
	ack: number
}
export type Race = {
	round: number
	tick: number
	seed: number
	laps: number
	phase: "lobby" | "countdown" | "racing" | "finished"
	drivers: Driver[]
}
export const EMPTY_RACE: Race = {
	round: 0,
	tick: 0,
	seed: DEFAULT_SEED,
	laps: LAPS,
	phase: "lobby",
	drivers: [],
}

const clamp = (value: number, lo: number, hi: number) =>
	Math.min(hi, Math.max(lo, value))
const wrapAngle = (angle: number) => Math.atan2(Math.sin(angle), Math.cos(angle))

export function gridDriver(id: number, bot: boolean, course: Course): Driver {
	const distance = -2 - Math.floor(id / 2) * 3.2
	const lane = id % 2 ? 1.3 : -1.3
	const point = course.at(distance, lane)
	return {
		id,
		bot,
		x: point.x,
		y: 0,
		z: point.z,
		vx: 0,
		vy: 0,
		vz: 0,
		heading: point.heading,
		distance,
		lane,
		speed: 0,
		drifting: false,
		driftSide: 0,
		charge: 0,
		boost: 0,
		fall: 0,
		safe: distance,
		finished: 0,
		ack: 0,
	}
}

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

// A fallen kart drops out of sight, then a balloon lowers it back onto the
// road a little behind where it last drove safely.
function recover(driver: Driver, course: Course, ack: number): Driver {
	const fall = driver.fall - 1
	if (fall > RECOVERY - DROP) {
		const vy = driver.vy - GRAVITY * DT
		return {
			...driver,
			x: driver.x + driver.vx * DT,
			y: driver.y + vy * DT,
			z: driver.z + driver.vz * DT,
			vx: driver.vx * 0.985,
			vz: driver.vz * 0.985,
			vy,
			heading: driver.heading + 0.09,
			fall,
			ack,
		}
	}
	const distance = driver.safe - 3
	const point = course.at(distance, clamp(driver.lane, -1.2, 1.2) * 0.5)
	const { lane } = course.locate(point.x, point.z, distance)
	const lift = fall / (RECOVERY - DROP)
	return {
		...driver,
		x: point.x,
		z: point.z,
		y: fall ? CARRY_HEIGHT * lift * lift : 0,
		vx: 0,
		vy: 0,
		vz: 0,
		heading: point.heading,
		distance,
		lane,
		speed: 0,
		drifting: false,
		driftSide: 0,
		charge: 0,
		boost: 0,
		fall,
		ack,
	}
}

export function drive(driver: Driver, input: Input, course: Course): Driver {
	if (driver.fall > 0) return recover(driver, course, input.seq)
	const { steer, drift } = input
	const forwardX = Math.sin(driver.heading)
	const forwardZ = Math.cos(driver.heading)
	let forward = driver.vx * forwardX + driver.vz * forwardZ
	// Sideways speed, positive toward the kart's right.
	let side = driver.vz * forwardX - driver.vx * forwardZ

	const sliding =
		drift && forward >= 5 && (driver.drifting || Math.abs(steer) >= 0.23)
	const released = driver.drifting && !sliding && driver.charge >= DRIFT_READY
	let boost = released ? 24 + driver.charge : Math.max(0, driver.boost - 1)
	const onPanel = course.panels.some((panel) => {
		const along = driver.distance - panel.distance
		const lap = Math.round(along / course.length) * course.length
		return (
			Math.abs(along - lap - PANEL_LENGTH / 2) <= PANEL_LENGTH / 2 &&
			Math.abs(driver.lane - panel.lane) <= PANEL_HALF_WIDTH + 0.2
		)
	})
	if (onPanel) boost = Math.max(boost, PANEL_BOOST)

	// The engine pulls toward a cruising speed; the curve ahead eases it off.
	const { curvature } = course.at(driver.distance + 6)
	const target = boost
		? BOOST_SPEED
		: (sliding ? TOP_SPEED - 1 : TOP_SPEED) - Math.abs(curvature) * 30
	forward += (target - forward) * (boost ? 0.07 : 0.032) + (released ? 2.4 : 0)

	// Steering turns the body; grip pulls the velocity back in line with it.
	// Some authority remains at a crawl, so a kart can turn away from a wall.
	const authority = clamp(Math.abs(forward) / 5, 0.4, 1)
	const slideDirection = sliding
		? driver.drifting
			? driver.driftSide
			: Math.sign(steer)
		: 0
	const turnRate = sliding ? 1.1 + 0.5 * Math.abs(steer) : 1.4
	const turn = sliding
		? (slideDirection * 0.45 + steer * 0.6) * turnRate
		: steer * turnRate
	// The steering assist follows most of the road's bend for the driver, and
	// eases the nose back toward the road while the driver is not steering.
	const road = course.at(driver.distance)
	const align =
		wrapAngle(road.heading - driver.heading) *
		ALIGN *
		(1 - Math.min(1, Math.abs(steer) * 1.5)) *
		(sliding ? 0 : 1)
	const heading =
		driver.heading -
		turn * authority * DT +
		(align - road.curvature * forward * ASSIST) * DT
	side *= sliding ? 0.93 : 0.74
	// A kart kicked out by a drift carries some of its slide into the new heading.
	if (sliding) side += -slideDirection * 0.18

	const nextForwardX = Math.sin(heading)
	const nextForwardZ = Math.cos(heading)
	let vx = nextForwardX * forward - nextForwardZ * side
	let vz = nextForwardZ * forward + nextForwardX * side
	// A boost panel kicks the kart along the road the moment it rolls on.
	if (onPanel && driver.boost < PANEL_BOOST - 1) {
		vx += Math.sin(road.heading) * PANEL_IMPULSE
		vz += Math.cos(road.heading) * PANEL_IMPULSE
	}
	let x = driver.x + vx * DT
	let z = driver.z + vz * DT
	let { distance, lane } = course.locate(x, z, driver.distance)
	let fall = 0
	let vy = 0

	const limit = EDGE - KART_RADIUS
	if (Math.abs(lane) > limit) {
		const edge = lane > 0 ? 1 : -1
		if (course.railed(distance, edge)) {
			// Bounce off the rail and lose a little speed scraping along it.
			const point = course.at(distance, edge * limit)
			x = point.x
			z = point.z
			lane = edge * limit
			const normalX = -Math.cos(point.heading) * edge
			const normalZ = Math.sin(point.heading) * edge
			const into = vx * normalX + vz * normalZ
			if (into > 0) {
				vx -= normalX * into * 1.45
				vz -= normalZ * into * 1.45
			}
			vx *= 0.97
			vz *= 0.97
		} else if (Math.abs(lane) > EDGE - 0.15) {
			// With its middle over the drop, the kart tips off the edge.
			fall = RECOVERY
			vy = 1.5
		}
	}
	const speed = Math.hypot(vx, vz)
	return {
		...driver,
		x,
		z,
		y: 0,
		vx,
		vy,
		vz,
		heading,
		distance,
		lane,
		speed,
		drifting: sliding,
		driftSide: slideDirection,
		charge: sliding ? Math.min(DRIFT_FULL, driver.charge + 1) : 0,
		boost,
		fall,
		safe:
			!fall && Math.abs(lane) < HALF_WIDTH - 1
				? Math.max(driver.safe, distance)
				: driver.safe,
		ack: input.seq,
	}
}

function botInput(driver: Driver, tick: number, course: Course): Input {
	const phase = (tick + driver.id * 31) / 70
	const groove = clamp(
		(driver.id % 2 ? 0.9 : -0.9) + Math.sin(phase) * 0.8,
		-1.8,
		1.8,
	)
	const ahead = course.at(driver.distance + 5 + driver.speed * 0.45, groove)
	const desired = Math.atan2(ahead.x - driver.x, ahead.z - driver.z)
	const error = wrapAngle(desired - driver.heading)
	const { curvature } = course.at(driver.distance + 8)
	return {
		seq: tick,
		steer: clamp(-error * 2.4, -1, 1),
		drift:
			Math.abs(curvature) > 0.04 &&
			Math.cos(phase) > 0.3 &&
			Math.abs(driver.lane) < 1.6,
	}
}

// Karts are equal-mass discs that trade momentum when they touch.
function collide(a: Driver, b: Driver) {
	if (a.fall || b.fall) return
	const dx = b.x - a.x
	const dz = b.z - a.z
	const gap = Math.hypot(dx, dz)
	if (gap >= KART_RADIUS * 2 || gap === 0) return
	const nx = dx / gap
	const nz = dz / gap
	const overlap = KART_RADIUS * 2 - gap
	a.x -= (nx * overlap) / 2
	a.z -= (nz * overlap) / 2
	b.x += (nx * overlap) / 2
	b.z += (nz * overlap) / 2
	const closing = (b.vx - a.vx) * nx + (b.vz - a.vz) * nz
	if (closing >= 0) return
	// A lively restitution and a little extra shove make contact feel like a bump.
	const impulse = (-(1 + 0.75) * closing) / 2 + 0.6
	a.vx -= nx * impulse
	a.vz -= nz * impulse
	b.vx += nx * impulse
	b.vz += nz * impulse
	const spin = (nx * Math.cos(a.heading) - nz * Math.sin(a.heading)) * 0.06
	a.heading -= spin
	b.heading += spin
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
	const course = courseFor(previous.seed)
	// Finished karts keep cruising on autopilot, out of everyone's way.
	const drivers = previous.drivers.map((driver) =>
		drive(
			driver,
			driver.bot || driver.finished
				? botInput(driver, tick, course)
				: (inputs.get(driver.id) ?? { ...NEUTRAL, seq: driver.ack }),
			course,
		),
	)
	const racing = drivers.filter((driver) => !driver.finished)
	for (const [index, a] of racing.entries())
		for (const b of racing.slice(index + 1)) collide(a, b)
	for (const driver of drivers) {
		if (driver.fall) continue
		Object.assign(driver, course.locate(driver.x, driver.z, driver.distance))
		driver.speed = Math.hypot(driver.vx, driver.vz)
		if (!driver.finished && driver.distance >= course.length * previous.laps)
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

export function startRace(
	round: number,
	humans: ReadonlySet<number>,
	seed: number = DEFAULT_SEED,
	laps: number = LAPS,
): Race {
	const course = courseFor(seed)
	return {
		round,
		tick: 0,
		seed,
		laps,
		phase: "countdown",
		drivers: Array.from({ length: GRID }, (_, id) =>
			gridDriver(id, !humans.has(id), course),
		),
	}
}
