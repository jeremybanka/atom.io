import "./css-presence.css"

import type { Children, SpaElement, SpaRoot } from "@atom.io/spa"
import { render, useGetter, useSetter } from "@atom.io/spa"
import { CapabilityBoundary } from "@atom.io/spa/capability-boundary"
import { cssPresenceCapability } from "@atom.io/spa/css-presence"
import { motionCapability } from "@atom.io/spa/motion"
import { atom } from "atom.io"

const panelCapabilities = [cssPresenceCapability()]
const panelOpenAtom = atom<boolean>({ key: `panelOpen`, default: false })

export function PresencePanel(props: {
	open: boolean
	children?: Children
}): SpaElement {
	return (
		<CapabilityBoundary capabilities={panelCapabilities}>
			{props.open && (
				<aside class="css-panel" css:enter css:exit>
					{props.children}
				</aside>
			)}
		</CapabilityBoundary>
	)
}

export function mountDemo(host: Element): SpaRoot {
	return render(
		() => {
			const getOpen = useGetter(panelOpenAtom)
			const setOpen = useSetter(panelOpenAtom)
			return (
				<>
					<button
						onClick={() => {
							setOpen((open) => !open)
						}}
					>
						Toggle panel
					</button>
					<PresencePanel open={getOpen()}>
						<p motion:animate={{ opacity: 1 }}>Panel content</p>
					</PresencePanel>
				</>
			)
		},
		host,
		{ capabilities: [motionCapability()] },
	)
}
