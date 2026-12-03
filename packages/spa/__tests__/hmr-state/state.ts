import {
	atom,
	atomFamily as family,
	selector,
	selectorFamily,
	timeline,
} from "atom.io"

export const pointAtoms = family<{ x: number }, string>({
	key: `hmr-points`,
	default: (key) => ({ x: key === `a` ? 1 : 2 }),
	effects: (key) => [
		({ onSet }) => {
			window.stateHmrEffects.push(`setup-v1:${key}`)
			onSet(() => window.stateHmrEffects.push(`set-v1:${key}`))
			return () => {
				window.stateHmrEffects.push(`cleanup-v1:${key}`)
			}
		},
	],
})

export const zoomAtom = atom<number>({ key: `zoom`, default: 1 })

export const shapeAtom = atom<number>({ key: `shape`, default: 0 })

export const zoomTimeline = timeline({ key: `zoom`, scope: [zoomAtom] })

export const scales = [1, 2] as const

atom<number>({ key: `removed`, default: 3 })

export const scaleSelector = selector<number>({
	key: `scale`,
	get: ({ get }) => get(zoomAtom) * 2,
})

export const pointScaleSelectors = selectorFamily<number, number>({
	key: `pointScale`,
	get:
		(key) =>
		({ get }) =>
			get(scaleSelector) * scales[key],
})

export const labelSelector = selector<string>({
	key: `label`,
	get: ({ get }) =>
		JSON.stringify([get(pointAtoms, `a`), get(pointScaleSelectors, 0)]),
})
