import { BPS, type Batch, type BotState, type OrderInput, type Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  entryMinRq: number;
  entryMaxRq: number;
  confirmedMinRq: number;
  minTrades: number;
  minBuyers: number;
  maxFirstBuyers: number;
  maxEntryAge: number;
  recentTrades: number;
  minRecentBuys: number;
  minRecentBuyers: number;
  minRecentNet: number;
  maxWalletShareBps: number;
  skipDevSold: boolean;
  tranche: number;
  maxPosition: number;
  maxAdds: number;
  addStepRq: number;
  addMinProfitBps: number;
  takeProfitBps: number;
  stopLossBps: number;
  reserveTrailBps: number;
  shockBps: number;
  exitOnDevSell: boolean;
  maxHold: number;
  maxRoundTrips: number;
  cooldownSlots: number;
  doorRq: number;
  maxEntriesPerBatch: number;
  slippageBps: number;
  probeTarget: number;
  probeAmount: number;
  probeMinRq: number;
  probeMaxRq: number;
  probeHoldSlots: number;
}

export const DEFAULT_PARAMS: Params = {
  entryMinRq: 45_000_000_000,
  entryMaxRq: 85_000_000_000,
  confirmedMinRq: 24_000_000_000,
  minTrades: 20,
  minBuyers: 10,
  maxFirstBuyers: 6,
  maxEntryAge: 1_000,
  recentTrades: 20,
  minRecentBuys: 10,
  minRecentBuyers: 5,
  minRecentNet: 0,
  maxWalletShareBps: 10_000,
  skipDevSold: true,
  tranche: 800_000_000,
  maxPosition: 4_800_000_000,
  maxAdds: 12,
  addStepRq: 100_000_000,
  addMinProfitBps: 0,
  takeProfitBps: 1_000_000,
  stopLossBps: 1_000_000,
  reserveTrailBps: 3_200,
  shockBps: 3_000,
  exitOnDevSell: true,
  maxHold: 1_000_000,
  maxRoundTrips: 1,
  cooldownSlots: 0,
  doorRq: 85_000_000_000,
  maxEntriesPerBatch: 2,
  slippageBps: 10_000,
  probeTarget: 30,
  probeAmount: 10_000_000,
  probeMinRq: 1_100_000_000,
  probeMaxRq: 5_000_000_000,
  probeHoldSlots: 0,
};

interface Tick {
  slot: number;
  buy: boolean;
  sol: bigint;
  user: Pubkey;
}

interface Coin {
  creator: Pubkey;
  createdSlot: number;
  trades: number;
  buyers: Set<Pubkey>;
  firstBuyers: Set<Pubkey>;
  recent: Tick[];
  rq: bigint;
  vq: bigint;
  vt: bigint;
  devSold: boolean;
  shock: boolean;
  done: boolean;
  roundTrips: number;
  coolUntil: number;
  adds: number;
  lastAddRq: bigint;
}

interface Held {
  openedSlot: number;
  txPaid: bigint;
  peakValue: bigint;
  peakRq: bigint;
  devSoldAtOpen: boolean;
  exiting: boolean;
  probe: boolean;
}

const FEE_BPS = 125n;

function liquidation(tokens: bigint, vq: bigint, vt: bigint, rq: bigint): bigint {
  if (tokens <= 0n || vt + tokens <= 0n) return 0n;
  let quote = (tokens * vq) / (vt + tokens);
  if (quote > rq) quote = rq;
  return quote - (quote * FEE_BPS + BPS - 1n) / BPS;
}

