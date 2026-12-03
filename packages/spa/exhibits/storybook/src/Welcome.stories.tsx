import { stage } from "@atom.io/spa/storybook"
import type { Meta, StoryObj } from "@storybook/html-vite"

function Welcome(props: { label: string }) {
	return <button type="button">{props.label}</button>
}

type WelcomeArgs = Parameters<typeof Welcome>[0]
const meta = {
	title: "Components/Welcome",
	render: stage(Welcome),
	tags: ["autodocs"],
	decorators: [
		(story) => {
			const frame = document.createElement("div")
			frame.style.padding = "1rem"
			frame.append(story())
			return frame
		},
	],
	argTypes: {
		label: { control: "text", description: "Label shown on the button" },
	},
} satisfies Meta<WelcomeArgs>
export default meta

export const Default = {
	args: { label: "Welcome" },
} satisfies StoryObj<WelcomeArgs>
