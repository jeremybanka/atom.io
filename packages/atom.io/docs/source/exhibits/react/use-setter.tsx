import { useSetter, useValue } from "@atom.io/react"
import { atom } from "atom.io"

const toggleAtom = atom<boolean>({
	key: `toggle`,
	default: false,
})

export default function ToggleInput(): React.JSX.Element {
	const setToggle = useSetter(toggleAtom)
	const toggle = useValue(toggleAtom)
	return (
		<label>
			<input
				type="checkbox"
				checked={toggle}
				onChange={() => {
					setToggle((t) => !t)
				}}
			/>
			Toggle setting
		</label>
	)
}
