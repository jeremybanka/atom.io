import { expect, test } from "bun:test"

import {
	COURSE_LENGTH,
	HALF_WIDTH,
	roadAt,
	SHOULDER_WIDTH,
} from "../src/course.ts"
import { RacePresentation } from "../src/presentation.ts"
import {
	COUNTDOWN,
	drive,
	DRIFT_READY,
	NEUTRAL,
	GRID,
	gridDriver,
	LAPS,
	readInput,
	standings,
	startRace,
	stepRace,
	TICK_HZ,
	TICK_MS,
} from "../src/race.ts"

test("provides continuous closed road positions and bounded steering", () => {
	expect(roadAt(0)).toEqual(roadAt(COURSE_LENGTH))
	expect(
		Math.hypot(roadAt(-0.01).x - roadAt(0).x, roadAt(-0.01).z - roadAt(0).z),
	).toBeLessThan(0.02)
	let driver = gridDriver(0, false)
	for (let seq = 1; seq <= 180; seq++)
		driver = drive(driver, { seq, steer: -1, drift: false })
	expect(Math.abs(driver.lane)).toBeLessThan(HALF_WIDTH)
	expect(driver.ack).toBe(180)
	expect(readInput({ seq: 1, steer: 2, drift: true })).toBeUndefined()
	expect(readInput({ seq: 1, steer: 0.5, drift: true })).toEqual({
		seq: 1,
		steer: 0.5,
		drift: true,
	})
})

test("the road tangent is continuous and the shoulder cannot fold on a bend", () => {
	for (let i = 0; i < 1000; i++) {
		const distance = (i * COURSE_LENGTH) / 1000
		const { heading, curvature } = roadAt(distance)
		const advance = roadAt(distance + 0.001).heading - heading
		expect(Math.abs(Math.sin(advance))).toBeLessThan(0.00023)
		expect(
			1 - Math.abs(curvature) * (HALF_WIDTH + SHOULDER_WIDTH),
		).toBeGreaterThan(0.2)
	}
})

test("a short drift stays charged through countersteer and boosts on release", () => {
	let driver = { ...gridDriver(0, false), speed: 14 }
	driver = drive(driver, { seq: 1, steer: 0.65, drift: true })
	expect(driver.drifting).toBe(true)
	for (let seq = 2; seq <= DRIFT_READY; seq++)
		driver = drive(driver, { seq, steer: -0.08, drift: true })
	expect(driver.charge).toBe(DRIFT_READY)
	expect(driver.slip).toBeGreaterThan(0.1)
	const before = driver.speed
	driver = drive(driver, { seq: 12, steer: 0, drift: false })
	expect(driver.boost).toBeGreaterThan(0)
	expect(driver.speed - before).toBeGreaterThan(2)
	expect(driver.charge).toBe(0)
})

test("letting go preserves lateral momentum and a wall hit scrubs speed", () => {
	let driver = { ...gridDriver(0, false), lane: 0, speed: 14 }
	for (let seq = 1; seq <= 10; seq++) {
		driver = drive(driver, { seq, steer: 0.6, drift: false })
	}
	const released = drive(driver, { ...NEUTRAL, seq: 11 })
	expect(released.lane).toBeGreaterThan(driver.lane)
	const impact = drive(
		{ ...driver, lane: HALF_WIDTH - 0.46 },
		{ ...NEUTRAL, seq: 11 },
	)
	expect(impact.speed).toBeLessThan(released.speed)
	expect(impact.lateral).toBeLessThan(0)
})

test("presentation moves between ticks and does not rewind on a late correction", () => {
	const view = new RacePresentation()
	const race = {
		...startRace(1, new Set()),
		phase: "racing" as const,
		tick: COUNTDOWN,
	}
	const make = (tick: number, distance: number) => ({
		...race,
		tick: race.tick + tick,
		drivers: race.drivers.map((driver) => ({ ...driver, distance, speed: 15 })),
	})
	view.receive(make(0, 0), 0)
	const first = view.frame(0, 0, NEUTRAL, [])[0].distance
	const between = view.frame(TICK_MS / 2, 0, NEUTRAL, [])[0].distance
	expect(between).toBeGreaterThan(first)
	view.receive(make(2, 0.1), TICK_MS * 2.4)
	const corrected = view.frame(TICK_MS * 2.4, 0, NEUTRAL, [])[0].distance
	expect(corrected).toBeGreaterThanOrEqual(between)
	view.receive(make(4, 2), TICK_MS * 4.3)
	const earlier = view.frame(TICK_MS * 4.91, 0, NEUTRAL, [])[1].distance
	const later = view.frame(TICK_MS * 5.16, 0, NEUTRAL, [])[1].distance
	expect(later).toBeGreaterThan(earlier)
	expect(later).toBeLessThan(2)
})

test("cars can make contact when one has lapped the other", () => {
	const first = {
		...gridDriver(0, false),
		distance: COURSE_LENGTH + 0.5,
		speed: 12,
		lane: 0,
	}
	const second = { ...gridDriver(1, false), distance: 0, speed: 12, lane: 0 }
	const race = startRace(1, new Set())
	const withContact = stepRace(
		{ ...race, phase: "racing", tick: COUNTDOWN, drivers: [first, second] },
		new Map(),
	)
	const withoutContact = drive(second, { seq: 0, steer: 0, drift: false })
	expect(withContact.drivers[1].speed).toBeLessThan(withoutContact.speed)
})

test("the server countdown, bots, lap limit, and finish order are deterministic", () => {
	const run = () => {
		let race = startRace(1, new Set())
		for (let step = 0; step < COUNTDOWN; step++) race = stepRace(race, new Map())
		expect(race.phase).toBe("racing")
		expect(race.drivers.every((driver) => driver.speed === 0)).toBe(true)
		for (let step = 0; step < 120 * TICK_HZ && race.phase !== "finished"; step++)
			race = stepRace(race, new Map())
		expect(race.phase).toBe("finished")
		expect(race.drivers).toHaveLength(GRID)
		expect(
			race.drivers.every((driver) => driver.distance >= LAPS * COURSE_LENGTH),
		).toBe(true)
		return standings(race).map((driver) => driver.finished)
	}
	const result = run()
	expect(result).toEqual(result.toSorted((a, b) => a - b))
	expect(result).toEqual(run())
})
