import { useLoadable } from "@atom.io/react"
import { atom, type Loadable, setState } from "atom.io"

const olderAtom = atom<Loadable<string>>({ key: `older`, default: `—` })
const newerAtom = atom<Loadable<string>>({ key: `newer`, default: `—` })
const nameAtom = atom<Loadable<string>>({ key: `name`, default: `—` })

function startRace() {
	const older = Promise.withResolvers<string>()
	const newer = Promise.withResolvers<string>()
	setState(olderAtom, older.promise)
	setState(newerAtom, newer.promise)
	setState(nameAtom, older.promise)
	setState(nameAtom, newer.promise)
	return { older, newer }
}

let race = startRace()

function readout(label: string, state: { loading: boolean; value: string }) {
	const result = state.loading ? (
		<progress aria-label={label} />
	) : (
		<output>{state.value}</output>
	)
	return (
		<p>
			{label}: {result}
		</p>
	)
}

export default function PromiseRace(): React.JSX.Element {
	const older = useLoadable(olderAtom, `—`)
	const newer = useLoadable(newerAtom, `—`)
	const name = useLoadable(nameAtom, `—`)

	return (
		<section>
			{readout(`Older request`, older)}
			{readout(`Newer request`, newer)}
			{readout(`Published name`, name)}
			<div role="group" aria-label="Race controls">
				<button
					type="button"
					disabled={!older.loading}
					onClick={() => {
						race.older.resolve(`one`)
					}}
				>
					Resolve older
				</button>
				<button
					type="button"
					disabled={!newer.loading}
					onClick={() => {
						race.newer.resolve(`two`)
					}}
				>
					Resolve newer
				</button>
				<button
					type="button"
					disabled={older.loading || newer.loading}
					onClick={() => {
						race = startRace()
					}}
				>
					Replay race
				</button>
			</div>
		</section>
	)
}
