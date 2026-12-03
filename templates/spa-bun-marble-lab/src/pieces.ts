import type { PieceKind } from "./track.ts"

export const PIECES: Record<PieceKind, { name: string; mark: string }> = {
	straight: { name: `Straight`, mark: `↑` },
	left: { name: `Left turn`, mark: `↰` },
	right: { name: `Right turn`, mark: `↱` },
	drop: { name: `Drop`, mark: `↘` },
}
