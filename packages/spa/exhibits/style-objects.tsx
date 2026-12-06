import { render, useGetter } from "@atom.io/spa"
import { atom } from "atom.io"

const accentAtom = atom<string>({ key: `accent`, default: `royalblue` })

function Slider() {
	const getAccent = useGetter(accentAtom)
	return (
		<input
			type="range"
			defaultValue={0}
			style={{ "accent-color": getAccent(), "--track-height": `4px` }}
			onInput={(event) => {
				const slider = event.currentTarget
				slider.style.setProperty(`--fill`, `${slider.value}%`)
			}}
		/>
	)
}

render(() => <Slider />, document.getElementById(`app`)!)
