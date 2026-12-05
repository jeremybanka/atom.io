import type { AnimationPlaybackControls } from "motion"
import { frameSteps } from "motion"

export function seekAnimation(
	animation: AnimationPlaybackControls,
	time: number,
): void {
	animation.time = time
	frameSteps.update.process({
		delta: 0,
		timestamp: performance.now(),
		isProcessing: true,
	})
}
