const TAU = Math.PI * 2
const SAMPLES = 768
export const HALF_WIDTH = 3.1
export const SHOULDER_WIDTH = 0.35
// Keep the tightest bend's radius wider than the shoulder.
const BEND = 1.6

function centerline(angle: number) {
	const dx = 23 * Math.cos(angle) + 9 * Math.cos(2 * angle)
	const dz = -16 * Math.sin(angle) - 3 * BEND * Math.sin(3 * angle)
	const ddx = -23 * Math.sin(angle) - 18 * Math.sin(2 * angle)
	const ddz = -16 * Math.cos(angle) - 9 * BEND * Math.cos(3 * angle)
	const length = Math.hypot(dx, dz)
	return {
		x: 23 * Math.sin(angle) + 4.5 * Math.sin(2 * angle),
		z: 16 * Math.cos(angle) + BEND * Math.cos(3 * angle),
		dx: dx / length,
		dz: dz / length,
		curvature: (dz * ddx - dx * ddz) / length ** 3,
	}
}

const distances = [0]
let previous = centerline(0)
for (let i = 1; i <= SAMPLES; i++) {
	const next = centerline((i * TAU) / SAMPLES)
	distances.push(
		distances[i - 1] + Math.hypot(next.x - previous.x, next.z - previous.z),
	)
	previous = next
}
export const COURSE_LENGTH = distances[SAMPLES]

export function roadAt(progress: number, lane = 0) {
	const distance = ((progress % COURSE_LENGTH) + COURSE_LENGTH) % COURSE_LENGTH
	let lo = 0
	let hi = SAMPLES
	while (hi - lo > 1) {
		const mid = (hi + lo) >> 1
		if (distances[mid] <= distance) lo = mid
		else hi = mid
	}
	const blend = (distance - distances[lo]) / (distances[hi] - distances[lo])
	const { x, z, dx, dz, curvature } = centerline(((lo + blend) * TAU) / SAMPLES)
	return {
		x: x + lane * dz,
		z: z - lane * dx,
		heading: Math.atan2(dx, dz),
		curvature,
	}
}
