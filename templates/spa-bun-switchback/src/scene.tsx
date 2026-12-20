import { useGetter, type SpaElement } from "@atom.io/spa"
import {
	AmbientLight,
	BoxGeometry,
	Canvas,
	DirectionalLight,
	Group,
	Mesh,
	MeshStandardMaterial,
	SphereGeometry,
} from "@atom.io/spa/three"
import {
	BoxGeometry as ThreeBox,
	BufferGeometry,
	Color,
	DoubleSide,
	Float32BufferAttribute,
	Fog,
	GridHelper,
	Group as ThreeGroup,
	InstancedMesh,
	Matrix4,
	Mesh as ThreeMesh,
	MeshBasicMaterial,
	MeshStandardMaterial as StandardMaterial,
	PerspectiveCamera,
	PlaneGeometry,
	Vector3,
	type Object3D,
	type Scene,
} from "three"
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js"

import { connectionAtom, displayDrivers } from "./client.ts"
import { COURSE_LENGTH, HALF_WIDTH, roadAt, SHOULDER_WIDTH } from "./course.ts"
import { Hud } from "./hud.ts"
import { GRID, type Driver } from "./race.ts"
import { cameraAtom, kartColorSelectors, viewportAtom } from "./state.ts"

function ribbon(
	from: number,
	to: number,
	left: number,
	right: number,
	y: number,
): BufferGeometry {
	const count = Math.max(1, Math.ceil((to - from) * 3))
	const vertices: number[] = []
	const index: number[] = []
	for (let i = 0; i <= count; i++) {
		const progress = from + ((to - from) * i) / count
		for (const lane of [left, right]) {
			const { x, z } = roadAt(progress, lane)
			vertices.push(x, y, z)
		}
		if (i < count) {
			const a = 2 * i
			index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2)
		}
	}
	const geometry = new BufferGeometry()
	geometry.setAttribute("position", new Float32BufferAttribute(vertices, 3))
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

