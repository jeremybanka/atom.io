import type { SpaElement } from "@atom.io/spa"
import { Layer, Rect } from "@atom.io/spa/konva"
import { BoxGeometry, Mesh, MeshBasicMaterial } from "@atom.io/spa/three"

import { didDraw, meshRef, rectRef, resourceRef } from "./counters.ts"

export function Grid(props: { three: boolean; side: number }): SpaElement {
	const revision = `revision-0`
	const indices = Array.from({ length: props.side ** 2 }, (_, index) => index)
	const step = 3 / props.side
	if (props.three)
		return (
			<>
				{indices.map((i) => (
					<Mesh
						key={i}
						name={i === 0 ? revision : ``}
						ref={meshRef}
						position={[
							((i % props.side) + 0.5) * step - 1.5,
							(Math.floor(i / props.side) + 0.5) * step - 1.5,
							0,
						]}
						scale={step * 0.8}
					>
						<BoxGeometry ref={resourceRef} />
						<MeshBasicMaterial
							ref={resourceRef}
							color={i === 0 ? `#3178c6` : `#777777`}
						/>
					</Mesh>
				))}
			</>
		)
	const cell = 256 / props.side
	return (
		<Layer
			name={revision}
			ref={(layer) => {
				layer?.on(`draw`, () => {
					didDraw(layer.name())
				})
			}}
		>
			{indices.map((i) => (
				<Rect
					key={i}
					ref={rectRef}
					x={(i % props.side) * cell}
					y={Math.floor(i / props.side) * cell}
					width={cell - 1}
					height={cell - 1}
					fill={i === 0 ? `#3178c6` : `#777777`}
				/>
			))}
		</Layer>
	)
}
