/** @jsxImportSource @solidjs/web */
import { useGetter, useSetter, useTimeline } from "@atom.io/solid"
import type { JSX } from "@solidjs/web"

import {
	glyphNameAtoms,
	glyphTimelines,
} from "../core/timeline/create-a-timeline-family.ts"

export default function GlyphHistory(props: { glyphId?: string }): JSX.Element {
	const glyphId = props.glyphId ?? `example`
	const name = useGetter(glyphNameAtoms, glyphId)
	const setName = useSetter(glyphNameAtoms, glyphId)
	const history = useTimeline(glyphTimelines, glyphId)

	return (
		<>
			<label>
				Glyph name
				<input
					value={name()}
					onInput={(event) => {
						setName(event.currentTarget.value)
					}}
				/>
			</label>
			<output>
				History: {history().at} / {history().length}
			</output>
			<div role="group" aria-label="History controls">
				<button
					type="button"
					disabled={history().at === 0}
					onClick={history().undo}
				>
					undo
				</button>
				<button
					type="button"
					disabled={history().at === history().length}
					onClick={history().redo}
				>
					redo
				</button>
			</div>
		</>
	)
}
