import "@librefonts/segnavia/font.css"

import { render } from "@atom.io/spa"

import { connect } from "./client.ts"
import { RaceView } from "./view.tsx"

render(() => <RaceView />, document.querySelector<HTMLElement>("#app")!)
void connect()
