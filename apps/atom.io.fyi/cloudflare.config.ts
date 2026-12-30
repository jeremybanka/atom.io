import { defineConfig } from "cf/config"

export default defineConfig({
	worker: {
		name: `atom-io-fyi`,
		compatibilityDate: `2025-10-01`,
		previewUrls: true,
	},
})
