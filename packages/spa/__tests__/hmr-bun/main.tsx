import "./setup.ts"

import { render } from "@atom.io/spa"

import Counter from "./Counter.tsx"

render(() => <Counter />, document.querySelector(`main`)!)
