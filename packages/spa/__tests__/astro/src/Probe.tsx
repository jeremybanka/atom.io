import type { SpaElement } from "@atom.io/spa"
import { onCleanup, onMount, useGetter, useSetter } from "@atom.io/spa"
import { styleCapability } from "@atom.io/spa/style"
import { atom } from "atom.io"

const orderAtom = atom<string[]>({ key: `order`, default: [`a`, `b`] })
let setups = 0
let cleanups = 0
function Row(props: { name: string }) {
	setups++
	onCleanup(() => {
		cleanups++
	})
	return <input data-row={props.name} value={props.name} />
}
export default function Probe(): SpaElement {
	onMount(() => {
		document.getElementById(`probe`)!.dataset[`mounted`] = `true`
	})
	const getOrder = useGetter(orderAtom)
	const setOrder = useSetter(orderAtom)
	return (
		<section id="probe">
			<textarea data-lines>{`\nfirst line`}</textarea>
			<div data-enumerated draggable spellcheck={false} />
			<input
				data-styled-slider
				type="range"
				defaultValue={64}
				style="color: red !important; --clear: 3; --unrelated: keep; width: 10px"
				style:color="blue"
				style:width={10}
				style:var-clear={null}
				style:var-fill="64%"
				style:var-label={`"Bright; <red> & gold"`}
				style:var-rejected="bad; position: fixed"
			/>
			<form data-defaults>
				<input defaultValue={`hello <&"`} />
				<input type="checkbox" defaultChecked />
				<textarea defaultValue={`\nhello <&`} />
			</form>
			<svg>
				<foreignObject>
					<p data-namespace="html">HTML in SVG</p>
				</foreignObject>
				<circle cx="1" cy="2" r="1" />
			</svg>
			{getOrder().map((name) => (
				<Row key={name} name={name} />
			))}
			<button
				data-reorder
				onClick={() => {
					setOrder((rows) => [...rows].reverse())
				}}
			>
				Reorder
			</button>
			<button
				data-remove
				onClick={() => {
					setOrder([`a`])
				}}
			>
				Remove
			</button>
			<button
				data-stats
				onClick={(event) => {
					;(event.currentTarget as HTMLElement).textContent =
						`${setups}/${cleanups}`
				}}
			>
				Stats
			</button>
		</section>
	)
}

Probe.capabilities = [styleCapability()]
