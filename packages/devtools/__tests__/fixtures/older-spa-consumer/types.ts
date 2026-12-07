import "@atom.io/devtools/css"

import { AtomIODevtools, type AtomIODevtoolsProps } from "@atom.io/devtools"
import { Ecology, type EcologyProps } from "@atom.io/devtools/ecology"
// The application's own, older SPA: devtools' components must satisfy its types.
import type { Component } from "@atom.io/spa"

export const component: Component<AtomIODevtoolsProps> = AtomIODevtools
export const ecologyComponent: Component<EcologyProps> = Ecology
