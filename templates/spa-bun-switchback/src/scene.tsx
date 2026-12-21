import { useGetter, type SpaElement } from "@atom.io/spa"
import { getState } from "atom.io"
import {
	AmbientLight,
	BoxGeometry,
	Canvas,
	DirectionalLight,
	Group,
	Mesh,
	SphereGeometry,
} from "@atom.io/spa/three"
import {
	BoxGeometry as ThreeBox,
	BufferGeometry,
	Color,
	DoubleSide,
	Float32BufferAttribute,
	Fog,
	Group as ThreeGroup,
	InstancedMesh,
	Matrix4,
	Mesh as ThreeMesh,
	type MeshToonMaterial,
	PerspectiveCamera,
	PlaneGeometry,
	Vector3,
	type Object3D,
	type Scene,
} from "three"
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js"

import { connectionAtom, displayDrivers } from "./client.ts"
import {
	courseFor,
	EDGE,
	HALF_WIDTH,
	PANEL_HALF_WIDTH,
	PANEL_LENGTH,
	random,
	type Course,
} from "./course.ts"
import { Hud } from "./hud.ts"
import { Toon, toonMaterial } from "./look.tsx"
import { SpeedLines } from "./speed-lines.ts"
import { DROP, GRID, RECOVERY, type Driver } from "./race.ts"
import {
	cameraAtom,
	kartColorSelectors,
	raceAtom,
	viewportAtom,
} from "./state.ts"

// A strip of road surface between two lane offsets, or a wall standing on
// one offset when a height is given.
function ribbon(
	course: Course,
	from: number,
	to: number,
	left: number,
	right: number,
	y: number,
	height = 0,
): BufferGeometry {
	const count = Math.max(1, Math.ceil((to - from) * 2))
	const vertices: number[] = []
	const uvs: number[] = []
	const index: number[] = []
	for (let i = 0; i <= count; i++) {
		const progress = from + ((to - from) * i) / count
		if (height) {
			const { x, z } = course.at(progress, left)
			vertices.push(x, y, z, x, y + height, z)
			uvs.push(progress / 4, 0, progress / 4, height / 4)
		} else {
			for (const lane of [left, right]) {
				const { x, z } = course.at(progress, lane)
				vertices.push(x, y, z)
				// Noise is measured in meters, so it keeps its scale along the whole loop.
				uvs.push(lane / 4, progress / 4)
			}
		}
		if (i < count) {
			const a = 2 * i
			index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2)
		}
	}
	const geometry = new BufferGeometry()
	geometry.setAttribute("position", new Float32BufferAttribute(vertices, 3))
	geometry.setAttribute("uv", new Float32BufferAttribute(uvs, 2))
	geometry.setIndex(index)
	geometry.computeVertexNormals()
	return geometry
}

const BLOCK_COLORS = [
	"#ffd3e4",
	"#dcd0ff",
	"#c9ecff",
	"#fff0b3",
	"#cdf3dc",
	"#ffdcc8",
]
// The road runs across rooftops high above the street.
const STREET = -46
const SLAB = 0.7

