import type { SpaElement } from "@atom.io/spa"
import { onCleanup, onMount, useSetter } from "@atom.io/spa"
import { Layer, Rect, Transformer } from "@atom.io/spa/konva"
import type Konva from "konva"

import { konvaProbe } from "./konva-probes.ts"
import { lifecycle, nativeClicksAtom, trackScene } from "./native-state.ts"

export function KonvaScene(): SpaElement {
	const setClicks = useSetter(nativeClicksAtom)
	trackScene()
	// NATIVE_SETUP_EDIT
	let rect: Konva.Rect, transformer: Konva.Transformer
	onMount(() => {
		rect.cache()
		konvaProbe.cacheBuilds++
		transformer.nodes([rect])
		onCleanup(() => {
			konvaProbe.retired = { rect, transformer }
		})
	})
	return (
		<>
			<Layer
				ref={(layer) => {
					layer?.off(`draw.hmrProbe`).on(`draw.hmrProbe`, () => {
						lifecycle.frameRevision = layer.getChildren()[0]?.name() ?? ``
						lifecycle.frames++
					})
				}}
			>
				<Rect
					name="child-v1"
					fill="red"
					x={12}
					y={12}
					width={64}
					height={64}
					draggable
					ref={(node) => {
						if (node) rect = node
					}}
					onPointerDown={() => {
						lifecycle.events++
						setClicks((value) => value + 1)
					}}
				/>
			</Layer>
			<Layer>
				<Transformer
					ref={(node) => {
						if (node) transformer = node
					}}
				/>
			</Layer>
		</>
	)
}
