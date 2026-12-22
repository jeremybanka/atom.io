// A closed rooftop circuit grown from a seed. The road is a looping ribbon
// with railed stretches and open edges, and boost panels on the straights.

export const HALF_WIDTH = 3.4
const SHOULDER_WIDTH = 0.35
// The road ends at the shoulder's outer edge; past it there is only air.
export const EDGE = HALF_WIDTH + SHOULDER_WIDTH
export const PANEL_LENGTH = 3.2
export const PANEL_HALF_WIDTH = 0.9
export const DEFAULT_SEED = 20_260_401

const STEP = 0.5
const SECTION = 22
const TAU = Math.PI * 2
const MIN_RADIUS = 11
const CLEARANCE = 2 * EDGE + 5

type RoadPoint = {
	x: number
	z: number
	heading: number
	/** Positive curvature turns right, toward positive lanes. */
	curvature: number
}
type Panel = { distance: number; lane: number }
export type Course = {
	readonly seed: number
	readonly length: number
	readonly panels: readonly Panel[]
	readonly bounds: { x: number; z: number; radius: number }
	at: (distance: number, lane?: number) => RoadPoint
	/** Projects a point onto the road, searching near a known distance. */
	locate: (
		x: number,
		z: number,
		near: number,
	) => { distance: number; lane: number }
	/** Whether a rail guards this side of the road here. */
	railed: (distance: number, side: -1 | 1) => boolean
}

export function random(seed: number): () => number {
	let state = seed >>> 0 || 1
	return () => {
		state = (state + 0x6d2b79f5) >>> 0
		let t = state
		t = Math.imul(t ^ (t >>> 15), t | 1)
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296
	}
}

type Point = readonly [x: number, z: number]

// A closed centripetal Catmull-Rom curve through points around a center.
function outline(next: () => number): Point[] {
	const count = 13 + Math.floor(next() * 6)
	const raw = Array.from({ length: count }, () => 0.5 + next() * 0.5)
	// Average neighbors so the loop pinches and bulges instead of zigzagging.
	const radii = raw.map(
		(radius, i) => (raw.at(i - 1)! + radius * 2 + raw[(i + 1) % count]) / 4,
	)
	const points = radii.map((radius, i): Point => {
		const angle = ((i + (next() - 0.5) * 0.5) / count) * TAU
		return [Math.cos(angle) * radius * 1.25, Math.sin(angle) * radius]
	})
	const mix = (a: Point, b: Point, ta: number, tb: number, t: number): Point => [
		((tb - t) * a[0] + (t - ta) * b[0]) / (tb - ta),
		((tb - t) * a[1] + (t - ta) * b[1]) / (tb - ta),
	]
	const gap = (a: Point, b: Point) => Math.hypot(b[0] - a[0], b[1] - a[1]) ** 0.5
	const path: Point[] = []
	for (let i = 0; i < count; i++) {
		const p0 = points.at(i - 1)!
		const p1 = points[i]
		const p2 = points[(i + 1) % count]
		const p3 = points[(i + 2) % count]
		const t1 = gap(p0, p1)
		const t2 = t1 + gap(p1, p2)
		const t3 = t2 + gap(p2, p3)
		for (let s = 0; s < 48; s++) {
			const t = t1 + ((t2 - t1) * s) / 48
			const a1 = mix(p0, p1, 0, t1, t)
			const a2 = mix(p1, p2, t1, t2, t)
			const a3 = mix(p2, p3, t2, t3, t)
			path.push(mix(mix(a1, a2, 0, t2, t), mix(a2, a3, t1, t3, t), t1, t2, t))
		}
	}
	return path
}

type Road = {
	xs: Float64Array
	zs: Float64Array
	dx: Float64Array
	dz: Float64Array
	curvature: Float64Array
	count: number
}

// Resample at even spacing, scaled to the requested length.
function resample(path: Point[], length: number): Road {
	const lengths = [0]
	for (let i = 1; i <= path.length; i++) {
		const [ax, az] = path[i - 1]
		const [bx, bz] = path[i % path.length]
		lengths.push(lengths[i - 1] + Math.hypot(bx - ax, bz - az))
	}
	const scale = length / lengths.at(-1)!
	const count = Math.round(length / STEP)
	const xs = new Float64Array(count)
	const zs = new Float64Array(count)
	let segment = 0
	for (let i = 0; i < count; i++) {
		const target = (i * STEP) / scale
		while (lengths[segment + 1] < target) segment++
		const blend =
			(target - lengths[segment]) / (lengths[segment + 1] - lengths[segment])
		const [ax, az] = path[segment]
		const [bx, bz] = path[(segment + 1) % path.length]
		xs[i] = (ax + (bx - ax) * blend) * scale
		zs[i] = (az + (bz - az) * blend) * scale
	}
	const dx = new Float64Array(count)
	const dz = new Float64Array(count)
	for (let i = 0; i < count; i++) {
		const a = (i - 2 + count) % count
		const b = (i + 2) % count
		const size = Math.hypot(xs[b] - xs[a], zs[b] - zs[a])
		dx[i] = (xs[b] - xs[a]) / size
		dz[i] = (zs[b] - zs[a]) / size
	}
	const curvature = new Float64Array(count)
	for (let i = 0; i < count; i++) {
		const a = (i - 2 + count) % count
		const b = (i + 2) % count
		// Heading is atan2(dx, dz). Seen from behind, a right turn lowers it.
		curvature[i] =
			Math.atan2(dx[a] * dz[b] - dz[a] * dx[b], dx[a] * dx[b] + dz[a] * dz[b]) /
			(4 * STEP)
	}
	return { xs, zs, dx, dz, curvature, count }
}

