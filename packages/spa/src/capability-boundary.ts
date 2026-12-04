import type { Capability } from "./capabilities.ts"
import type { Children } from "./core.ts"
import { owner, RootBoundary, scopeCapabilities } from "./core.ts"

/** Supply capabilities for this subtree while preserving inherited registrations. */
export function CapabilityBoundary(props: {
	capabilities: readonly Capability[]
	children?: Children
}): Children {
	const inherited = scopeCapabilities(owner!)
	const capabilities = new Map(inherited)
	for (const capability of props.capabilities)
		if (!capabilities.has(capability.namespace))
			capabilities.set(capability.namespace, capability)
	if (capabilities.size === inherited.size) return () => props.children
	return RootBoundary({
		capabilities: [...capabilities.values()],
		get children() {
			return props.children
		},
	})
}
