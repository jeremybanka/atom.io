import { useLoadable } from "@atom.io/react"
import { atom, type Loadable, setState } from "atom.io"
import { useState } from "react"

import { delayedValue } from "../../../delayed-value.ts"

const nameAtom = atom<Loadable<string>>({ key: `name`, default: `—` })

export default function PromiseRace(): React.JSX.Element {
	const name = useLoadable(nameAtom, `—`)
	const [running, setRunning] = useState(false)
	const [finished, setFinished] = useState<string[]>([])

	async function replay(): Promise<void> {
		setRunning(true)
		setFinished([])
		const older = delayedValue(`one`, 2000)
		const newer = delayedValue(`two`, 1000)
		setState(nameAtom, older)
		setState(nameAtom, newer)

		await Promise.all(
			[older, newer].map(async (request) => {
				const value = await request
				setFinished((previous) => [...previous, value])
			}),
		)
		setRunning(false)
	}

	return (
		<section>
			<button type="button" disabled={running} onClick={replay}>
				Replay race
			</button>
			<p>Completed requests: {finished.join(` → `) || `—`}</p>
			<output>Published name: {name.loading ? `Pending…` : name.value}</output>
		</section>
	)
}
