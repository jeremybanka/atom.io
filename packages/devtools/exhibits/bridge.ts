import { connectDevtoolsBridge } from "@atom.io/devtools/bridge"
import type { RootStore } from "atom.io/internal"

export function exposeToTerminal(url: URL, store: RootStore): () => void {
	return connectDevtoolsBridge({ url, store, access: `control` })
}
