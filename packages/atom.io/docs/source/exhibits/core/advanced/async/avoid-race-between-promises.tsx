import { useLoadable } from "@atom.io/react"
import { atom, type Loadable, setState } from "atom.io"

import { delayedValue } from "../../../delayed-value.ts"

const nameAtom = atom<Loadable<string>>({ key: `name`, default: `—` })
const olderRequestAtom = atom<Loadable<string>>({
	key: `olderRequest`,
	default: `—`,
})

function replay(): void {
	const older = delayedValue(`one`, 2000)
	const newer = delayedValue(`two`, 1000)
	setState(olderRequestAtom, older)
	setState(nameAtom, older)
	setState(nameAtom, newer)
}

export default function PromiseRace(): React.JSX.Element {
	const older = useLoadable(olderRequestAtom, `—`)
	const name = useLoadable(nameAtom, `—`)
	const olderResult = older.loading ? (
		<progress aria-label="Waiting for older request" />
	) : (
		older.value
	)

	return (
		<section>
			<button type="button" disabled={older.loading} onClick={replay}>
				Replay race
			</button>
			<p>Older request: {olderResult}</p>
			<output>Published name: {name.loading ? `Pending…` : name.value}</output>
		</section>
	)
}
