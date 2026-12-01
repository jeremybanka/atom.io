import { useSetter, useTimeline, useValue } from "@atom.io/react"

import {
	glyphNameAtoms,
	glyphTimelines,
} from "../core/timeline/create-a-timeline-family.ts"

export default function GlyphHistory({
	glyphId = `example`,
}: {
	glyphId?: string
}): React.JSX.Element {
	const name = useValue(glyphNameAtoms, glyphId)
	const setName = useSetter(glyphNameAtoms, glyphId)
	const { at, length, undo, redo, clear } = useTimeline(glyphTimelines, glyphId)

	return (
		<>
			<label>
				Glyph name
				<input
					value={name}
					onChange={(event) => {
						setName(event.currentTarget.value)
					}}
				/>
			</label>
			<output>
				History: {at} / {length}
			</output>
			<div role="group" aria-label="History controls">
				<button type="button" disabled={at === 0} onClick={undo}>
					undo
				</button>
				<button type="button" disabled={at === length} onClick={redo}>
					redo
				</button>
				<button type="button" onClick={clear}>
					clear history
				</button>
			</div>
		</>
	)
}
