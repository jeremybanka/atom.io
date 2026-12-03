import type { SpaElement } from "@atom.io/spa"
import { onCleanup, useGetter, useSetter } from "@atom.io/spa"
import {
	BoxGeometry,
	Group,
	Mesh,
	MeshStandardMaterial,
} from "@atom.io/spa/three"
import {
	BufferGeometry,
	CatmullRomCurve3,
	Float32BufferAttribute,
	TubeGeometry,
	Vector3,
} from "three"

import { railTintSelectors, selectedPieceAtom } from "./state.ts"
import { type Segment, segmentPose } from "./track.ts"

const subdivisions = 16
const halfWidth = 0.33

function makeRail(segment: Segment) {
	const positions: number[] = []
	const faces: number[] = []
	const sides: [Vector3[], Vector3[]] = [[], []]
	for (let step = 0; step <= subdivisions; step++) {
		const { point, heading } = segmentPose(segment, step / subdivisions)
		const lateralX = -Math.sin(heading) * halfWidth
		const lateralZ = Math.cos(heading) * halfWidth
		for (const index of [0, 1] as const) {
			const direction = index === 0 ? -1 : 1
			const x = point[0] + lateralX * direction
			const z = point[2] + lateralZ * direction
			positions.push(x, point[1] - 0.018, z)
			sides[index].push(new Vector3(x, point[1] + 0.035, z))
		}
		if (step < subdivisions) {
			const offset = step * 2
			faces.push(
				offset,
				offset + 1,
				offset + 2,
				offset + 1,
				offset + 3,
				offset + 2,
			)
		}
	}
	const deck = new BufferGeometry()
	deck.setAttribute(`position`, new Float32BufferAttribute(positions, 3))
	deck.setIndex(faces)
	deck.computeVertexNormals()
	const edges = sides.map(
		(side) =>
			new TubeGeometry(new CatmullRomCurve3(side), subdivisions, 0.066, 8),
	)
	return { deck, edges }
}

export function Rail(props: { id: number; segment: Segment }): SpaElement {
	const { segment, id } = props
	const { deck, edges } = makeRail(segment)
	onCleanup(() => {
		deck.dispose()
		for (const edge of edges) edge.dispose()
	})
	const color = useGetter(railTintSelectors, segment.kind)
	const selected = useGetter(selectedPieceAtom)
	const select = useSetter(selectedPieceAtom)
	const isSelected = () => selected() === id
	const {
		point: [x, y, z],
		heading,
	} = segmentPose(segment, 0.5)
	return (
		<Group>
			<Mesh
				args={[deck]}
				onClick={(event) => {
					event.stopPropagation()
					select(id)
				}}
			>
				<MeshStandardMaterial
					color={isSelected() ? `#ffedbf` : color()}
					metalness={0.25}
					roughness={0.48}
				/>
			</Mesh>
			{edges.map((edge, index) => (
				<Mesh key={index} args={[edge]}>
					<MeshStandardMaterial
						color={isSelected() ? `#ffd586` : color()}
						metalness={0.4}
						roughness={0.28}
					/>
				</Mesh>
			))}
			<Mesh position={[x, y / 2, z]} rotation={[0, -heading, 0]}>
				<BoxGeometry args={[0.18, y, 0.45]} />
				<MeshStandardMaterial color={`#485467`} roughness={0.8} />
			</Mesh>
			<Mesh position={[x, 0.045, z]} rotation={[0, -heading, 0]}>
				<BoxGeometry args={[0.32, 0.09, 0.67]} />
				<MeshStandardMaterial color={`#344054`} roughness={0.75} />
			</Mesh>
		</Group>
	)
}