function installCourse(scene: Scene, course: Course): () => void {
	// Spring pastels: a pale sky over a mint street, with a lilac road.
	scene.background = new Color("#d4ecff")
	scene.fog = new Fog("#d4ecff", 70, 330)
	const group = new ThreeGroup()
	const asphalt = toonMaterial({ color: "#ddd2f2", side: DoubleSide })
	const shoulder = toonMaterial({ color: "#ffc8dd", side: DoubleSide })
	const slab = toonMaterial({ color: "#c9bce6", side: DoubleSide })
	const rail = toonMaterial({ color: "#fff8ea", side: DoubleSide })
	const marking = {
		side: DoubleSide,
		polygonOffset: true,
		polygonOffsetFactor: -1,
		polygonOffsetUnits: -2,
	}
	const painted = toonMaterial({ color: "#ffffff", ...marking })
	const yellow = toonMaterial({ color: "#ffd56e", ...marking })
	const boost = toonMaterial({
		color: "#8ff5e4",
		emissive: "#5fe8d6",
		emissiveIntensity: 0.55,
		...marking,
	})
	// Tall walls repeat the grain more vertically so it is not stretched into streaks.
	const block = toonMaterial({}, [3, 10])
	const street = toonMaterial({ color: "#c4eed4" }, [120, 120])
	const materials = [
		asphalt,
		shoulder,
		slab,
		rail,
		painted,
		yellow,
		boost,
		block,
		street,
	]
	const geometries = new Set<BufferGeometry>()
	const strips = new Map<MeshToonMaterial, BufferGeometry[]>()
	const strip = (material: MeshToonMaterial, ...args: RibbonArgs) => {
		const pieces = strips.get(material) ?? []
		pieces.push(ribbon(course, ...args))
		strips.set(material, pieces)
	}
	const { length } = course
	strip(shoulder, 0, length, -EDGE, -HALF_WIDTH, 0.055)
	strip(shoulder, 0, length, HALF_WIDTH, EDGE, 0.055)
	strip(asphalt, 0, length, -HALF_WIDTH, HALF_WIDTH, 0.055)
	// The road is a thick slab, so its open edges read as drops.
	strip(slab, 0, length, -EDGE, EDGE, 0.055 - SLAB)
	for (const side of [-1, 1]) {
		strip(slab, 0, length, side * EDGE, 0, 0.055 - SLAB, SLAB)
		const edge = side * (HALF_WIDTH - 0.26)
		strip(yellow, 0, length, edge - 0.035, edge + 0.035, 0.062)
	}
	// Rails guard some stretches; everywhere else the edge is open.
	for (const side of [-1, 1] as const) {
		let from: number | undefined
		for (let distance = 0; distance <= length; distance += 1) {
			const guarded = distance < length && course.railed(distance, side)
			if (guarded && from === undefined) from = distance
			if (!guarded && from !== undefined) {
				strip(rail, from, distance, side * (EDGE - 0.08), 0, 0.055, 0.5)
				strip(rail, from, distance, side * (EDGE + 0.04), 0, 0.055, 0.5)
				strip(
					rail,
					from,
					distance,
					side * (EDGE - 0.08),
					side * (EDGE + 0.04),
					0.555,
				)
				from = undefined
			}
		}
	}
	for (let to = 2; to < length - 0.8; to += 3.5)
		strip(painted, to - 0.8, to, -0.045, 0.045, 0.063)
	for (let i = 0; i < 12; i++) {
		const left = -HALF_WIDTH + (i * HALF_WIDTH) / 6
		strip(
			painted,
			i % 2 ? 0 : -0.28,
			i % 2 ? 0.28 : 0,
			left,
			left + HALF_WIDTH / 6,
			0.067,
		)
	}
	for (const panel of course.panels) {
		const left = panel.lane - PANEL_HALF_WIDTH
		const right = panel.lane + PANEL_HALF_WIDTH
		strip(
			boost,
			panel.distance,
			panel.distance + PANEL_LENGTH,
			left,
			right,
			0.066,
		)
		for (let bar = 0.5; bar < PANEL_LENGTH; bar += 0.9)
			strip(
				painted,
				panel.distance + bar,
				panel.distance + bar + 0.22,
				left + 0.18,
				right - 0.18,
				0.07,
			)
	}
	for (const [material, pieces] of strips) {
		const geometry = mergeGeometries(pieces)
		for (const piece of pieces) piece.dispose()
		geometries.add(geometry)
		group.add(new ThreeMesh(geometry, material))
	}

	// Towers hold the road up, and a city of rooftops fills the drop around it.
	const track: { x: number; z: number }[] = []
	for (let distance = 0; distance < length; distance += 4)
		track.push(course.at(distance))
	const clearance = (x: number, z: number) =>
		Math.min(...track.map((point) => Math.hypot(point.x - x, point.z - z)))
	const next = random(course.seed ^ 0x5eed)
	const towers: {
		x: number
		z: number
		width: number
		depth: number
		top: number
		turn: number
	}[] = []
	for (let distance = 6; distance < length; distance += 15) {
		const point = course.at(distance)
		towers.push({
			x: point.x,
			z: point.z,
			width: 4.5,
			depth: 5,
			top: -SLAB - 0.1,
			turn: point.heading,
		})
	}
	const reach = course.bounds.radius + 150
	for (let gx = -reach; gx <= reach; gx += 24) {
		for (let gz = -reach; gz <= reach; gz += 24) {
			const x = course.bounds.x + gx + (next() - 0.5) * 14
			const z = course.bounds.z + gz + (next() - 0.5) * 14
			const gap = clearance(x, z)
			const width = 8 + next() * 10
			if (gap < width * 0.75 + EDGE + 3) continue
			// Rooftops near the road stay below it; the far ones tower over the city.
			const top =
				gap < 70
					? -5 - next() * 24
					: gap < 140
						? -8 + next() * 18
						: 8 + next() * 46
			towers.push({
				x,
				z,
				width,
				depth: 8 + next() * 10,
				top,
				turn: next() * Math.PI,
			})
		}
	}
	const box = new ThreeBox(1, 1, 1)
	geometries.add(box)
	const blocks = new InstancedMesh(box, block, towers.length)
	const transform = new Matrix4()
	for (const [index, tower] of towers.entries()) {
		const height = tower.top - STREET
		transform
			.makeRotationY(tower.turn)
			.scale(new Vector3(tower.width, height, tower.depth))
			.setPosition(tower.x, STREET + height / 2, tower.z)
		blocks.setMatrixAt(index, transform)
		blocks.setColorAt(
			index,
			new Color(BLOCK_COLORS[(index * 5) % BLOCK_COLORS.length]),
		)
	}
	group.add(blocks)
	const size = (course.bounds.radius + 400) * 2
	const ground = new ThreeMesh(new PlaneGeometry(size, size), street)
	ground.rotation.x = -Math.PI / 2
	ground.position.set(course.bounds.x, STREET, course.bounds.z)
	group.add(ground)
	scene.add(group)
	return () => {
		group.removeFromParent()
		blocks.dispose()
		for (const geometry of geometries) geometry.dispose()
		for (const material of materials) material.dispose()
		ground.geometry.dispose()
	}
}
type RibbonArgs = [
	from: number,
	to: number,
	left: number,
	right: number,
	y: number,
	height?: number,
]

