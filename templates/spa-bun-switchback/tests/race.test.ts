import { expect, test } from "bun:test"

import { courseFor, EDGE } from "../src/course.ts"
import { RacePresentation } from "../src/presentation.ts"
import {
	COUNTDOWN,
	drive,
	DRIFT_READY,
	gridDriver,
	GRID,
	KART_RADIUS,
	NEUTRAL,
	readInput,
	RECOVERY,
	standings,
	startRace,
	stepRace,
	TICK_HZ,
	TICK_MS,
	type Driver,
} from "../src/race.ts"

const SEED = 7
const course = courseFor(SEED)

// A kart at speed on the road, pointing along it.
function cruising(distance: number, lane: number, speed = 12): Driver {
	const point = course.at(distance, lane)
	return {
		...gridDriver(0, false, course),
		x: point.x,
		z: point.z,
		heading: point.heading,
		vx: Math.sin(point.heading) * speed,
		vz: Math.cos(point.heading) * speed,
		distance,
		lane,
		speed,
		safe: distance,
	}
}

// Push a kart sideways, toward positive lanes when the shove is positive.
function shove(driver: Driver, amount: number): Driver {
	return {
		...driver,
		vx: driver.vx - Math.cos(driver.heading) * amount,
		vz: driver.vz + Math.sin(driver.heading) * amount,
	}
}

function find(predicate: (distance: number) => boolean): number {
	for (let distance = 100; distance < course.length - 40; distance += 1)
		if (predicate(distance)) return distance
	throw new Error("No stretch of road matches")
}

test("a seed always grows the same long, closed, untangled circuit", () => {
	expect(courseFor(SEED)).toBe(course)
	expect(courseFor(SEED + 1).at(40)).not.toEqual(course.at(40))
	for (const seed of [1, 2, 3, 99, 20_260_401]) {
		const { length, at } = courseFor(seed)
		// The old fixed loop was 127 meters; seeded ones run four to five times as far.
		expect(length).toBeGreaterThan(4 * 127)
		expect(length).toBeLessThan(5 * 127)
		expect(Math.hypot(at(0).x - at(length).x, at(0).z - at(length).z)).toBe(0)
		for (let distance = 0; distance < length; distance += 2)
			expect(1 - Math.abs(at(distance).curvature) * EDGE).toBeGreaterThan(0.6)
	}
	const point = course.at(150, 1.4)
	const found = course.locate(point.x, point.z, 146)
	expect(found.distance).toBeCloseTo(150, 1)
	expect(found.lane).toBeCloseTo(1.4, 1)
	expect(course.panels.length).toBeGreaterThan(3)
})

test("steering turns the body and grip carries the kart across the road", () => {
	let driver = cruising(110, 0)
	for (let seq = 1; seq <= 12; seq++)
		driver = drive(driver, { seq, steer: 0.6, drift: false }, course)
	const point = course.at(driver.distance)
	// Turning right lowers the heading.
	expect(Math.sin(driver.heading - point.heading)).toBeLessThan(-0.05)
	expect(driver.lane).toBeGreaterThan(0.3)
	expect(driver.ack).toBe(12)
	expect(readInput({ seq: 1, steer: 2, drift: true })).toBeUndefined()
	expect(readInput({ seq: 1, steer: 0.5, drift: true })).toEqual({
		seq: 1,
		steer: 0.5,
		drift: true,
	})
})

test("a drift stays charged through countersteer and boosts on release", () => {
	let driver = cruising(110, 0, 14)
	driver = drive(driver, { seq: 1, steer: 0.65, drift: true }, course)
	expect(driver.drifting).toBe(true)
	for (let seq = 2; seq <= DRIFT_READY; seq++)
		driver = drive(driver, { seq, steer: -0.08, drift: true }, course)
	expect(driver.drifting).toBe(true)
	expect(driver.charge).toBe(DRIFT_READY)
	const before = driver.speed
	driver = drive(driver, { seq: 12, steer: 0, drift: false }, course)
	expect(driver.boost).toBeGreaterThan(0)
	expect(driver.speed - before).toBeGreaterThan(1.5)
	expect(driver.charge).toBe(0)
})

test("a rail turns a kart back onto the road", () => {
	const distance = find((at) => course.railed(at, 1) && course.railed(at + 8, 1))
	let driver = shove(cruising(distance, EDGE - KART_RADIUS - 0.3), 6)
	let bounced = false
	for (let seq = 1; seq <= 10; seq++) {
		driver = drive(driver, { ...NEUTRAL, seq }, course)
		const outward =
			driver.vz * Math.sin(driver.heading) - driver.vx * Math.cos(driver.heading)
		bounced ||= outward < 0
	}
	expect(driver.fall).toBe(0)
	expect(driver.lane).toBeLessThanOrEqual(EDGE - KART_RADIUS + 1e-9)
	expect(bounced).toBe(true)
})

