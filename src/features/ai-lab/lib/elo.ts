// Fold pairwise match results into a rating leaderboard + win-rate matrix.
// Ratings are a Bradley-Terry fit (order-independent, unlike sequential Elo,
// where the same matches in another order gave different ratings) reported on
// the familiar Elo scale, with a 95% interval from the fit's standard error,
// so a gap that a few matches could flip shows as overlapping ranges. Pure and
// deterministic.

/** One head-to-head result between two model keys. */
export interface PairwiseMatch {
  a: string;
  b: string;
  /** 'a' = a won, 'b' = b won, 'tie'. 'error' = the match failed and is not scored. */
  winner: 'a' | 'b' | 'tie' | 'error';
  error?: string;
}

/** Why a match failed, with the models' names in place of their internal keys. */
export function matchErrorText(match: PairwiseMatch, labels: Record<string, string>): string {
  return [match.a, match.b].reduce(
    (text, key) => text.replaceAll(key, labels[key] ?? key),
    match.error ?? 'unknown error'
  );
}

export interface EloEntry {
  key: string;
  /** Bradley-Terry strength on the Elo scale (1000 = average). */
  rating: number;
  /** 95% interval for `rating`; equal to `rating` when the model has no games. */
  ciLow: number;
  ciHigh: number;
  wins: number;
  losses: number;
  ties: number;
  games: number;
}

export interface WinRateCell {
  /** Wins of row vs column / decisive games (ties excluded). null = no games. */
  rate: number | null;
  wins: number;
  losses: number;
  ties: number;
}

const DEFAULT_RATING = 1000;
const ELO_SCALE = 400 / Math.LN10;
const Z_95 = 1.96;
const MM_ITERATIONS = 200;

type Scored = { a: string; b: string; scoreA: number };

/** Index a dense array built to length n (never out of range here). */
const at = (values: readonly number[], i: number): number => values[i] ?? 0;

/**
 * Bradley-Terry strengths by the minorization-maximization update. Each model
 * also plays one virtual tie against a fixed average opponent: a light prior
 * that keeps an undefeated model's strength finite and pulls models with few
 * games toward the average. Returns each rating on the Elo scale and its
 * standard error from the fit's Fisher information.
 */
function fitBradleyTerry(
  keys: readonly string[],
  matches: readonly Scored[]
): Map<string, { rating: number; standardError: number }> {
  const index = new Map(keys.map((key, i) => [key, i]));
  const n = keys.length;
  const wins = new Array<number>(n).fill(0.5); // the virtual tie's half win
  const pairs: Array<[number, number]> = [];
  for (const match of matches) {
    const i = index.get(match.a);
    const j = index.get(match.b);
    if (i === undefined || j === undefined || i === j) continue;
    wins[i] = at(wins, i) + match.scoreA;
    wins[j] = at(wins, j) + 1 - match.scoreA;
    pairs.push([i, j]);
  }
  let strength = new Array<number>(n).fill(1);
  for (let iteration = 0; iteration < MM_ITERATIONS; iteration++) {
    const denominator = strength.map((p) => 1 / (p + 1)); // the virtual opponent
    for (const [i, j] of pairs) {
      const shared = 1 / (at(strength, i) + at(strength, j));
      denominator[i] = at(denominator, i) + shared;
      denominator[j] = at(denominator, j) + shared;
    }
    const next = strength.map((_, i) => at(wins, i) / at(denominator, i));
    let delta = 0;
    for (let i = 0; i < n; i++) delta = Math.max(delta, Math.abs(at(next, i) - at(strength, i)));
    strength = next;
    if (delta < 1e-9) break;
  }
  // Information about log-strength: sum of p_i p_j / (p_i + p_j)^2 over games.
  const information = strength.map((p) => p / (p + 1) ** 2);
  for (const [i, j] of pairs) {
    const pi = at(strength, i);
    const pj = at(strength, j);
    const term = (pi * pj) / (pi + pj) ** 2;
    information[i] = at(information, i) + term;
    information[j] = at(information, j) + term;
  }
  const logMean = strength.reduce((sum, p) => sum + Math.log(p), 0) / Math.max(1, n);
  return new Map(
    keys.map((key, i) => [
      key,
      {
        rating: DEFAULT_RATING + ELO_SCALE * (Math.log(at(strength, i)) - logMean),
        standardError: ELO_SCALE / Math.sqrt(at(information, i)),
      },
    ])
  );
}

/**
 * Compute ratings from a set of matches. A tie scores 0.5 / 0.5; errored
 * matches are left out. The result does not depend on match order.
 */
