import { render } from "@atom.io/spa"
import { Stage } from "@atom.io/spa/konva"
import { Canvas } from "@atom.io/spa/three"
import type Konva from "konva"
import { type Scene, WebGLRenderer } from "three"

import { KonvaScene } from "./KonvaScene.tsx"
import { lifecycle, nativeClicksAtom } from "./native-state.ts"
import { firstStore } from "./state.ts"
import { ThreeScene } from "./ThreeScene.tsx"

const three = location.search === `?three`
let renderer: WebGLRenderer | undefined
let scene: Scene | undefined
let stage: Konva.Stage | undefined

function Host() {
	return (
		<>
			<input aria-label="Draft" />
			{three ? (
				<Canvas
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
					}}
					onFrame={({ scene: frameScene }) => {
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
	stats() {
		const input = document.querySelector(`input`)
		const canvas = document.querySelector(`canvas`)
		const layer = stage?.getLayers()[0]
		const child = scene?.children[0] ?? layer?.getChildren()[0]
		return {
			...lifecycle,
			storeValue: firstStore.getState(nativeClicksAtom),
			name: scene?.children[0]?.name ?? layer?.getChildren()[0]?.name(),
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