export function createStrategy(p: Params = DEFAULT_PARAMS) {
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Held>();
  const minRq = BigInt(p.entryMinRq);
  const maxRq = BigInt(p.entryMaxRq);
  const tranche = BigInt(p.tranche);
  const maxPosition = BigInt(p.maxPosition);
  const addStep = BigInt(p.addStepRq);
  const door = BigInt(p.doorRq);
  const minRecentNet = BigInt(p.minRecentNet);
  const probeAmount = BigInt(p.probeAmount);
  const probeMinRq = BigInt(p.probeMinRq);
  const probeMaxRq = BigInt(p.probeMaxRq);
  const confirmedMinRq = BigInt(p.confirmedMinRq);
  let probeCount = 0;
  let confirmed = p.confirmedMinRq === 0;

  function pending(state: BotState, mint: Pubkey, side?: 'buy' | 'sell'): boolean {
    for (const order of state.pending.values()) {
      if (order.order.mint === mint && (side === undefined || order.order.side === side)) return true;
    }
    return false;
  }

  function demand(c: Coin): boolean {
    if (c.recent.length < p.recentTrades) return false;
    const ticks = c.recent.slice(-p.recentTrades);
    let buys = 0;
    let net = 0n;
    const wallets = new Set<Pubkey>();
    const volume = new Map<Pubkey, bigint>();
    let total = 0n;
    for (const tick of ticks) {
      if (tick.buy) {
        buys++;
        net += tick.sol;
        wallets.add(tick.user);
        volume.set(tick.user, (volume.get(tick.user) ?? 0n) + tick.sol);
        total += tick.sol;
      } else net -= tick.sol;
    }
    if (buys < p.minRecentBuys || wallets.size < p.minRecentBuyers || net < minRecentNet) return false;
    if (total > 0n) {
      let largest = 0n;
      for (const amount of volume.values()) if (amount > largest) largest = amount;
      if (largest * BPS > total * BigInt(p.maxWalletShareBps)) return false;
    }
    return true;
  }

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const touched = new Set<Pubkey>();
      for (const event of batch.events) {
        const mint = event.mint;
        let c = coins.get(mint);
        if (event.event === 'CreateEvent') {
          c = {
            creator: event.creator,
            createdSlot: event.slot,
            trades: 0,
            buyers: new Set(),
            firstBuyers: new Set(),
            recent: [],
            rq: 0n,
            vq: BigInt(event.virtual_quote_reserves),
            vt: BigInt(event.virtual_token_reserves),
            devSold: false,
            shock: false,
            done: false,
            roundTrips: 0,
            coolUntil: 0,
            adds: 0,
            lastAddRq: 0n,
          };
          coins.set(mint, c);
          continue;
        }
        if (c === undefined) continue;
        if (event.event === 'CompleteEvent') {
          if (!c.devSold && c.trades >= p.minTrades && c.firstBuyers.size <= p.maxFirstBuyers && event.slot - c.createdSlot >= 100 && event.slot - c.createdSlot <= p.maxEntryAge) confirmed = true;
          c.done = true;
          continue;
        }
        c.trades++;
        c.rq = BigInt(event.real_quote_reserves);
        c.vq = BigInt(event.virtual_quote_reserves);
        c.vt = BigInt(event.virtual_token_reserves);
        const sol = BigInt(event.sol_amount);
        if (event.is_buy) {
          c.buyers.add(event.user);
          if (event.slot === c.createdSlot) c.firstBuyers.add(event.user);
        } else {
          if (event.user === c.creator) c.devSold = true;
          const before = c.rq + sol;
          if (before > 0n && sol * BPS >= before * BigInt(p.shockBps)) c.shock = true;
        }
        c.recent.push({ slot: event.slot, buy: event.is_buy, sol, user: event.user });
        if (c.recent.length > 100) c.recent.shift();
        touched.add(mint);
      }

      const tx = state.txFeeLamports();
      const orders: OrderInput[] = [];
      let buying = 0n;
      const marks = new Map(batch.marks.map((mark) => [mark.mint, mark]));

      for (const fill of batch.fills) {
        const h = held.get(fill.mint);
        if (h === undefined) continue;
        if (fill.status !== 'rejected') h.txPaid += BigInt(fill.tx_fee_lamports);
        if (fill.side === 'sell') h.exiting = false;
      }

      for (const [mint, position] of state.positions) {
        if (orders.length >= state.hello.caps.max_orders_per_batch) break;
        const c = coins.get(mint);
        const curve = state.curves.get(mint);
        if (c === undefined || curve === undefined || curve.complete || position.token_amount === 0n) continue;
        let h = held.get(mint);
        if (h === undefined) {
          h = { openedSlot: state.slot, txPaid: tx, peakValue: 0n, peakRq: c.rq, devSoldAtOpen: c.devSold, exiting: false, probe: false };
          held.set(mint, h);
        }
        if (h.exiting || pending(state, mint, 'sell')) continue;
        if (h.probe) {
          if (state.slot - h.openedSlot >= p.probeHoldSlots) {
            orders.push({ side: 'sell', mint, token_amount: position.token_amount, max_slippage_bps: p.slippageBps });
            h.exiting = true;
          }
          continue;
        }
        const mark = marks.get(mint);
        const vq = mark === undefined ? curve.virtual_quote_reserves : BigInt(mark.virtual_quote_reserves);
        const vt = mark === undefined ? curve.virtual_token_reserves : BigInt(mark.virtual_token_reserves);
        const rq = mark === undefined ? curve.real_quote_reserves : BigInt(mark.real_quote_reserves);
        const value = liquidation(position.token_amount, vq, vt, rq) - tx;
        const basis = position.cost_lamports + h.txPaid;
        if (value > h.peakValue) h.peakValue = value;
        if (rq > h.peakRq) h.peakRq = rq;
        const profitable = basis > 0n && value * BPS >= basis * (BPS + BigInt(p.addMinProfitBps));
        const take = basis > 0n && value * BPS >= basis * (BPS + BigInt(p.takeProfitBps));
        const stop = basis > 0n && value * BPS <= basis * (BPS - BigInt(p.stopLossBps));
        const trail = h.peakRq > 0n && rq * BPS <= h.peakRq * (BPS - BigInt(p.reserveTrailBps));
        const devExit = p.exitOnDevSell && c.devSold && !h.devSoldAtOpen;
        if (take || stop || trail || devExit || c.shock || rq >= door || state.slot - h.openedSlot >= p.maxHold) {
          orders.push({ side: 'sell', mint, token_amount: position.token_amount, max_slippage_bps: p.slippageBps });
          h.exiting = true;
          c.roundTrips++;
          c.done = c.roundTrips >= p.maxRoundTrips;
          c.coolUntil = state.slot + p.cooldownSlots;
          continue;
        }
        if (c.adds >= p.maxAdds || pending(state, mint) || c.rq >= door || !profitable || !demand(c)) continue;
        if (c.lastAddRq > 0n && c.rq < c.lastAddRq + addStep) continue;
        const spent = position.cost_lamports;
        if (spent >= maxPosition) continue;
        let amount = maxPosition - spent;
        if (amount > tranche) amount = tranche;
        const cap = (state.maxBuyLamports(mint) * 95n) / 100n;
        if (amount > cap) amount = cap;
        if (amount < 10_000_000n || state.freeCashLamports() < buying + amount + tx) continue;
        orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: p.slippageBps });
        buying += amount + tx;
        c.adds++;
        c.lastAddRq = c.rq;
      }

      let entries = 0;
      let open = state.committedPositionCount();
      let free = state.freeCashLamports() - buying;
      const mainCap = Math.max(1, state.hello.caps.max_open_positions - (probeCount < p.probeTarget ? 1 : 0));
      for (const mint of touched) {
        if (entries >= p.maxEntriesPerBatch || open >= mainCap) break;
        if (orders.length >= state.hello.caps.max_orders_per_batch) break;
        const c = coins.get(mint);
        if (c === undefined || c.done || state.slot < c.coolUntil || state.positions.has(mint) || pending(state, mint)) continue;
        const floor = confirmed && confirmedMinRq > 0n ? confirmedMinRq : minRq;
        if (c.rq < floor || c.rq >= maxRq || c.trades < p.minTrades || c.buyers.size < p.minBuyers) continue;
        if (c.firstBuyers.size > p.maxFirstBuyers || state.slot - c.createdSlot > p.maxEntryAge) continue;
        if ((p.skipDevSold && c.devSold) || c.shock || !demand(c)) continue;
        let amount = tranche;
        const cap = (state.maxBuyLamports(mint) * 95n) / 100n;
        if (amount > cap) amount = cap;
        if (amount < 10_000_000n || free < amount + tx) continue;
        orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: p.slippageBps });
        c.adds = 0;
        c.lastAddRq = c.rq;
        held.set(mint, { openedSlot: state.slot, txPaid: 0n, peakValue: 0n, peakRq: c.rq, devSoldAtOpen: c.devSold, exiting: false, probe: false });
        free -= amount + tx;
        entries++;
        open++;
      }
      for (const mint of touched) {
        if (probeCount >= p.probeTarget || open >= state.hello.caps.max_open_positions) break;
        if (orders.length >= state.hello.caps.max_orders_per_batch) break;
        const c = coins.get(mint);
        if (c === undefined || c.done || held.has(mint) || state.positions.has(mint) || pending(state, mint)) continue;
        if (c.rq < probeMinRq || c.rq >= probeMaxRq || c.shock) continue;
        const cap = (state.maxBuyLamports(mint) * 95n) / 100n;
        const amount = probeAmount < cap ? probeAmount : cap;
        if (amount < 10_000_000n || free < amount + tx) continue;
        orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: p.slippageBps });
        held.set(mint, { openedSlot: state.slot, txPaid: 0n, peakValue: 0n, peakRq: c.rq, devSoldAtOpen: c.devSold, exiting: false, probe: true });
        c.done = true;
        probeCount++;
        free -= amount + tx;
        open++;
      }
      for (const mint of touched) coins.get(mint)!.shock = false;
      return orders;
    },
  };
}
