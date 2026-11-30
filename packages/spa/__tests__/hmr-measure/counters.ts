import type Konva from "konva"
import type { BoxGeometry, MeshBasicMaterial } from "three"

export const counts = {
	hosts: 0,
	hostCleanups: 0,
	nodes: 0,
	retiredNodes: 0,
	resources: 0,
	disposals: 0,
	caches: 0,
}
export const drawn = { revision: ``, at: 0 }
export function didDraw(revision: string): void {
	if (revision && revision !== drawn.revision) {
		drawn.revision = revision
		drawn.at = performance.now()
	}
}
export function meshRef(node: object | null): void {
	if (node) counts.nodes++
	else counts.retiredNodes++
}
export function resourceRef(node: BoxGeometry | MeshBasicMaterial | null): void {
	if (node) {
		counts.resources++
		node.addEventListener(`dispose`, () => {
			counts.disposals++
		})
	}
}
export function rectRef(node: Konva.Rect | null): void {
	if (!node) return
	counts.nodes++
	node.cache()
	counts.caches++
	const destroy = node.destroy.bind(node)
	node.destroy = () => {
		counts.retiredNodes++
		return destroy()
	}
}