// A low-poly bubble car: a domed egg with a front-opening door,
// headlamps on the flanks, and a narrow-track pair of rear wheels.
const BODY = {
	y: 0.36,
	width: 0.4,
	top: 0.52,
	bottom: 0.27,
	nose: 0.68,
	tail: 0.54,
}
const CHROME = "#ffffff"

// Four quarters share their seams, so the dome can rise higher than the
// floor drops and the nose can run longer than the tail. A band keeps the
// part of the surface between two angles measured from the roof.
function Egg(props: {
	inflate?: number
	squeeze?: number
	band?: [from: number, to: number]
	material: () => SpaElement
}): SpaElement {
	const k = props.inflate ?? 1
	const squeeze = props.squeeze ?? 1
	const [from, to] = props.band ?? [0, Math.PI]
	const quarters = [BODY.nose, BODY.tail].flatMap((depth, half) =>
		[
			[0, Math.PI / 2, BODY.top],
			[Math.PI / 2, Math.PI, BODY.bottom],
		].flatMap(([low, high, height]) => {
			const start = Math.max(from, low)
			const end = Math.min(to, high)
			return end > start ? [{ half, depth, height, start, end, low }] : []
		}),
	)
	return (
		<Group position={[0, BODY.y, 0]}>
			{quarters.map(({ half, depth, height, start, end, low }) => (
				<Mesh
					key={`${half}:${low}`}
					scale={[BODY.width * k * squeeze, height * k, depth * k * squeeze]}
				>
					<SphereGeometry
						args={[1, 6, 4, half * Math.PI, Math.PI, start, end - start]}
					/>
					{props.material()}
				</Mesh>
			))}
		</Group>
	)
}

// An eight-sided drum with shallow capped ends reads as a small tire and hubcap.
function Wheel(props: { position: [number, number, number] }): SpaElement {
	return (
		<Group position={props.position} rotation={[0, 0, Math.PI / 2]}>
			<Mesh>
				<SphereGeometry
					args={[0.11, 8, 2, 0, Math.PI * 2, Math.PI / 2 - 0.42, 0.84]}
				/>
				<Toon color="#8a80a3" />
			</Mesh>
			<Mesh scale={[1, 0.42, 1]}>
				<SphereGeometry args={[0.1, 8, 2]} />
				<Toon color="#9a91b2" />
			</Mesh>
			<Mesh scale={[1, 0.9, 1]}>
				<SphereGeometry args={[0.05, 8, 2]} />
				<Toon color="#ffffff" />
			</Mesh>
		</Group>
	)
}

type KartNodes = { body: Object3D; balloon: Object3D }

// A balloon on a string lowers a fallen kart back onto the road.
function Balloon(props: { bind: (node: Object3D | null) => void }): SpaElement {
	return (
		<Group ref={props.bind} visible={false}>
			<Mesh position={[0, 0.95, 0]}>
				<BoxGeometry args={[0.015, 1.3, 0.015]} />
				<Toon color="#ffffff" />
			</Mesh>
			<Mesh position={[0, 1.95, 0]} scale={[1, 1.18, 1]}>
				<SphereGeometry args={[0.55, 8, 6]} />
				<Toon color="#ffb0c8" emissive="#ff8fb3" emissiveIntensity={0.25} />
			</Mesh>
		</Group>
	)
}

