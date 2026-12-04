import { hydrate, type SpaRoot } from "@atom.io/spa"
import { renderToString } from "@atom.io/spa/server"
import { styleCapability } from "@atom.io/spa/style"

function Slider(props: { value: number }) {
	return (
		<input
			type="range"
			defaultValue={props.value}
			style:var-fill={`${props.value}%`}
		/>
	)
}

const options = { capabilities: [styleCapability()] }

export function renderSlider(value: number): string {
	return renderToString(() => <Slider value={value} />, options)
}

export function hydrateSlider(host: Element, value: number): SpaRoot {
	return hydrate(() => <Slider value={value} />, host, options)
}
