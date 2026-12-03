import {
	atom,
	atomFamily,
	selector,
	selectorFamily,
	timeline,
	transaction,
} from "atom.io"

import {
	buildCourse,
	MAX_PIECES,
	type Course,
	type PieceKind,
	STARTER,
	type Track,
} from "./track.ts"

export const trackNameAtom = atom<string>({
	key: `trackName`,
	default: STARTER.name,
})
export const trackIdsAtom = atom<readonly number[]>({
	key: `trackIds`,
	default: STARTER.pieces.map((_, index) => index + 1),
})
export const trackPieceAtoms = atomFamily<PieceKind, number>({
	key: `trackPiece`,
	default: (id) => STARTER.pieces[id - 1] ?? `straight`,
})
const nextPieceIdAtom = atom<number>({
	key: `nextPieceId`,
	default: STARTER.pieces.length + 1,
})
export const selectedPieceAtom = atom<number | null>({
	key: `selectedPiece`,
	default: null,
})
export const cameraAtom = atom<{ azimuth: number; zoom: number }>({
	key: `camera`,
	default: { azimuth: 40, zoom: 1 },
})
export const viewportSizeAtom = atom<{ width: number; height: number }>({
	key: `viewportSize`,
	default: { width: 860, height: 540 },
})
export const playbackAtom = atom<{ tick: number; playing: boolean }>({
	key: `playback`,
	default: { tick: 0, playing: false },
})

// Try changing a tint. Bun replaces this definition and keeps the track and history.
export const railTintSelectors = selectorFamily<string, PieceKind>({
	key: `railTint`,
	get: (kind) => () =>
		({
			straight: `#d79547`,
			left: `#73acad`,
			right: `#73acad`,
			drop: `#c87562`,
		})[kind],
})
export const trackSelector = selector<Track>({
	key: `track`,
	get: ({ get }) => ({
		name: get(trackNameAtom),
		pieces: get(trackIdsAtom).map((id) => get(trackPieceAtoms, id)),
	}),
})
export const courseSelector = selector<Course>({
	key: `course`,
	get: ({ get }) =>
		buildCourse(get(trackIdsAtom).map((id) => get(trackPieceAtoms, id))),
})

export const trackTimeline = timeline({
	key: `track`,
	scope: [trackIdsAtom, trackPieceAtoms, trackNameAtom],
})

export const appendPieceTransaction = transaction<(kind: PieceKind) => void>({
	key: `appendPiece`,
	do: ({ get, set }, kind) => {
		const ids = get(trackIdsAtom)
		if (ids.length >= MAX_PIECES) return
		const id = get(nextPieceIdAtom)
		set(nextPieceIdAtom, id + 1)
		set(trackPieceAtoms, id, kind)
		set(trackIdsAtom, [...ids, id])
		set(selectedPieceAtom, id)
		set(playbackAtom, { tick: 0, playing: false })
	},
})

export const movePieceTransaction = transaction<
	(id: number, direction: -1 | 1) => void
>({
	key: `movePiece`,
	do: ({ get, set }, id, direction) => {
		const ids = [...get(trackIdsAtom)]
		const index = ids.indexOf(id)
		const destination = index + direction
		if (index < 0 || destination < 0 || destination >= ids.length) return
		ids.splice(index, 1)
		ids.splice(destination, 0, id)
		set(trackIdsAtom, ids)
		set(playbackAtom, { tick: 0, playing: false })
	},
})

export const removePieceTransaction = transaction<(id: number) => void>({
	key: `removePiece`,
	do: ({ get, set }, id) => {
		set(
			trackIdsAtom,
			get(trackIdsAtom).filter((candidate) => candidate !== id),
		)
		set(selectedPieceAtom, null)
		set(playbackAtom, { tick: 0, playing: false })
	},
})

export const loadTrackTransaction = transaction<(track: Track) => void>({
	key: `loadTrack`,
	do: ({ get, set }, track) => {
		const nextId = get(nextPieceIdAtom)
		const ids = track.pieces.map((kind, index) => {
			const id = nextId + index
			set(trackPieceAtoms, id, kind)
			return id
		})
		set(nextPieceIdAtom, nextId + ids.length)
		set(trackIdsAtom, ids)
		set(trackNameAtom, track.name)
		set(selectedPieceAtom, null)
		set(playbackAtom, { tick: 0, playing: false })
	},
})

export const viewportErrorAtom = atom<boolean>({
	key: `viewportError`,
	default: false,
})

export const documentStatusAtom = atom<{
	busy: boolean
	message: string
	link: string | null
	verified: { course: Course; checksum: string } | null
}>({
	key: `documentStatus`,
	default: { busy: false, message: `Local draft`, link: null, verified: null },
})
