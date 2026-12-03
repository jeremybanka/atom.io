import { render } from "@atom.io/spa"
import { clearTimeline, getState, runTransaction, setState } from "atom.io"

import { readTrack, shareUrl, trackId } from "./client.ts"
import Editor from "./editor.tsx"
import {
	courseSelector,
	documentStatusAtom,
	loadTrackTransaction,
	trackTimeline,
} from "./state.ts"

// Materialize the starter before the user starts recording edits.
getState(courseSelector)
clearTimeline(trackTimeline)
render(() => <Editor />, document.querySelector<HTMLElement>(`#app`)!)

const shared = new URL(location.href).searchParams.get(`track`)
if (shared) {
	try {
		const id = trackId(shared)
		setState(documentStatusAtom, {
			busy: true,
			message: `Opening…`,
			link: null,
			verified: null,
		})
		runTransaction(loadTrackTransaction)(await readTrack(id))
		clearTimeline(trackTimeline)
		setState(documentStatusAtom, {
			busy: false,
			message: `Saved track opened`,
			link: shareUrl(id),
			verified: null,
		})
	} catch (error) {
		setState(documentStatusAtom, {
			busy: false,
			message:
				error instanceof Error ? error.message : `Could not open the track`,
			link: null,
			verified: null,
		})
	}
}
