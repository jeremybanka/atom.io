import { useSetter, useValue } from "@atom.io/react"
import { atom } from "atom.io"
import type { ReactNode } from "react"

const enabledAtom = atom<boolean>({ key: `enabled`, default: false })
function Toggle(): ReactNode {
	const enabled = useValue(enabledAtom)
	const setEnabled = useSetter(enabledAtom)
	return (
		<button
			type="button"
			onClick={() => {
				setEnabled((value) => !value)
			}}
		>
			{String(enabled)}
		</button>
	)
}
export default function Parent(): ReactNode {
	const enabled = useValue(enabledAtom)
	return (
		<section>
			<Toggle />
			<output>Feature {enabled ? `on` : `off`}</output>
		</section>
	)
}
