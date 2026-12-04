import { GRID, startRace, standings, stepRace, TICK_HZ } from "../src/race.ts"

let race = startRace(1, new Set())
for (let i = 0; i < 120 * TICK_HZ && race.phase !== "finished"; i++)
	race = stepRace(race, new Map())
if (race.phase !== "finished" || race.drivers.length !== GRID)
	throw new Error("Bot race did not finish")
console.log(
	JSON.stringify(
		standings(race).map(({ id, finished }) => ({ id, ticks: finished })),
		null,
		2,
	),
)
