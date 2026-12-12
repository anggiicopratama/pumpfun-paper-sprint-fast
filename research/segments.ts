import { createStrategy, DEFAULT_PARAMS, type Params } from '../strategy.ts';
import { loadDataset, makeHello, phaseSeed, simulate } from '../u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c-kit/baselines/pilot/momentum/tools/sim.ts';

const params = { ...DEFAULT_PARAMS, ...(JSON.parse(process.argv[2] ?? '{}') as Partial<Params>) };
const failKeys = (process.argv[3] ?? '11,22').split(',').map(BigInt);
const kit = new URL('../u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c-kit', import.meta.url).pathname;
const full = loadDataset(kit);
const hello = makeHello(phaseSeed('u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c', 'dev', full.sha256));
const first = full.batches[0]!.slot;
const width = Math.ceil((full.endSlot - first) / 4);
for (let part = 0; part < 4; part++) {
  const start = first + part * width;
  const endSlot = part === 3 ? full.endSlot : start + width - 1;
  const inWindow = full.batches.filter((batch) => batch.slot >= start && batch.slot <= endSlot);
  const created = new Set<string>();
  for (const batch of inWindow) for (const event of batch.events) if (event.event === 'CreateEvent') created.add(event.mint);
  const batches = inWindow.map((batch) => ({ ...batch, events: batch.events.filter((event) => created.has(event.mint)) })).filter((batch) => batch.events.length > 0);
  const ds = { ...full, batches, endSlot };
  let net = 0;
  let worst = Infinity;
  let mints = 0;
  let trips = 0;
  let wins = 0;
  let dd = 0;
  for (const failKey of failKeys) {
    const result = simulate(ds, hello, createStrategy(params), { failKey });
    const value = Number(result.netPnl) / 1e9;
    net += value / failKeys.length;
    worst = Math.min(worst, value);
    mints += result.mints / failKeys.length;
    trips += result.trips.length / failKeys.length;
    wins += result.trips.filter((trip) => trip.pnl > 0n).length / failKeys.length;
    dd = Math.max(dd, result.maxDrawdown);
  }
  console.log(JSON.stringify({ part, start, endSlot, batches: ds.batches.length, net, worst, mints, trips, wins, drawdown: dd }));
}
