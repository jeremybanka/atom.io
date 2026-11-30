import { inspectEcologyPage } from "@atom.io/devtools/ecology"
import { type Children, render, type SpaRoot } from "@atom.io/spa"
import type { RootStore } from "atom.io/internal"

export function mountInspectedApp(
	host: HTMLElement,
	store: RootStore,
	view: () => Children,
): SpaRoot {
	return render(view, host, { store, inspectPage: inspectEcologyPage })
}