function acceptable(road: Road): boolean {
	const { xs, zs, curvature, count } = road
	if (curvature.some((value) => Math.abs(value) > 1 / MIN_RADIUS)) return false
	// Parts of the loop that are far apart along the road must not touch.
	for (let i = 0; i < count; i += 4) {
		for (let j = i + 4; j < count; j += 4) {
			const apart = Math.min(j - i, count - j + i) * STEP
			if (apart < CLEARANCE * 2.2) continue
			if (Math.hypot(xs[i] - xs[j], zs[i] - zs[j]) < CLEARANCE) return false
		}
	}
	return true
}

function build(seed: number): Course {
	const next = random(seed)
	let road = resample(outline(next), 540 + next() * 100)
	for (let attempt = 0; attempt < 80 && !acceptable(road); attempt++)
		road = resample(outline(next), 540 + next() * 100)
	return finish(seed, next, road)
}

function finish(seed: number, next: () => number, road: Road): Course {
	const { count } = road
	const length = count * STEP
	// Start on the calmest stretch, so the grid launches down a straight.
	const window = Math.round(40 / STEP)
	let start = 0
	let calmest = Infinity
	for (let i = 0; i < count; i += 4) {
		let worst = 0
		for (let k = -window / 2; k < window; k += 2)
			worst = Math.max(worst, Math.abs(road.curvature[(i + k + count) % count]))
		if (worst < calmest) {
			calmest = worst
			start = i
		}
	}
	const at = (distance: number, lane = 0): RoadPoint => {
		const position = (((distance % length) + length) % length) / STEP
		const lo = Math.floor(position)
		const a = (start + lo) % count
		const b = (start + lo + 1) % count
		const blend = position - lo
		const mix = (values: Float64Array) =>
			values[a] + (values[b] - values[a]) * blend
		const ddx = mix(road.dx)
		const ddz = mix(road.dz)
		const size = Math.hypot(ddx, ddz)
		return {
			// Positive lanes are on the right as the chase camera sees the road.
			x: mix(road.xs) - (lane * ddz) / size,
			z: mix(road.zs) + (lane * ddx) / size,
			heading: Math.atan2(ddx, ddz),
			curvature: mix(road.curvature),
		}
	}

	const sections = Math.ceil(length / SECTION)
	const rails = Array.from({ length: sections }, (_, section) => {
		const middle = (section + 0.5) * SECTION
		// The grid and the run-up to the line are always guarded.
		if (middle < 90 || middle > length - 30) return { left: true, right: true }
		const bend = at(middle).curvature
		// The outside of a bend is more often railed than the inside.
		const outside = bend > 0 ? "left" : "right"
		const guard = (side: "left" | "right") =>
			next() < (Math.abs(bend) > 0.03 && side === outside ? 0.6 : 0.3)
		return { left: guard("left"), right: guard("right") }
	})

	const panels: Panel[] = []
	for (let distance = 80; distance < length - 40;) {
		if (Math.abs(at(distance).curvature) < 0.025) {
			panels.push({ distance, lane: Math.round(next() * 2 - 1) * 1.7 })
			distance += 50 + next() * 40
		} else distance += 6
	}

	let minX = Infinity
	let maxX = -Infinity
	let minZ = Infinity
	let maxZ = -Infinity
	for (let i = 0; i < count; i++) {
		minX = Math.min(minX, road.xs[i])
		maxX = Math.max(maxX, road.xs[i])
		minZ = Math.min(minZ, road.zs[i])
		maxZ = Math.max(maxZ, road.zs[i])
	}

	return {
		seed,
		length,
		panels,
		bounds: {
			x: (minX + maxX) / 2,
			z: (minZ + maxZ) / 2,
			radius: Math.hypot(maxX - minX, maxZ - minZ) / 2,
		},
		at,
		railed(distance, side) {
			const wrapped = ((distance % length) + length) % length
			const section = rails[Math.floor(wrapped / SECTION) % sections]
			return side < 0 ? section.left : section.right
		},
		locate(x, z, near) {
			let best = near
			let closest = Infinity
			for (let offset = -12; offset <= 12; offset += STEP) {
				const point = at(near + offset)
				const gap = (point.x - x) ** 2 + (point.z - z) ** 2
				if (gap < closest) {
					closest = gap
					best = near + offset
				}
			}
			// Refine within the nearest step by projecting onto the tangent.
			const point = at(best)
			const forward =
				Math.sin(point.heading) * (x - point.x) +
				Math.cos(point.heading) * (z - point.z)
			const distance = best + Math.max(-STEP, Math.min(STEP, forward))
			const center = at(distance)
			return {
				distance,
				lane:
					Math.sin(center.heading) * (z - center.z) -
					Math.cos(center.heading) * (x - center.x),
			}
		},
	}
}

const courses = new Map<number, Course>()
export function courseFor(seed: number): Course {
	let course = courses.get(seed)
	if (!course) {
		course = build(seed)
		courses.set(seed, course)
		if (courses.size > 16) courses.delete(courses.keys().next().value!)
	}
	return course
}
