import type { EcologySnapshot } from "./ecology.ts"

/** Keep downstream paths ending at an actual page read, and the selected state's immediate inputs. */
export function tracePageReads(
	snapshot: EcologySnapshot | undefined,
	selected: string,
	reads: Set<string>,
): { reachable: Set<string>; edges: EcologySnapshot[`edges`] } {
	const edges = snapshot?.edges ?? []
	const upstream = new Map<string, string[]>(),
		downstream = new Map<string, string[]>()
	function link(index: Map<string, string[]>, from: string, to: string) {
		const keys = index.get(from)
		if (keys) keys.push(to)
		else index.set(from, [to])
	}
	for (const { dependency, selector } of edges) {
		link(upstream, selector, dependency)
		link(downstream, dependency, selector)
	}
	const reachable = new Set([selected])
	for (const key of reachable)
		for (const next of downstream.get(key) ?? []) reachable.add(next)
	const paths = new Set([...reads].filter((key) => reachable.has(key)))
	for (const key of paths)
		for (const prev of upstream.get(key) ?? [])
			if (reachable.has(prev)) paths.add(prev)
	return {
		reachable,
		edges: edges.filter(
			(edge) =>
				edge.selector === selected ||
				(paths.has(edge.dependency) && paths.has(edge.selector)),
		),
	}
}
