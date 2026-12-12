import { createStrategy, DEFAULT_PARAMS, type Params } from '../strategy.ts';
import { loadDataset, makeHello, phaseSeed, simulate } from '../u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c-kit/baselines/pilot/momentum/tools/sim.ts';

const [gridArg = '{}', baseArg = '{}', topArg = '20', failArg = '11'] = process.argv.slice(2);
const grid = JSON.parse(gridArg) as Record<string, unknown[]>;
const base = { ...DEFAULT_PARAMS, ...(JSON.parse(baseArg) as Partial<Params>) };
const ds = loadDataset(new URL('../u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c-kit', import.meta.url).pathname);
const hello = makeHello(phaseSeed('u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c', 'dev', ds.sha256));
const failKeys = failArg.split(',').map((key) => BigInt(key));
let combos: Record<string, unknown>[] = [{}];
for (const [key, values] of Object.entries(grid)) combos = combos.flatMap((combo) => values.map((value) => ({ ...combo, [key]: value })));
const midpoint = (ds.batches[0]!.slot + ds.endSlot) / 2;
const rows = [];
for (const combo of combos) {
  let sum = 0;
  let worst = Infinity;
  let exBest = 0;
  let fills = 0;
  let mints = 0;
  let trips = 0;
  let wins = 0;
  let dd = 0;
  let rejected = 0;
  const halves = [0, 0];
  for (const failKey of failKeys) {
    const result = simulate(ds, hello, createStrategy({ ...base, ...combo } as Params), { failKey });
    const net = Number(result.netPnl) / 1e9;
    const pnl = result.trips.map((trip) => Number(trip.pnl) / 1e9).sort((a, b) => b - a);
    sum += net;
    worst = Math.min(worst, net);
    exBest += (net - (pnl[0] ?? 0)) / failKeys.length;
    fills += result.fills / failKeys.length;
    mints += result.mints / failKeys.length;
    trips += result.trips.length / failKeys.length;
    wins += result.trips.filter((trip) => trip.pnl > 0n).length / failKeys.length;
    dd = Math.max(dd, result.maxDrawdown);
    rejected += result.rejected / failKeys.length;
    for (const trip of result.trips) halves[trip.open < midpoint ? 0 : 1] += Number(trip.pnl) / 1e9 / failKeys.length;
  }
  rows.push({ combo, net: sum / failKeys.length, worst, exBest, halves, fills, mints, trips, wins, dd, rejected });
}
rows.sort((a, b) => b.net - a.net);
for (const row of rows.slice(0, Number(topArg))) {
  console.log(`${row.net.toFixed(4)} worst ${row.worst.toFixed(4)} exBest ${row.exBest.toFixed(4)} [${row.halves[0]!.toFixed(3)} ${row.halves[1]!.toFixed(3)}] fills ${row.fills.toFixed(0)} mints ${row.mints.toFixed(0)} trips ${row.trips.toFixed(0)} wins ${row.wins.toFixed(0)} dd ${row.dd.toFixed(3)} rejected ${row.rejected.toFixed(0)} ${JSON.stringify(row.combo)}`);
}
console.log(`${combos.length} combos x ${failKeys.length} fail keys`);
