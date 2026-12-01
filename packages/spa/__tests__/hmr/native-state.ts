import { onCleanup } from "@atom.io/spa"

import { firstStore } from "./state.ts"

export const nativeClicksAtom = firstStore.atom<number>({
	key: `nativeClicks`,
	default: 0,
})
export const lifecycle = {
	hostsCreated: 0,
	hostsDisposed: 0,
	sceneSetups: 0,
	sceneCleanups: 0,
	events: 0,
	frames: 0,
	frameRevision: ``,
}
export function trackScene(): void {
	lifecycle.sceneSetups++
	onCleanup(() => {
		lifecycle.sceneCleanups++
	})
}
