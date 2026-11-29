/** Simulate a response locally so the exhibit can run in an isolated frame. */
export function delayedValue<T>(value: T, delay = 750): Promise<T> {
	return new Promise((resolve) => {
		setTimeout(() => {
			resolve(value)
		}, delay)
	})
}