function Kart(props: {
	id: number
	bind: (id: number, nodes: KartNodes | null) => void
}): SpaElement {
	let body: Object3D | null = null
	let balloon: Object3D | null = null
	const update = () => {
		props.bind(props.id, body && balloon ? { body, balloon } : null)
	}
	const color = useGetter(kartColorSelectors, props.id)
	const paint = () => <Toon color={color()} />
	return (
		<Group
			ref={(node) => {
				body = node
				update()
			}}
			visible={false}
		>
			<Balloon
				bind={(node) => {
					balloon = node
					update()
				}}
			/>
			<Egg material={paint} />
			{/* Wraparound glass, including the windshield set into the door. */}
			<Egg
				inflate={1.012}
				band={[0.68, 1.14]}
				material={() => <Toon color="#dcefff" />}
			/>
			{/* Folding canvas roof: a narrower egg that only breaks the surface on top. */}
			<Egg
				inflate={1.07}
				squeeze={0.66}
				band={[0, 0.9]}
				material={() => <Toon color="#fff8ea" />}
			/>
			<Egg
				inflate={1.02}
				band={[1.4, 1.5]}
				material={() => <Toon color={CHROME} />}
			/>
			{[-1, 1].map((side) => (
				<Group key={`lamp:${side}`} position={[side * 0.3, 0.4, 0.44]}>
					<Mesh scale={[1, 1, 1.4]}>
						<SphereGeometry args={[0.07, 6, 4]} />
						{paint()}
					</Mesh>
					<Mesh position={[0, 0, 0.088]} scale={[1, 1, 0.45]}>
						<SphereGeometry args={[0.054, 6, 4]} />
						<Toon color="#fff8e1" emissive="#fff1c4" emissiveIntensity={0.7} />
					</Mesh>
				</Group>
			))}
			{[-1, 1].map((side) => (
				<Mesh key={`tail:${side}`} position={[side * 0.25, 0.4, -0.42]}>
					<SphereGeometry args={[0.045, 6, 4]} />
					<Toon color="#ff9fbd" emissive="#ff7aa6" emissiveIntensity={0.6} />
				</Mesh>
			))}
			{/* Door handle and bumpers. */}
			<Mesh position={[0, 0.44, 0.676]}>
				<BoxGeometry args={[0.16, 0.025, 0.03]} />
				<Toon color={CHROME} />
			</Mesh>
			<Mesh position={[0, 0.17, 0.5]}>
				<BoxGeometry args={[0.46, 0.04, 0.05]} />
				<Toon color={CHROME} />
			</Mesh>
			<Mesh position={[0, 0.19, -0.41]}>
				<BoxGeometry args={[0.38, 0.04, 0.05]} />
				<Toon color={CHROME} />
			</Mesh>
			<Wheel position={[-0.3, 0.1, 0.36]} />
			<Wheel position={[0.3, 0.1, 0.36]} />
			<Wheel position={[-0.09, 0.1, -0.36]} />
			<Wheel position={[0.09, 0.1, -0.36]} />
		</Group>
	)
}

