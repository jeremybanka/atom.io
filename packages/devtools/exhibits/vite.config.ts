import devtoolsBridge from "@atom.io/devtools/vite"
import { defineConfig } from "vite"

export default defineConfig({
	plugins: [devtoolsBridge()],
})
