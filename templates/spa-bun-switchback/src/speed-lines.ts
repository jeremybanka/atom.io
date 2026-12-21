import {
	BufferGeometry,
	DoubleSide,
	BufferAttribute,
	Group,
	Mesh,
	MeshBasicMaterial,
	type PerspectiveCamera,
} from "three"

import { random } from "./course.ts"

const STREAKS = 44
const DEPTH = 1.2

/** Thin white wedges that rush outward along the screen edges under acceleration. */
export class SpeedLines {
	readonly group = new Group()
	private readonly positions = new Float32Array(STREAKS * 9)
	private readonly geometry = new BufferGeometry()
	private readonly material = new MeshBasicMaterial({
		color: "#ffffff",
		transparent: true,
		opacity: 0,
		depthTest: false,
		depthWrite: false,
		side: DoubleSide,
	})
	private readonly streaks: {
		angle: number
		phase: number
		pace: number
		length: number
		width: number
	}[]
	private travel = 0

	constructor() {
		const next = random(0x5bee_d11e)
		this.streaks = Array.from({ length: STREAKS }, (_, i) => ({
			angle: ((i + next() * 0.8) / STREAKS) * Math.PI * 2,
			phase: next(),
			pace: 0.7 + next() * 0.6,
			length: 0.12 + next() * 0.16,
			width: 0.004 + next() * 0.006,
		}))
		// A plain BufferAttribute shares the array, so per-frame writes reach the GPU.
		this.geometry.setAttribute(
			"position",
			new BufferAttribute(this.positions, 3),
		)
		const mesh = new Mesh(this.geometry, this.material)
		mesh.frustumCulled = false
		// The HUD panels draw at 10,000 and stay on top of the streaks.
		mesh.renderOrder = 9_000
		this.group.add(mesh)
	}

	/** Intensity runs from 0 (hidden) to 1 (full rush). */
	update(camera: PerspectiveCamera, intensity: number, delta: number): void {
		this.group.position.copy(camera.position)
		this.group.quaternion.copy(camera.quaternion)
		this.material.opacity = intensity * 0.6
		this.group.visible = intensity > 0.01
		if (!this.group.visible) return
		this.travel += delta * (1.4 + intensity * 1.8)
		const halfHeight = DEPTH * Math.tan((camera.fov * Math.PI) / 360)
		const halfWidth = halfHeight * camera.aspect
		for (const [i, streak] of this.streaks.entries()) {
			const x = Math.cos(streak.angle)
			const y = Math.sin(streak.angle)
			// The distance from the center to the screen edge in this direction.
			const edge = Math.min(
				halfWidth / Math.max(Math.abs(x), 1e-6),
				halfHeight / Math.max(Math.abs(y), 1e-6),
			)
			const sweep = (this.travel * streak.pace + streak.phase) % 1
			const inner = edge * (0.7 + sweep * 0.45)
			const outer = inner + edge * streak.length
			const width = edge * streak.width
			const at = 9 * i
			this.positions.set(
				[
					x * inner,
					y * inner,
					-DEPTH,
					x * outer - y * width,
					y * outer + x * width,
					-DEPTH,
					x * outer + y * width,
					y * outer - x * width,
					-DEPTH,
				],
				at,
			)
		}
		this.geometry.getAttribute("position").needsUpdate = true
	}

	dispose(): void {
		this.group.removeFromParent()
		this.geometry.dispose()
		this.material.dispose()
	}
}
