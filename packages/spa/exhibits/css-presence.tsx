import "./css-presence.css"

import type { SpaElement } from "@atom.io/spa"
import { useGetter, useSetter } from "@atom.io/spa"
import { cssPresenceCapability } from "@atom.io/spa/css-presence"
import { atom } from "atom.io"

const cssPanelVisibleAtom = atom<boolean>({
	key: `cssPanelVisible`,
	default: true,
})

export default function DismissiblePanel(): SpaElement {
	const getCssPanelVisible = useGetter(cssPanelVisibleAtom)
	const setCssPanelVisible = useSetter(cssPanelVisibleAtom)
	return (
		<section>
			<button
				onClick={() => {
					setCssPanelVisible((visible) => !visible)
				}}
			>
				Toggle panel
			</button>
			{getCssPanelVisible() && (
				<aside class="css-panel" key="panel" css:enter css:exit>
					Style the entrance and exit with CSS.
				</aside>
			)}
		</section>
	)
}

DismissiblePanel.capabilities = [cssPresenceCapability()]
