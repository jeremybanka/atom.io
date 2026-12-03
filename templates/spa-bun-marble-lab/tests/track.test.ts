import { expect, test } from "bun:test"

import {
	buildCourse,
	isTrack,
	marbleAt,
	MAX_PIECES,
	segmentPose,
	STARTER,
	summarizeRun,
} from "../src/track.ts"

test("pieces join at a shared position and heading", () => {
	const { segments } = buildCourse(STARTER.pieces)
	for (const [index, piece] of segments.slice(1).entries()) {
		const end = segmentPose(segments[index], 1)
		expect(piece.start).toEqual(end.point)
		expect(piece.heading).toBe(end.heading)
	}
})

test("the replay clamps time and produces a deterministic finish", () => {
	const course = buildCourse(STARTER.pieces)
	expect(marbleAt(course, -1)).toEqual(marbleAt(course, 0))
	expect(marbleAt(course, course.ticks + 1)).toEqual(
		marbleAt(course, course.ticks),
	)
	const run = summarizeRun(STARTER)
	expect(run.ticks).toBe(414)
	expect(run.finish).toEqual(marbleAt(course, 414))
	expect(summarizeRun(STARTER)).toEqual(run)
	expect(
		summarizeRun({ ...STARTER, pieces: STARTER.pieces.slice(1) }).checksum,
	).not.toBe(run.checksum)
})

test("imported tracks must have a name and a bounded list of supported pieces", () => {
	expect(isTrack(STARTER)).toBe(true)
	expect(isTrack({ name: "Empty track", pieces: [] })).toBe(true)
	expect(isTrack({ name: " ", pieces: ["drop"] })).toBe(false)
	expect(isTrack({ name: "Spiral", pieces: ["spiral"] })).toBe(false)
	expect(
		isTrack({
			name: "Long",
			pieces: Array.from({ length: MAX_PIECES + 1 }, () => "straight"),
		}),
	).toBe(false)
})
