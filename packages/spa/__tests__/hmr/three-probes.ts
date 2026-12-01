import { BoxGeometry, MeshBasicMaterial, PerspectiveCamera } from "three"

export const camera = new PerspectiveCamera(50, 1, 0.1, 100)
camera.position.z = 5
export const borrowed = [new BoxGeometry(), new MeshBasicMaterial()] as const
export const threeCounts = {
	owned: 0,
	disposed: 0,
	borrowedDisposals: 0,
	created: 0,
	cleaned: 0,
	pointerId: 0,
	duplicateFrames: 0,
}
for (const resource of borrowed) {
	resource.addEventListener(`dispose`, () => {
		threeCounts.borrowedDisposals++
	})
}
export function trackResource(
	resource: BoxGeometry | MeshBasicMaterial | null,
): void {
	if (!resource) return
	threeCounts.owned++
	resource.addEventListener(`dispose`, () => {
		threeCounts.disposed++
	})
}