function installCourse(scene: Scene): () => void {
	// Spring pastels: a pale sky over a mint meadow, with a lilac road.
	scene.background = new Color("#d4ecff")
	scene.fog = new Fog("#d4ecff", 60, 190)
	const group = new ThreeGroup()
	const asphalt = new StandardMaterial({
		color: "#ddd2f2",
		side: DoubleSide,
		roughness: 0.97,
	})
	const shoulder = new MeshBasicMaterial({ color: "#ffc8dd", side: DoubleSide })
	const marking = {
		side: DoubleSide,
		polygonOffset: true,
		polygonOffsetFactor: -1,
		polygonOffsetUnits: -2,
	}
	const painted = new MeshBasicMaterial({ color: "#ffffff", ...marking })
	const yellow = new MeshBasicMaterial({ color: "#ffd56e", ...marking })
	const pale = new MeshBasicMaterial({ color: "#ffffff", ...marking })
	const block = new StandardMaterial({ roughness: 0.9 })
	const geometries = new Set<BufferGeometry>()
	const strips = new Map<
		MeshBasicMaterial | StandardMaterial,
		BufferGeometry[]
	>()
	const strip = (
		from: number,
		to: number,
		left: number,
		right: number,
		y: number,
		material: MeshBasicMaterial | StandardMaterial,
	) => {
		const pieces = strips.get(material) ?? []
		pieces.push(ribbon(from, to, left, right, y))
		strips.set(material, pieces)
	}
	strip(
		0,
		COURSE_LENGTH,
		-HALF_WIDTH - SHOULDER_WIDTH,
		-HALF_WIDTH,
		0.055,
		shoulder,
	)
	strip(
		0,
		COURSE_LENGTH,
		HALF_WIDTH,
		HALF_WIDTH + SHOULDER_WIDTH,
		0.055,
		shoulder,
	)
	strip(0, COURSE_LENGTH, -HALF_WIDTH, HALF_WIDTH, 0.055, asphalt)
	for (const side of [-1, 1]) {
		const edge = side * (HALF_WIDTH - 0.26)
		strip(0, COURSE_LENGTH, edge - 0.035, edge + 0.035, 0.062, yellow)
	}
	for (let to = 2; to < COURSE_LENGTH - 0.8; to += 3.5)
		strip(to - 0.8, to, -0.045, 0.045, 0.063, painted)
	for (let i = 0; i < 12; i++) {
		const left = -HALF_WIDTH + (i * HALF_WIDTH) / 6
		strip(
			i % 2 ? 0 : -0.28,
			i % 2 ? 0.28 : 0,
			left,
			left + HALF_WIDTH / 6,
			0.067,
			pale,
		)
	}
	for (const [material, pieces] of strips) {
		const geometry = mergeGeometries(pieces)
		for (const piece of pieces) piece.dispose()
		geometries.add(geometry)
		group.add(new ThreeMesh(geometry, material))
	}
	// Two rings of tall blocks form a skyline: a near ring just clear of the
	// track, and a taller ring behind it that fills the gaps.
	const rings = [
		{ count: 30, x: 42, z: 33, width: 7, height: 14, spread: 14 },
		{ count: 28, x: 66, z: 56, width: 12, height: 30, spread: 22 },
	]
	const tower = new ThreeBox(1, 1, 1)
	geometries.add(tower)
	const towers = new InstancedMesh(
		tower,
		block,
		rings.reduce((total, ring) => total + ring.count, 0),
	)
	const transform = new Matrix4()
	let index = 0
	for (const [layer, ring] of rings.entries()) {
		for (let i = 0; i < ring.count; i++) {
			// A fixed hash varies each block without changing between visits.
			const jitter = (salt: number) =>
				((((index * 7919 + salt * 104729) % 1000) + 1000) % 1000) / 1000
			const angle =
				((i + layer * 0.5 + jitter(1) * 0.4) / ring.count) * Math.PI * 2
			const height = ring.height + jitter(2) * ring.spread
			const width = ring.width * (0.8 + jitter(3) * 0.6)
			transform
				.makeRotationY(-angle)
				.scale(new Vector3(width, height, ring.width * (0.8 + jitter(4) * 0.5)))
				.setPosition(
					Math.cos(angle) * ring.x,
					height / 2 - 0.25,
					Math.sin(angle) * ring.z,
				)
			towers.setMatrixAt(index, transform)
			towers.setColorAt(
				index,
				new Color(BLOCK_COLORS[(index * 5) % BLOCK_COLORS.length]),
			)
			index++
		}
	}
	group.add(towers)
	const meadow = new ThreeMesh(
		new PlaneGeometry(320, 320),
		new StandardMaterial({ color: "#c4eed4", roughness: 1 }),
	)
	meadow.rotation.x = -Math.PI / 2
	meadow.position.y = -0.03
	group.add(meadow)
	const ground = new GridHelper(320, 128, "#b1e3c6", "#bbe8cd")
	ground.position.y = -0.018
	group.add(ground)
	scene.add(group)
	return () => {
		group.removeFromParent()
		towers.dispose()
		for (const geometry of geometries) geometry.dispose()
		for (const material of [
			asphalt,
			shoulder,
			painted,
			yellow,
			pale,
			block,
			ground.material,
			meadow.material,
		])
			material.dispose()
		ground.geometry.dispose()
		meadow.geometry.dispose()
	}
}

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
const CHROME = { color: "#ffffff", metalness: 0.05, roughness: 0.35 }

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
				<MeshStandardMaterial color="#8a80a3" roughness={0.9} flatShading />
			</Mesh>
			<Mesh scale={[1, 0.42, 1]}>
				<SphereGeometry args={[0.1, 8, 2]} />
				<MeshStandardMaterial color="#9a91b2" roughness={0.8} flatShading />
			</Mesh>
			<Mesh scale={[1, 0.9, 1]}>
				<SphereGeometry args={[0.05, 8, 2]} />
				<MeshStandardMaterial color="#ffffff" roughness={0.45} flatShading />
			</Mesh>
		</Group>
	)
}

