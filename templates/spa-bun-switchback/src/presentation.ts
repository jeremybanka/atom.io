import { drive, TICK_MS, type Driver, type Input, type Race } from "./race.ts"

const INTERPOLATION_DELAY = 4 // Server snapshots arrive every two simulation ticks.
const MAX_PREDICTION = 5

function blendDriver(a: Driver, b: Driver, weight: number): Driver {
	const blend = (from: number, to: number) => from + (to - from) * weight
	return {
		...b,
		distance: blend(a.distance, b.distance),
		lane: blend(a.lane, b.lane),
		lateral: blend(a.lateral, b.lateral),
		yaw: blend(a.yaw, b.yaw),
		slip: blend(a.slip, b.slip),
		speed: blend(a.speed, b.speed),
	}
}

export class RacePresentation {
	private snapshots: Race[] = []
	private clock = 0
	private lastArrival = 0
	private lastFrame: number | undefined
	private local: Driver | undefined

	receive(race: Race, now: number): void {
		const previous = this.snapshots.at(-1)
		if (previous && previous.round === race.round && race.tick <= previous.tick)
			return
		if (!previous || previous.round !== race.round) {
			this.snapshots = []
			this.clock = race.tick
			this.lastFrame = now
			this.local = undefined
		}
		this.lastArrival = now
		this.snapshots.push(race)
		if (this.snapshots.length > 12) this.snapshots.shift()
	}

	frame(
		now: number,
		localId: number,
		input: Input,
		pending: readonly Input[],
	): Driver[] {
		const latest = this.snapshots.at(-1)
		if (!latest) return []
		const elapsed = Math.max(0, now - (this.lastFrame ?? now))
		this.lastFrame = now
		// Follow the server's clock gradually. Packet arrivals never move render time backwards.
		const advance = elapsed / TICK_MS
		const estimate =
			latest.tick + Math.min(MAX_PREDICTION, (now - this.lastArrival) / TICK_MS)
		const error = estimate - this.clock - advance
		const adjustment = Math.max(
			-advance * 0.2,
			Math.min(advance * 0.2, error * 0.08),
		)
		this.clock = Math.min(
			latest.tick + MAX_PREDICTION,
			this.clock + advance + adjustment,
		)
		if (latest.phase !== "racing") {
			this.local = undefined
			return latest.drivers
		}

		const target = this.clock - INTERPOLATION_DELAY
		const next = this.snapshots.findIndex((sample) => sample.tick >= target)
		const later = next < 0 ? latest : this.snapshots[next]
		const earlier = next <= 0 ? later : this.snapshots[next - 1]
		const mix =
			earlier === later
				? 1
				: (target - earlier.tick) / (later.tick - earlier.tick)
		return latest.drivers.map((driver) => {
			if (driver.id !== localId) {
				const after = later.drivers.find(({ id }) => id === driver.id) ?? driver
				const before =
					earlier.drivers.find(({ id }) => id === driver.id) ?? after
				return blendDriver(before, after, mix)
			}
			if (driver.finished) return driver
			// Predict by simulation ticks. Outgoing input and snapshot rates can differ.
			const prediction = Math.min(
				MAX_PREDICTION,
				Math.max(0, this.clock - latest.tick + 1),
			)
			const fullSteps = Math.floor(prediction)
			let pose = driver
			for (let step = 0; step < fullSteps; step++)
				pose = drive(pose, pending[step] ?? input)
			pose = blendDriver(
				pose,
				drive(pose, pending[fullSteps] ?? input),
				prediction - fullSteps,
			)
			if (this.local?.id === localId) {
				pose = blendDriver(this.local, pose, 1 - Math.exp(-elapsed / 53))
				// Corrections can briefly slow a kart without an on-screen rewind.
				pose.distance = Math.max(this.local.distance, pose.distance)
			}
			this.local = pose
			return pose
		})
	}
}
