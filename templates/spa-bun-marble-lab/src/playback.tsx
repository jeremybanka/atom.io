import type { SpaElement } from "@atom.io/spa"
import { useGetter, useSetter } from "@atom.io/spa"

import { courseSelector, playbackAtom } from "./state.ts"
import { TICKS_PER_SECOND } from "./track.ts"

export function Playback(): SpaElement {
	const course = useGetter(courseSelector)
	const playback = useGetter(playbackAtom)
	const setPlayback = useSetter(playbackAtom)
	const tick = () => Math.min(playback().tick, course().ticks)
	const time = (ticks: number) => (ticks / TICKS_PER_SECOND).toFixed(1)
	return (
		<section class="playback" aria-label="Replay controls">
			<button
				class="play-button"
				type="button"
				disabled={!course().ticks}
				onClick={() => {
					setPlayback((old) => ({
						tick: old.tick >= course().ticks ? 0 : old.tick,
						playing: !old.playing,
					}))
				}}
			>
				<span aria-hidden="true">{playback().playing ? `Ⅱ` : `▸`}</span>
				{playback().playing ? `Pause` : `Play run`}
			</button>
			<button
				type="button"
				class="rewind"
				aria-label="Return to start"
				title="Return to start"
				onClick={() => {
					setPlayback({ tick: 0, playing: false })
				}}
			>
				↤
			</button>
			<label class="scrub">
				<span class="sr-only">Replay position</span>
				<input
					type="range"
					min="0"
					max={course().ticks || 1}
					value={tick()}
					disabled={!course().ticks}
					onInput={(event) => {
						setPlayback({
							tick: event.currentTarget.valueAsNumber,
							playing: false,
						})
					}}
				/>
			</label>
			<output class="timecode" aria-label="Elapsed time">
				{time(tick())}
				<span> / {time(course().ticks)} s</span>
			</output>
		</section>
	)
}