function Kart(props: {
	id: number
	bind: (id: number, node: Object3D | null) => void
}): SpaElement {
	const color = useGetter(kartColorSelectors, props.id)
	const paint = () => (
		<MeshStandardMaterial
			color={color()}
			roughness={0.42}
			metalness={0.08}
			flatShading
		/>
	)
	return (
		<Group
			ref={(node) => {
				props.bind(props.id, node)
			}}
			visible={false}
		>
			<Egg material={paint} />
			{/* Wraparound glass, including the windshield set into the door. */}
			<Egg
				inflate={1.012}
				band={[0.68, 1.14]}
				material={() => (
					<MeshStandardMaterial
						color="#dcefff"
						roughness={0.12}
						metalness={0.25}
						flatShading
					/>
				)}
			/>
			{/* Folding canvas roof: a narrower egg that only breaks the surface on top. */}
			<Egg
				inflate={1.07}
				squeeze={0.66}
				band={[0, 0.9]}
				material={() => (
					<MeshStandardMaterial color="#fff8ea" roughness={0.95} flatShading />
				)}
			/>
			<Egg
				inflate={1.02}
				band={[1.4, 1.5]}
				material={() => <MeshStandardMaterial {...CHROME} flatShading />}
			/>
			{[-1, 1].map((side) => (
				<Group key={`lamp:${side}`} position={[side * 0.3, 0.4, 0.44]}>
					<Mesh scale={[1, 1, 1.4]}>
						<SphereGeometry args={[0.07, 6, 4]} />
						{paint()}
					</Mesh>
					<Mesh position={[0, 0, 0.088]} scale={[1, 1, 0.45]}>
						<SphereGeometry args={[0.054, 6, 4]} />
						<MeshStandardMaterial
							color="#fff8e1"
							emissive="#fff1c4"
							emissiveIntensity={0.7}
						/>
					</Mesh>
				</Group>
			))}
			{[-1, 1].map((side) => (
				<Mesh key={`tail:${side}`} position={[side * 0.25, 0.4, -0.42]}>
					<SphereGeometry args={[0.045, 6, 4]} />
					<MeshStandardMaterial
						color="#ff9fbd"
						emissive="#ff7aa6"
						emissiveIntensity={0.6}
					/>
				</Mesh>
			))}
			{/* Door handle and bumpers. */}
			<Mesh position={[0, 0.44, 0.676]}>
				<BoxGeometry args={[0.16, 0.025, 0.03]} />
				<MeshStandardMaterial {...CHROME} />
			</Mesh>
			<Mesh position={[0, 0.17, 0.5]}>
				<BoxGeometry args={[0.46, 0.04, 0.05]} />
				<MeshStandardMaterial {...CHROME} />
			</Mesh>
			<Mesh position={[0, 0.19, -0.41]}>
				<BoxGeometry args={[0.38, 0.04, 0.05]} />
				<MeshStandardMaterial {...CHROME} />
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
	const karts = new Map<number, Object3D>()
	const hud = new Hud()
	let host: HTMLElement
	let initial = true
	let viewAzimuth = 0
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
						camera.far = 230
						camera.updateProjectionMatrix()
					}
					renderer.domElement.dataset.renderer = "webgl"
					renderer.domElement.setAttribute(
						"aria-label",
						"Three-dimensional race",
					)
					const removeCourse = installCourse(scene)
					scene.add(hud.group)
					return () => {
						removeCourse()
						hud.dispose()
					}
				}}
				onFrame={({ camera, delta }) => {
					const id = player().id
					const drivers = displayDrivers(id)
					for (const [driverId, kart] of karts) {
						const driver = drivers.find((entry) => entry.id === driverId)
						kart.visible = !!driver
						if (!driver) continue
						const point = roadAt(driver.distance, driver.lane)
						kart.position.set(point.x, 0.07, point.z)
						kart.rotation.set(
							0,
							point.heading + driver.yaw + driver.slip,
							-driver.lateral * 0.018,
							"YXZ",
						)
					}
					const own = drivers.find((driver) => driver.id === id)
					// Portrait screens see less road to the sides, so the camera backs off and tracks the kart's lane.
					const narrow = Math.max(0, 1 - size().width / size().height)
					const follow = pose().follow * (1 + narrow * 0.6)
					const height = pose().height * (1 + narrow * 0.35)
					const distance = own?.distance ?? -0.25
					const point = roadAt(
						distance,
						(own?.lane ?? 0) * (0.68 + narrow * 0.3),
					)
					const ahead = roadAt(distance + 7, (own?.lane ?? 0) * 0.36)
					const turn = Math.atan2(
						Math.sin(point.heading - viewAzimuth),
						Math.cos(point.heading - viewAzimuth),
					)
					viewAzimuth = initial
						? point.heading
						: viewAzimuth + turn * (1 - Math.exp(-delta * 9))
					goal.set(
						point.x - Math.sin(viewAzimuth) * follow,
						height,
						point.z - Math.cos(viewAzimuth) * follow,
					)
					aim.set(ahead.x, 0.48, ahead.z)
					const blend = initial ? 1 : 1 - Math.exp(-delta * 11)
					camera.position.lerp(goal, blend)
					look.lerp(aim, blend)
					camera.lookAt(look)
					initial = false
					if (camera instanceof PerspectiveCamera)
						props.overlay(hud, camera, own)
				}}
			>
				<AmbientLight color="#ffffff" intensity={2.5} />
				<DirectionalLight
					color="#fff4e6"
					position={[-9, 18, 5]}
					intensity={1.6}
				/>
				{Array.from({ length: GRID }, (_, id) => (
					<Kart
						key={id}
						id={id}
						bind={(index, node) => {
							if (node) karts.set(index, node)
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
