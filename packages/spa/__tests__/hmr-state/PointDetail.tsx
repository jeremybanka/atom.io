import type { Children } from "@atom.io/spa"
import { useGetter } from "@atom.io/spa"
import * as AtomIO from "atom.io"

import { pointAtoms } from "./state.ts"

export const detailAtom = AtomIO.atom<number>({ key: `detail`, default: 1 })

export function PointDetail(): Children {
	const point = useGetter(pointAtoms, `a`)
	const detail = useGetter(detailAtom)
	return (
		<>
			<output id="point-detail">{point().x.toFixed(1)}</output>
			<output id="detail-default">{detail()}</output>
		</>
	)
}
