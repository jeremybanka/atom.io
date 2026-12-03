import spa from "@atom.io/spa/vite"
import type { StorybookConfig } from "@storybook/html-vite"
import { mergeConfig } from "vite"

export default {
	stories: [`../src/**/*.stories.tsx`],
	framework: `@storybook/html-vite`,
	addons: [`@storybook/addon-docs`],
	viteFinal: (config) => mergeConfig(config, { plugins: [spa()] }),
} satisfies StorybookConfig
