import type { SpaElement } from "@atom.io/spa"
import { MeshToonMaterial } from "@atom.io/spa/three"
import {
	DataTexture,
	LinearFilter,
	LinearMipmapLinearFilter,
	NearestFilter,
	RedFormat,
	RepeatWrapping,
	SRGBColorSpace,
	MeshToonMaterial as ThreeToonMaterial,
	type ColorRepresentation,
	type MeshToonMaterialParameters,
	type Texture,
} from "three"

// Three hard bands of light give the toon shading its stiff steps.
const TOON_STEPS: Texture = (() => {
	const steps = new DataTexture(new Uint8Array([105, 178, 255]), 3, 1, RedFormat)
	steps.minFilter = NearestFilter
	steps.magFilter = NearestFilter
	steps.generateMipmaps = false
	steps.needsUpdate = true
	return steps
})()

const SIZE = 128

// Tileable value noise: a few octaves of blotches with fine grain on top.
const NOISE = (() => {
	let seed = 20_260_405
	const random = () => (seed = (seed * 16_807) % 2_147_483_647) / 2_147_483_647
	const value = new Float32Array(SIZE * SIZE)
	for (const [cells, weight] of [
		[4, 0.35],
		[16, 0.3],
		[64, 0.35],
	] as const) {
		const lattice = Array.from({ length: cells * cells }, random)
		const at = (x: number, y: number) =>
			lattice[(y % cells) * cells + (x % cells)]
		for (let y = 0; y < SIZE; y++) {
			const fy = (y * cells) / SIZE
			const y0 = Math.floor(fy)
			const ty = (fy - y0) ** 2 * (3 - 2 * (fy - y0))
			for (let x = 0; x < SIZE; x++) {
				const fx = (x * cells) / SIZE
				const x0 = Math.floor(fx)
				const tx = (fx - x0) ** 2 * (3 - 2 * (fx - x0))
				const top = at(x0, y0) + (at(x0 + 1, y0) - at(x0, y0)) * tx
				const bottom =
					at(x0, y0 + 1) + (at(x0 + 1, y0 + 1) - at(x0, y0 + 1)) * tx
				value[y * SIZE + x] += weight * (top + (bottom - top) * ty)
			}
		}
	}
	const pixels = new Uint8Array(SIZE * SIZE * 4)
	for (const [index, amount] of value.entries()) {
		const shade = Math.round(206 + amount * 49)
		pixels.set([shade, shade, shade, 255], index * 4)
	}
	return pixels
})()

const grains = new Map<string, Texture>()

/** A shared noise texture, repeated `x` by `y` times across a surface's UVs. */
function grain(x: number, y = x): Texture {
	const key = `${x}:${y}`
	let texture = grains.get(key)
	if (!texture) {
		texture = new DataTexture(NOISE, SIZE, SIZE)
		texture.wrapS = RepeatWrapping
		texture.wrapT = RepeatWrapping
		texture.repeat.set(x, y)
		texture.colorSpace = SRGBColorSpace
		texture.magFilter = LinearFilter
		texture.minFilter = LinearMipmapLinearFilter
		texture.generateMipmaps = true
		texture.needsUpdate = true
		grains.set(key, texture)
	}
	return texture
}

/** A toon material for imperative scene code. */
export function toonMaterial(
	options: MeshToonMaterialParameters,
	repeat: [x: number, y: number] = [1, 1],
): ThreeToonMaterial {
	return new ThreeToonMaterial({
		gradientMap: TOON_STEPS,
		map: grain(...repeat),
		...options,
	})
}

/** A faceted toon material with the shared noise texture. */
export function Toon(props: {
	color: ColorRepresentation
	emissive?: ColorRepresentation
	emissiveIntensity?: number
	repeat?: number
}): SpaElement {
	return (
		<MeshToonMaterial
			color={props.color}
			emissive={props.emissive ?? "#000000"}
			emissiveIntensity={props.emissiveIntensity ?? 1}
			gradientMap={TOON_STEPS}
			map={grain(props.repeat ?? 2)}
			ref={(material) => {
				// Three's renderer honors flat shading on toon materials, though its types omit it.
				if (material) Object.assign(material, { flatShading: true })
			}}
		/>
	)
}
