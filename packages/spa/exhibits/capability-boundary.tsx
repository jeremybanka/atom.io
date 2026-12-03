import type { Children, SpaElement, SpaRoot } from "@atom.io/spa"
import { render } from "@atom.io/spa"
import { CapabilityBoundary } from "@atom.io/spa/capability-boundary"
import { motionCapability } from "@atom.io/spa/motion"
import { styleCapability } from "@atom.io/spa/style"

const sliderCapabilities = [styleCapability()]

export function FilledSlider(props: {
	fill: string
	children?: Children
}): SpaElement {
	return (
		<CapabilityBoundary capabilities={sliderCapabilities}>
			<input type="range" style:var-fill={props.fill} />
			{props.children}
		</CapabilityBoundary>
	)
}

export function mountDemo(host: Element): SpaRoot {
	return render(
		() => (
			<FilledSlider fill="30%">
				<output motion:animate={{ opacity: 1 }}>30%</output>
			</FilledSlider>
		),
		host,
		{ capabilities: [motionCapability()] },
	)
}