export function RaceScene(props: {
	overlay: (hud: Hud, camera: PerspectiveCamera, own?: Driver) => void
}): SpaElement {
	const pose = useGetter(cameraAtom)
	const player = useGetter(connectionAtom)
	const size = useGetter(viewportAtom)
	const karts = new Map<number, KartNodes>()
	const hud = new Hud()
	const lines = new SpeedLines()
	// Smoothed acceleration drives the camera's pull-back, its FOV, and the streaks.
	let lastSpeed: number | undefined
	let surge = 0
	let rush = 0
	let host: HTMLElement
	let initial = true
	let viewAzimuth = 0
	let installed: { seed: number; remove: () => void } | undefined
	const goal = new Vector3()
	const aim = new Vector3()
	const look = new Vector3()
	return (
		<div
			class="scene"
			ref={(element) => {
				if (element) host = element
			}}
		>
			<Canvas
				width={size().width}
				height={size().height}
				dpr={[1, 2]}
				onError={() => {
					host.setAttribute("data-webgl", "unavailable")
				}}
				onCreated={({ scene, renderer, camera }) => {
					if (camera instanceof PerspectiveCamera) {
						camera.near = 0.45
						camera.far = 420
						camera.updateProjectionMatrix()
					}
					renderer.domElement.dataset.renderer = "webgl"
					renderer.domElement.setAttribute(
						"aria-label",
						"Three-dimensional race",
					)
					scene.add(hud.group, lines.group)
					return () => {
						installed?.remove()
						installed = undefined
						hud.dispose()
						lines.dispose()
					}
				}}
				onFrame={({ scene, camera, delta }) => {
					const { seed } = getState(raceAtom)
					if (installed?.seed !== seed) {
						installed?.remove()
						installed = { seed, remove: installCourse(scene, courseFor(seed)) }
						initial = true
					}
					const course = courseFor(seed)
					const id = player().id
					const drivers = displayDrivers(id)
					for (const [driverId, { body, balloon }] of karts) {
						const driver = drivers.find((entry) => entry.id === driverId)
						body.visible = !!driver
						if (!driver) continue
						const dropping = driver.fall > RECOVERY - DROP
						const side =
							driver.vx * Math.cos(driver.heading) -
							driver.vz * Math.sin(driver.heading)
						body.position.set(driver.x, driver.y + 0.07, driver.z)
						body.rotation.set(
							// A falling kart tips nose-down as it tumbles.
							dropping ? (RECOVERY - driver.fall) * 0.07 : 0,
							driver.heading,
							dropping ? 0 : side * 0.02,
							"YXZ",
						)
						balloon.visible = driver.fall > 0 && !dropping
					}
					const own = drivers.find((driver) => driver.id === id)
					// Portrait screens see less road to the sides, so the camera backs off.
					const narrow = Math.max(0, 1 - size().width / size().height)
					const racing = getState(raceAtom).phase === "racing"
					const moving = racing && own && !own.fall
					const speed = moving ? own.speed : 0
					const change =
						lastSpeed === undefined || delta <= 0
							? 0
							: (speed - lastSpeed) / delta
					lastSpeed = speed
					surge += (change - surge) * (1 - Math.exp(-delta * 4))
					const push = Math.max(0, Math.min(6, surge))
					const boosting = moving && own.boost > 0
					rush +=
						(Math.max(Math.min(1, (push - 0.6) / 3.5), boosting ? 0.85 : 0) -
							rush) *
						(1 - Math.exp(-delta * 6))
					// Accelerating pulls the camera back and widens the view.
					const follow =
						pose().follow *
						(1 + narrow * 0.6) *
						(1 + push * 0.035 + speed * 0.005 + (boosting ? 0.08 : 0))
					const height = pose().height * (1 + narrow * 0.35)
					const start = course.at(-0.25)
					const kart = own ?? { x: start.x, y: 0, z: start.z, fall: 0 }
					const dropping = kart.fall > RECOVERY - DROP
					// Follow the direction of travel, so slides and bumps read as motion.
					const travel =
						own && own.speed > 3
							? Math.atan2(own.vx, own.vz)
							: (own?.heading ?? start.heading)
					const turn = Math.atan2(
						Math.sin(travel - viewAzimuth),
						Math.cos(travel - viewAzimuth),
					)
					viewAzimuth = initial
						? travel
						: viewAzimuth + turn * (1 - Math.exp(-delta * 6))
					// While a kart drops, the camera waits at the edge and watches it go.
					if (!dropping)
						goal.set(
							kart.x - Math.sin(viewAzimuth) * follow,
							height + Math.max(0, kart.y),
							kart.z - Math.cos(viewAzimuth) * follow,
						)
					aim.set(
						kart.x + (dropping ? 0 : Math.sin(viewAzimuth) * 7),
						kart.y + 0.48,
						kart.z + (dropping ? 0 : Math.cos(viewAzimuth) * 7),
					)
					const blend = initial ? 1 : 1 - Math.exp(-delta * 9)
					camera.position.lerp(goal, blend)
					look.lerp(aim, blend)
					camera.lookAt(look)
					initial = false
					if (camera instanceof PerspectiveCamera) {
						const fov =
							50 +
							Math.max(0, Math.min(16, speed - 8)) * 0.45 +
							push * 0.8 +
							(boosting ? 4 : 0)
						camera.fov += (fov - camera.fov) * (1 - Math.exp(-delta * 4))
						camera.updateProjectionMatrix()
						lines.update(camera, rush, delta)
						props.overlay(hud, camera, own)
					}
				}}
			>
				<AmbientLight color="#ffffff" intensity={1} />
				<DirectionalLight
					color="#fff4e6"
					position={[-12, 10, 8]}
					intensity={2.4}
				/>
				{Array.from({ length: GRID }, (_, id) => (
					<Kart
						key={id}
						id={id}
						bind={(index, nodes) => {
							if (nodes) karts.set(index, nodes)
							else karts.delete(index)
						}}
					/>
				))}
			</Canvas>
			<p class="webgl-error" role="status">
				This view requires WebGL 2.
			</p>
		</div>
	)
}