export function computeElo(keys: string[], matches: PairwiseMatch[]): EloEntry[] {
  const all = [...keys];
  const stat = new Map<string, { wins: number; losses: number; ties: number; games: number }>();
  const ensure = (k: string) => {
    if (!stat.has(k)) {
      stat.set(k, { wins: 0, losses: 0, ties: 0, games: 0 });
      if (!all.includes(k)) all.push(k);
    }
  };
  for (const k of keys) ensure(k);

  const scored: Scored[] = [];
  for (const m of matches) {
    if (m.winner === 'error') continue;
    ensure(m.a);
    ensure(m.b);
    scored.push({ a: m.a, b: m.b, scoreA: m.winner === 'a' ? 1 : m.winner === 'b' ? 0 : 0.5 });
    const stA = stat.get(m.a)!;
    const stB = stat.get(m.b)!;
    stA.games++;
    stB.games++;
    if (m.winner === 'a') {
      stA.wins++;
      stB.losses++;
    } else if (m.winner === 'b') {
      stB.wins++;
      stA.losses++;
    } else {
      stA.ties++;
      stB.ties++;
    }
  }

  const fitted = fitBradleyTerry(all, scored);
  return all
    .map((key) => {
      const s = stat.get(key)!;
      const fit = fitted.get(key);
      const exact = fit?.rating ?? DEFAULT_RATING;
      const rating = Math.round(exact);
      const margin = s.games > 0 && fit ? Z_95 * fit.standardError : 0;
      return {
        key,
        rating,
        ciLow: Math.round(exact - margin),
        ciHigh: Math.round(exact + margin),
        ...s,
      };
    })
    .sort(
      (x, y) =>
        // Its rating is only the starting value when nothing it did could be judged.
        Number(y.games > 0) - Number(x.games > 0) ||
        y.rating - x.rating ||
        x.key.localeCompare(y.key)
    );
}

/** Build a row×column win-rate matrix (row vs column) keyed by model. */
export function winRateMatrix(
  keys: string[],
  matches: PairwiseMatch[]
): Record<string, Record<string, WinRateCell>> {
  const matrix: Record<string, Record<string, WinRateCell>> = {};
  for (const r of keys) {
    matrix[r] = {};
    for (const c of keys) matrix[r]![c] = { rate: null, wins: 0, losses: 0, ties: 0 };
  }
  const bump = (r: string, c: string, kind: 'wins' | 'losses' | 'ties') => {
    if (!matrix[r]) matrix[r] = {};
    if (!matrix[r]![c]) matrix[r]![c] = { rate: null, wins: 0, losses: 0, ties: 0 };
    matrix[r]![c]![kind]++;
  };
  for (const m of matches) {
    if (m.winner === 'error') continue;
    if (m.winner === 'a') {
      bump(m.a, m.b, 'wins');
      bump(m.b, m.a, 'losses');
    } else if (m.winner === 'b') {
      bump(m.a, m.b, 'losses');
      bump(m.b, m.a, 'wins');
    } else {
      bump(m.a, m.b, 'ties');
      bump(m.b, m.a, 'ties');
    }
  }
  for (const r of Object.keys(matrix)) {
    for (const c of Object.keys(matrix[r]!)) {
      const cell = matrix[r]![c]!;
      const decisive = cell.wins + cell.losses;
      cell.rate = decisive > 0 ? cell.wins / decisive : null;
    }
  }
  return matrix;
}

/** Two models next to each other on the leaderboard whose 95% ranges overlap. */
export interface UnsettledPair {
  higher: string;
  lower: string;
  /**
   * Rough count of further games each of the two needs before the ranges
   * separate, assuming the gap holds (ranges narrow with the square root of
   * games). Undefined when the ratings are tied, so no amount is enough.
   */
  moreGames?: number;
}

/**
 * Adjacent leaderboard pairs whose order a few more matches could flip. The
 * leaderboard must be sorted by rating, highest first, as computeElo returns it.
 */
export function unsettledPairs(leaderboard: EloEntry[]): UnsettledPair[] {
  const out: UnsettledPair[] = [];
  for (let i = 0; i + 1 < leaderboard.length; i++) {
    const hi = leaderboard[i];
    const lo = leaderboard[i + 1];
    if (!hi || !lo || hi.games === 0 || lo.games === 0) continue;
    if (lo.ciHigh < hi.ciLow) continue;
    const gap = hi.rating - lo.rating;
    const halfWidths = (hi.ciHigh - hi.ciLow) / 2 + (lo.ciHigh - lo.ciLow) / 2;
    const pair: UnsettledPair = { higher: hi.key, lower: lo.key };
    if (gap > 0 && halfWidths > 0) {
      const games = Math.min(hi.games, lo.games);
      const needed = Math.ceil(games * (halfWidths / gap) ** 2);
      pair.moreGames = Math.max(1, needed - games);
    }
    out.push(pair);
  }
  return out;
}
