import "@atom.io/devtools/css"

import {
	type AtomIODevtoolsHandle,
	type AtomIODevtoolsProps,
	captureEcologySnapshot,
	type EcologyRootTrace,
	type EcologySnapshot,
	mountAtomIODevtools,
	traceEcologyRoots,
} from "@atom.io/devtools"
import {
	type EcologyHandle,
	type EcologyProps,
	mountEcology,
} from "@atom.io/devtools/ecology"
import type { Silo } from "atom.io"

export const props: AtomIODevtoolsProps = { hideByDefault: true }
export const mount: (
	host: Element,
	options?: AtomIODevtoolsProps,
) => AtomIODevtoolsHandle = mountAtomIODevtools
export const mountExplorer: (
	host: Element,
	options: EcologyProps,
) => EcologyHandle = mountEcology

export function ecology(
	store: Silo[`store`],
): [EcologySnapshot, EcologyRootTrace] {
	const snapshot = captureEcologySnapshot(store)
	return [snapshot, traceEcologyRoots(snapshot, `selected`)]
}
