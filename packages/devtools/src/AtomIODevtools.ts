import css from "./AtomIODevtools.module.css"
import { type HostElement, hostElement } from "./host-element.ts"
import { type AtomIODevtoolsProps, mountAtomIODevtools } from "./mount.ts"

/**
 * Mount the debugger from any SPA application. It renders with devtools' own
 * SPA in a separate root over the inspected store, like the React entry.
 */
export function AtomIODevtools(props: AtomIODevtoolsProps): HostElement {
	return hostElement(`atom-io-devtools`, css.class, (host) =>
		mountAtomIODevtools(host, props),
	)
}
