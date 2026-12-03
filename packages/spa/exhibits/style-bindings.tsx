import { render, useGetter } from "@atom.io/spa"
import { styleCapability } from "@atom.io/spa/style"
import { atom } from "atom.io"

const accentAtom = atom<string>({ key: `accent`, default: `royalblue` })

function Slider() {
	const getAccent = useGetter(accentAtom)
	return (
		<input
			type="range"
			defaultValue={0}
			style:accent-color={getAccent()}
			style:var-track-height="4px"
			onInput={(event) => {
				const slider = event.currentTarget
				slider.style.setProperty(`--fill`, `${slider.value}%`)
			}}
		/>
	)
}

render(() => <Slider />, document.getElementById(`app`)!, {
	capabilities: [styleCapability()],
})
