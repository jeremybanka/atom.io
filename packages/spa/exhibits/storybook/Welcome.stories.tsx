import { stage } from "@atom.io/spa/storybook"

function Welcome(props: { label: string }) {
	return <button type="button">{props.label}</button>
}

export default {
	title: "Components/Welcome",
	render: stage(Welcome),
	tags: ["autodocs"],
	argTypes: {
		label: { control: "text", description: "Label shown on the button" },
	},
}

export const Default = { args: { label: "Welcome" } }