test("an open edge drops the kart, and a balloon returns it after four seconds", () => {
	const distance = find(
		(at) => !course.railed(at, -1) && !course.railed(at + 10, -1),
	)
	let driver = shove(cruising(distance, -(EDGE - 0.4)), -5)
	let ticks = 0
	while (!driver.fall && ticks < 30)
		driver = drive(driver, { ...NEUTRAL, seq: ++ticks }, course)
	expect(driver.fall).toBe(RECOVERY)
	let recovering = 0
	for (; driver.fall; recovering++)
		driver = drive(driver, { seq: ++ticks, steer: 1, drift: true }, course)
	expect(recovering).toBe(4 * TICK_HZ)
	expect(driver.y).toBe(0)
	expect(driver.speed).toBe(0)
	expect(Math.abs(driver.lane)).toBeLessThan(2)
	expect(driver.distance).toBeLessThan(distance + 2)
	expect(driver.distance).toBeGreaterThan(distance - 12)
})

test("a boost panel launches a kart past cruising speed", () => {
	const [panel] = course.panels
	let driver = cruising(panel.distance - 2, panel.lane, 13)
	let boosted = false
	for (let seq = 1; seq <= 10; seq++) {
		driver = drive(driver, { ...NEUTRAL, seq }, course)
		boosted ||= driver.boost > 0
	}
	expect(boosted).toBe(true)
	expect(driver.speed).toBeGreaterThan(16)
})

test("karts are bodies that trade momentum when they bump", () => {
	const race = startRace(1, new Set([0, 1]), SEED)
	const chaser = { ...cruising(120, 0, 14), id: 0 }
	const leader = { ...cruising(120.9, 0, 6), id: 1 }
	const parked = (id: number) => ({ ...cruising(60 + id * 6, 0, 0), id })
	const next = stepRace(
		{
			...race,
			phase: "racing",
			tick: COUNTDOWN,
			drivers: [chaser, leader, parked(2), parked(3)],
		},
		new Map([
			[0, { ...NEUTRAL, seq: 1 }],
			[1, { ...NEUTRAL, seq: 1 }],
		]),
	)
	const [hit, pushed] = next.drivers
	const alone = drive(leader, { ...NEUTRAL, seq: 1 }, course)
	expect(pushed.speed).toBeGreaterThan(alone.speed + 2)
	expect(hit.speed).toBeLessThan(chaser.speed - 2)
	expect(Math.hypot(hit.x - pushed.x, hit.z - pushed.z)).toBeGreaterThan(
		KART_RADIUS * 2 - 1e-9,
	)
})

test("presentation moves between ticks and snaps across a respawn", () => {
	const view = new RacePresentation()
	const race = {
		...startRace(1, new Set(), SEED),
		phase: "racing" as const,
		tick: COUNTDOWN,
	}
	const make = (tick: number, distance: number) => ({
		...race,
		tick: race.tick + tick,
		drivers: race.drivers.map((driver) => ({
			...cruising(distance, driver.lane, 15),
			id: driver.id,
		})),
	})
	for (let tick = 0; tick <= 6; tick += 2)
		view.receive(make(tick, 100 + tick / 2), TICK_MS * tick)
	const earlier = view.frame(TICK_MS * 6.2, 0, NEUTRAL, [])[1].distance
	const later = view.frame(TICK_MS * 7, 0, NEUTRAL, [])[1].distance
	expect(later).toBeGreaterThan(earlier)
	view.receive(make(8, 160), TICK_MS * 8)
	view.receive(make(10, 161), TICK_MS * 10)
	// Interpolation never drags a respawned kart across the city.
	expect(view.frame(TICK_MS * 14, 0, NEUTRAL, [])[1].distance).toBeGreaterThan(
		159,
	)
})

test("bot races are deterministic and finish in order", () => {
	const run = () => {
		let race = startRace(1, new Set(), SEED, 1)
		for (let step = 0; step < COUNTDOWN; step++) race = stepRace(race, new Map())
		expect(race.phase).toBe("racing")
		expect(race.drivers.every((driver) => driver.speed === 0)).toBe(true)
		for (let step = 0; step < 90 * TICK_HZ && race.phase !== "finished"; step++)
			race = stepRace(race, new Map())
		expect(race.phase).toBe("finished")
		expect(race.drivers).toHaveLength(GRID)
		expect(
			race.drivers.every((driver) => driver.distance >= course.length),
		).toBe(true)
		return standings(race).map((driver) => driver.finished)
	}
	const result = run()
	expect(result).toEqual(result.toSorted((a, b) => a - b))
	expect(result).toEqual(run())
})
