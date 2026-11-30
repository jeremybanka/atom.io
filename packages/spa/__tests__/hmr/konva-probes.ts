import type Konva from "konva"

export const konvaProbe = {
	cacheBuilds: 0,
	retired: undefined as
		| { rect: Konva.Rect; transformer: Konva.Transformer }
		| undefined,
}
