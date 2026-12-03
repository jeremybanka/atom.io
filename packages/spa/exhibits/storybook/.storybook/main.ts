import type { StorybookConfig } from "@storybook/html-vite"
import { mergeConfig } from "vite"

export default {
	stories: [`../src/**/*.stories.tsx`],
	framework: `@storybook/html-vite`,
	addons: [`@storybook/addon-docs`],
	viteFinal: async (config) => {
		const { default: spa } = await import("@atom.io/spa/vite")
		return mergeConfig(config, { plugins: [spa()] })
	},
} satisfies StorybookConfig
