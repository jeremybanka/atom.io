import { render } from "@atom.io/spa"
import { Stage } from "@atom.io/spa/konva"
import { Canvas } from "@atom.io/spa/three"
import Konva from "konva"
import {
	Group,
	Mesh,
	type MeshBasicMaterial,
	type Scene,
	WebGLRenderer,
} from "three"
// eslint-disable-next-line import/extensions -- Three addon exports require the .js suffix.
import { OrbitControls } from "three/addons/controls/OrbitControls.js"

import { konvaProbe } from "./konva-probes.ts"
import { KonvaScene } from "./KonvaScene.tsx"
import { lifecycle, nativeClicksAtom } from "./native-state.ts"
import { firstStore } from "./state.ts"
import { camera, threeCounts } from "./three-probes.ts"
import { ThreeScene } from "./ThreeScene.tsx"

const three = location.search === `?three`
let renderer: WebGLRenderer | undefined
let scene: Scene | undefined
let stage: Konva.Stage | undefined

let controls: OrbitControls | undefined
const overlay = new Group()
let lastFrame: number | undefined

function Host() {
	return (
		<>
			<input aria-label="Draft" />
			{three ? (
				<Canvas
					camera={camera}
					width={96}
					height={96}
					createRenderer={(options) => {
						const native = new WebGLRenderer(options)
						lifecycle.hostsCreated++
						renderer = native
						const dispose = native.dispose.bind(native)
						native.dispose = () => {
							lifecycle.hostsDisposed++
							dispose()
							renderer = undefined
							scene = undefined
						}
						return native
					}}
					onCreated={(host) => {
						scene = host.scene
						scene.add(overlay)
						controls = new OrbitControls(host.camera, host.renderer.domElement)
						threeCounts.created++
						return () => {
							overlay.removeFromParent()
							controls!.dispose()
							controls = undefined
							threeCounts.cleaned++
						}
					}}
					onFrame={({ scene: frameScene, time }) => {
						if (lastFrame === time) threeCounts.duplicateFrames++
						lastFrame = time
						lifecycle.frameRevision =
							frameScene.children.find((node) => node.name.startsWith(`child-v`))
								?.name ?? ``
						lifecycle.frames++
					}}
				>
					<ThreeScene />
				</Canvas>
			) : (
				<Stage
					width={96}
					height={96}
					ref={(native) => {
						if (!native) return
						lifecycle.hostsCreated++
						stage = native
						const destroy = native.destroy.bind(native)
						native.destroy = () => {
							lifecycle.hostsDisposed++
							stage = undefined
							return destroy()
						}
					}}
				>
					<KonvaScene />
				</Stage>
			)}
		</>
	)
}
const root = render(() => <Host />, document.querySelector(`main`)!, {
	store: firstStore.store,
})
const identities = new WeakMap<object, number>()
let nextId = 0
function id(object: object | null | undefined) {
	if (!object) return null
	if (!identities.has(object)) identities.set(object, ++nextId)
	return identities.get(object)!
}
const nativeHmr = {
	setViewport() {
		stage!.position({ x: 5, y: 7 })
		stage!.scale({ x: 0.9, y: 0.85 })
	},
	checkRetiredHandler() {
		konvaProbe.retired?.rect.fire(`pointerdown`)
	},
	transformHandle() {
		return stage!.findOne(`.bottom-right`)!.getAbsolutePosition()
	},
	stats() {
		const input = document.querySelector(`input`)
		const canvas = document.querySelector(`canvas`)
		const layer = stage?.getLayers()[0]
		const mesh = scene?.children.find((node) => node instanceof Mesh)
		const rect = layer?.getChildren()[0] as Konva.Rect | undefined
		const transformer = stage?.findOne<Konva.Transformer>(`Transformer`)
		const child = mesh ?? rect
		return {
			...lifecycle,
			konva: {
				position: stage?.position(),
				scale: stage?.scale(),
				fill: rect?.fill(),
				cached: rect?.isCached(),
				cacheBuilds: konvaProbe.cacheBuilds,
				transformer: id(transformer),
				attached: Boolean(rect && transformer?.nodes()[0] === rect),
				dragging: Konva.isDragging(),
				transforming: Konva.Transformer.isTransforming(),
				retiredAttached: Boolean(
					konvaProbe.retired?.rect.getStage() ??
					konvaProbe.retired?.transformer.nodes().length,
				),
				retiredCached: Boolean(konvaProbe.retired?.rect.isCached()),
			},
			three: {
				...threeCounts,
				camera: id(controls?.object),
				controls: id(controls),
				distance: camera.position.length(),
				captured: canvas?.hasPointerCapture(threeCounts.pointerId),
				overlayAttached: overlay.parent === scene,
				color: (
					mesh?.material as MeshBasicMaterial | undefined
				)?.color.getHexString(),
			},
			storeValue: firstStore.getState(nativeClicksAtom),
			name: mesh?.name ?? layer?.getChildren()[0]?.name(),
			ids: {
				input: id(input),
				canvas: id(canvas),
				renderer: id(renderer),
				context: id(renderer?.getContext()),
				scene: id(scene),
				stage: id(stage),
				surface: id(stage?.container()),
				layer: id(layer),
				child: id(child),
			},
			draft: input?.value,
			focused: Boolean(input && document.activeElement === input),
		}
	},
	dispose: root.dispose,
}
Object.assign(window, { nativeHmr })
declare global {
	interface Window {
		nativeHmr: typeof nativeHmr
	}
}
