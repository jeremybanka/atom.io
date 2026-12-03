import spa from "@atom.io/spa/vite"
import type { UserConfig } from "vite"
import { mergeConfig } from "vite"

export default {
	stories: [`../src/**/*.stories.tsx`],
	framework: `@storybook/html-vite`,
	addons: [`@storybook/addon-docs`],
	viteFinal: (config: UserConfig): UserConfig =>
		mergeConfig(config, { plugins: [spa()] }),
}
