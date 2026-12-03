import { render } from "@atom.io/spa"
import { clearTimeline, runTransaction } from "atom.io"

import { Playback } from "./playback.tsx"
import { loadTrackTransaction, trackTimeline } from "./state.ts"
import { isTrack, STARTER } from "./track.ts"
import { Viewport } from "./viewport.tsx"

const trackData = document.getElementById(`track-data`)?.textContent
const parsed: unknown = trackData ? JSON.parse(trackData) : null
const snapshot = isTrack(parsed) ? parsed : STARTER

runTransaction(loadTrackTransaction)(snapshot)
clearTimeline(trackTimeline)

render(
	() => (
		<main class="offline">
			<header class="app-bar">
				<div class="brand">
					<span class="brand-mark" aria-hidden="true" /> Marble Lab
				</div>
				<h1>{snapshot.name}</h1>
			</header>
			<Viewport />
			<Playback />
		</main>
	),
	document.querySelector<HTMLElement>(`#app`)!,
)
