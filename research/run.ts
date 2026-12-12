import { createStrategy, DEFAULT_PARAMS, type Params } from '../strategy.ts';
import { loadDataset, makeHello, phaseSeed, simulate } from '../u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c-kit/baselines/pilot/momentum/tools/sim.ts';

const params = { ...DEFAULT_PARAMS, ...(JSON.parse(process.argv[2] ?? '{}') as Partial<Params>) };
const failKey = BigInt(process.argv[3] ?? '11');
const kit = new URL('../u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c-kit', import.meta.url).pathname;
const ds = loadDataset(kit);
const hello = makeHello(phaseSeed('u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c', 'dev', ds.sha256));
const result = simulate(ds, hello, createStrategy(params), { failKey });
console.log(JSON.stringify({ net: Number(result.netPnl) / 1e9, fills: result.fills, mints: result.mints, trips: result.trips.length, wins: result.trips.filter((trip) => trip.pnl > 0n).length, drawdown: result.maxDrawdown, rejected: result.rejected, reasons: result.rejectReasons, failed: result.failed }, null, 2));
for (const trip of result.trips) console.log(`${trip.pnl >= 0n ? '+' : '-'} ${(Number(trip.pnl) / 1e9).toFixed(6)} open ${trip.open} held ${trip.close - trip.open} ${trip.mint}`);
