import { useTimeline, useValue } from "@atom.io/react"
import {
	redoTransaction,
	runTransaction,
	transaction,
	undoTransaction,
} from "atom.io"

import { glyphTimelines, pointXAtoms } from "./create-a-timeline-family.ts"

const moveBothTransaction = transaction<() => void>({
	key: `moveBoth`,
	do: ({ set }) => {
		for (const glyph of [`A`, `B`]) {
			set(pointXAtoms, [glyph, `top`], (x) => x + 10)
		}
	},
})

function Glyph({ id }: { id: string }): React.JSX.Element {
	const x = useValue(pointXAtoms, [id, `top`])
	const history = useTimeline(glyphTimelines, id)
	return (
		<fieldset>
			<legend>Glyph {id}</legend>
			<output>
				x: {x}, history: {history.at} / {history.length}
			</output>
			<button type="button" disabled={!history.at} onClick={history.undo}>
				Undo {id}
			</button>
			<button
				type="button"
				disabled={!history.undoTransaction}
				onClick={() => {
					undoTransaction(moveBothTransaction)
				}}
			>
				Undo transaction
			</button>
			<button
				type="button"
				disabled={!history.redoTransaction}
				onClick={() => {
					redoTransaction(moveBothTransaction)
				}}
			>
				Redo transaction
			</button>
		</fieldset>
	)
}

export default function GlyphHistory(): React.JSX.Element {
	return (
		<section>
			<button
				type="button"
				onClick={() => {
					runTransaction(moveBothTransaction)()
				}}
			>
				Move both
			</button>
			<Glyph id="A" />
			<Glyph id="B" />
		</section>
	)
}
