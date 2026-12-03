import type { SpaElement } from "@atom.io/spa"
import { onCleanup, onMount, useGetter, useSetter } from "@atom.io/spa"
import {
	AmbientLight,
	Canvas,
	DirectionalLight,
	Mesh,
	MeshStandardMaterial,
	PlaneGeometry,
	SphereGeometry,
} from "@atom.io/spa/three"
import type { CanvasState } from "@atom.io/spa/three"
import { Color, GridHelper } from "three"

import { Rail } from "./rails.tsx"
import {
	cameraAtom,
	courseSelector,
	playbackAtom,
	trackIdsAtom,
	viewportErrorAtom,
	viewportSizeAtom,
} from "./state.ts"
import { marbleAt, TICKS_PER_SECOND } from "./track.ts"

export function Viewport(): SpaElement {
	const size = useGetter(viewportSizeAtom)
	const setSize = useSetter(viewportSizeAtom)
	const pose = useGetter(cameraAtom)
	const setPose = useSetter(cameraAtom)
	const course = useGetter(courseSelector)
	const ids = useGetter(trackIdsAtom)
	const playback = useGetter(playbackAtom)
	const setPlayback = useSetter(playbackAtom)
	const error = useGetter(viewportErrorAtom)
	const setError = useSetter(viewportErrorAtom)
	let host: HTMLElement
	let drag: { id: number; x: number; azimuth: number } | undefined
	let remainder = 0
	onMount(() => {
		const resize = new ResizeObserver(([entry]) => {
			const width = Math.max(1, Math.round(entry.contentRect.width))
			const height = Math.max(1, Math.round(entry.contentRect.height))
			if (width !== size().width || height !== size().height)
				setSize({ width, height })
		})
		resize.observe(host)
		onCleanup(() => resize.disconnect())
	})
	const orient = ({ camera }: CanvasState) => {
		const { azimuth, zoom } = pose()
		const {
			center: [x, y, z],
			span,
		} = course()
		const angle = (azimuth * Math.PI) / 180
		const distance =
			((span * 1.02 + 4.2) / zoom) * Math.max(1, size().height / size().width)
		camera.position.set(
			x + Math.sin(angle) * distance,
			y + distance * 0.68,
			z + Math.cos(angle) * distance,
		)
		camera.lookAt(x, y, z)
	}
	const orbit = (azimuth: number) => {
		setPose((old) => ({
			...old,
			azimuth: Math.round(((azimuth % 360) + 360) % 360),
		}))
	}
	const zoom = (delta: number) => {
		setPose((old) => ({
			...old,
			zoom: Math.min(2.5, Math.max(0.55, old.zoom + delta)),
		}))
	}
	return (
		<section
			class="viewport"
			aria-label="3D track viewport"
			data-azimuth={pose().azimuth}
			data-zoom={pose().zoom}
			ref={(element) => {
				if (element) host = element
			}}
			onPointerDown={(event) => {
				if (event.button !== 0 || !(event.target instanceof HTMLCanvasElement))
					return
				drag = { id: event.pointerId, x: event.clientX, azimuth: pose().azimuth }
			}}
			onPointerMove={(event) => {
				if (drag?.id === event.pointerId && event.buttons)
					orbit(drag.azimuth + (event.clientX - drag.x) * 0.45)
			}}
			onPointerUp={() => {
				drag = undefined
			}}
			onPointerCancel={() => {
				drag = undefined
			}}
			onPointerLeave={() => {
				drag = undefined
			}}
		>
			<Canvas
				width={size().width}
				height={size().height}
				dpr={[1, 1.6]}
				onError={() => {
					setError(true)
				}}
				onCreated={({ scene, camera, renderer }) => {
					scene.background = new Color(`#1b2029`)
					const grid = new GridHelper(90, 90, `#3d4a58`, `#2b3442`)
					grid.position.y = 0.005
					scene.add(grid)
					renderer.domElement.dataset[`renderer`] = `webgl`
					renderer.domElement.setAttribute(`aria-label`, `Marble run scene`)
					setError(false)
					orient({ scene, camera, renderer })
					return () => {
						grid.removeFromParent()
						grid.geometry.dispose()
						grid.material.dispose()
					}
				}}
				onFrame={(frame) => {
					orient(frame)
					const { tick, playing } = playback()
					if (!playing) {
						remainder = 0
						return
					}
					remainder += Math.min(frame.delta, 0.1) * TICKS_PER_SECOND
					const steps = Math.floor(remainder)
					if (!steps) return
					remainder -= steps
					const end = course().ticks
					const next = Math.min(tick + steps, end)
					setPlayback({ tick: next, playing: next < end })
				}}
			>
				<AmbientLight color={`#c2dbff`} intensity={1.45} />
				<DirectionalLight
					color={`#fff2db`}
					intensity={3.1}
					position={[0, 16, 12]}
				/>
				<DirectionalLight
					color={`#abd1fe`}
					intensity={1.2}
					position={[-6, 8, -10]}
				/>
				<Mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.02, 0]}>
					<PlaneGeometry args={[130, 130]} />
					<MeshStandardMaterial color={`#1b2029`} roughness={1} />
				</Mesh>
				{course().segments.map((segment, index) => (
					<Rail
						key={`${ids()[index]}:${segment.start.join(`:`)}:${segment.heading}:${segment.kind}`}
						id={ids()[index]}
						segment={segment}
					/>
				))}
				<Mesh
					position={marbleAt(course(), playback().tick)}
					visible={course().segments.length > 0}
				>
					<SphereGeometry args={[0.2, 32, 20]} />
					<MeshStandardMaterial
						color={`#ffdc91`}
						metalness={0.35}
						roughness={0.2}
					/>
				</Mesh>
			</Canvas>
			{error() ? (
				<p class="viewport-error" role="status">
					WebGL is unavailable. You can still edit and save the track.
				</p>
			) : null}
			<div class="viewport-controls" aria-label="Camera controls">
				<button
					type="button"
					aria-label="Orbit left"
					title="Orbit left"
					onClick={() => {
						orbit(pose().azimuth - 25)
					}}
				>
					↶
				</button>
				<button
					type="button"
					aria-label="Orbit right"
					title="Orbit right"
					onClick={() => {
						orbit(pose().azimuth + 25)
					}}
				>
					↷
				</button>
				<button
					type="button"
					aria-label="Zoom out"
					title="Zoom out"
					onClick={() => {
						zoom(-0.2)
					}}
				>
					−
				</button>
				<button
					type="button"
					aria-label="Zoom in"
					title="Zoom in"
					onClick={() => {
						zoom(0.2)
					}}
				>
					+
				</button>
				<button
					type="button"
					aria-label="Reset view"
					title="Reset view"
					onClick={() => {
						setPose({ azimuth: 40, zoom: 1 })
					}}
				>
					Fit
				</button>
			</div>
			<div class="viewport-hint">Drag to orbit</div>
		</section>
	)
}
