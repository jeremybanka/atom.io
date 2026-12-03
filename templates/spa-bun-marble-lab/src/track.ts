export const PIECE_KINDS = [`straight`, `left`, `right`, `drop`] as const
export type PieceKind = (typeof PIECE_KINDS)[number]
export type Point = readonly [x: number, y: number, z: number]

export interface Track {
	name: string
	pieces: readonly PieceKind[]
}

export interface Segment {
	kind: PieceKind
	start: Point
	heading: number
	fall: number
}

export interface Course {
	segments: readonly Segment[]
	center: Point
	span: number
	ticks: number
}

export const MAX_PIECES = 24
export const TICKS_PER_SECOND = 60
const TICKS_PER_PIECE = 46
const RADIUS = 1.6
const STRAIGHT = 2.3
const START: Point = [0, 1.75, 0]

export const STARTER: Track = {
	name: `S-Curve Study`,
	pieces: [
		`straight`,
		`right`,
		`drop`,
		`left`,
		`straight`,
		`left`,
		`drop`,
		`right`,
		`straight`,
	],
}

function turn(kind: PieceKind): number {
	return kind === `right` ? Math.PI / 2 : kind === `left` ? -Math.PI / 2 : 0
}

export function segmentPose(
	segment: Segment,
	progress: number,
): { point: Point; heading: number } {
	const bend = turn(segment.kind)
	const angle = bend * progress
	const x = bend
		? Math.sin(angle) * RADIUS * Math.sign(bend)
		: STRAIGHT * progress
	const z = bend ? (1 - Math.cos(angle)) * RADIUS * Math.sign(bend) : 0
	const cos = Math.cos(segment.heading)
	const sin = Math.sin(segment.heading)
	return {
		point: [
			segment.start[0] + cos * x - sin * z,
			segment.start[1] - segment.fall * progress,
			segment.start[2] + sin * x + cos * z,
		],
		heading: segment.heading + angle,
	}
}

export function buildCourse(pieces: readonly PieceKind[]): Course {
	const segments: Segment[] = []
	let start = START
	let heading = 0
	let minX = start[0],
		maxX = start[0],
		minZ = start[2],
		maxZ = start[2]
	for (const kind of pieces) {
		const fall =
			kind === `drop` ? Math.min(0.56, Math.max(0, start[1] - 0.28)) : 0
		const segment = { kind, start, heading, fall }
		segments.push(segment)
		for (let step = 1; step <= 8; step++) {
			const [x, , z] = segmentPose(segment, step / 8).point
			minX = Math.min(minX, x)
			maxX = Math.max(maxX, x)
			minZ = Math.min(minZ, z)
			maxZ = Math.max(maxZ, z)
		}
		const end = segmentPose(segment, 1)
		start = end.point
		heading = end.heading
	}
	return {
		segments,
		center: [(minX + maxX) / 2, 0.55, (minZ + maxZ) / 2],
		span: Math.max(maxX - minX, maxZ - minZ, 3),
		ticks: pieces.length * TICKS_PER_PIECE,
	}
}

export function marbleAt(course: Course, tick: number): Point {
	const position = Math.max(0, Math.min(tick, course.ticks))
	const index = Math.min(
		Math.floor(position / TICKS_PER_PIECE),
		course.segments.length - 1,
	)
	const segment = course.segments[index]
	if (!segment) return START
	const { point } = segmentPose(
		segment,
		(position - index * TICKS_PER_PIECE) / TICKS_PER_PIECE,
	)
	return [point[0], point[1] + 0.23, point[2]]
}

export function summarizeRun(track: Track): {
	ticks: number
	seconds: number
	checksum: string
	finish: Point
} {
	const course = buildCourse(track.pieces)
	let checksum = 2_166_136_261
	for (let tick = 0; tick <= course.ticks; tick++) {
		for (const axis of marbleAt(course, tick))
			checksum = Math.imul(checksum ^ Math.round(axis * 1000), 16_777_619)
	}
	return {
		ticks: course.ticks,
		seconds: course.ticks / TICKS_PER_SECOND,
		checksum: (checksum >>> 0).toString(16).padStart(8, `0`),
		finish: marbleAt(course, course.ticks),
	}
}

export function isTrack(value: unknown): value is Track {
	if (
		typeof value !== `object` ||
		value === null ||
		!(`name` in value) ||
		!(`pieces` in value)
	)
		return false
	return (
		typeof value.name === `string` &&
		value.name.trim().length > 0 &&
		value.name.length <= 80 &&
		Array.isArray(value.pieces) &&
		value.pieces.length <= MAX_PIECES &&
		value.pieces.every((kind) => PIECE_KINDS.includes(kind))
	)
}
