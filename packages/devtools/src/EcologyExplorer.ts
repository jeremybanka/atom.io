import { type HostElement, hostElement } from "./host-element.ts"
import { type EcologyProps, mountEcology } from "./mount-ecology.ts"

/** Render an inline explorer with its own root in the inspected store. */
export function EcologyExplorer(props: EcologyProps): HostElement {
	return hostElement(`ecology-explorer`, undefined, (host) =>
		mountEcology(host, props),
	)
}
