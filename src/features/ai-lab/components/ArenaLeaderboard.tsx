import { HelpTip } from '@/components/ui/spatial';
import type { EloEntry } from '../lib/elo';

/** Arena ranking, best first. The same table in the Arena and in its report. */
export function ArenaLeaderboard({
  entries,
  labels,
}: {
  entries: EloEntry[];
  labels: Record<string, string>;
}) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sp-12" aria-label="Leaderboard">
        <thead>
          <tr className="border-b border-sp-line text-left text-sp-11 text-sp-muted">
            <th className="py-2 pr-3 font-medium">Rank</th>
            <th className="py-2 pr-3 font-medium">Model</th>
            <th className="py-2 pr-3 text-right font-medium">
              <span className="inline-flex items-center gap-1">
                Rating
                <HelpTip label="Rating">
                  1000 is average, and beating a stronger model counts for more. When the 95% ranges
                  of two models overlap, more cases could swap their order.
                </HelpTip>
              </span>
            </th>
            <th className="py-2 pr-3 text-right font-medium">95% range</th>
            <th className="py-2 pr-3 text-right font-medium">Wins</th>
            <th className="py-2 pr-3 text-right font-medium">Losses</th>
            <th className="py-2 text-right font-medium">Ties</th>
          </tr>
        </thead>
        <tbody className="tabular-nums">
          {entries.map((entry, index) => {
            const rated = entry.games > 0;
            return (
              <tr key={entry.key} className="border-b border-sp-line">
                <td className="py-2 pr-3 text-sp-muted">{rated && index + 1}</td>
                <td className="py-2 pr-3 text-sp-text">{labels[entry.key] ?? entry.key}</td>
                <td className="py-2 pr-3 text-right text-sp-14 font-semibold text-sp-text">
                  {rated ? Math.round(entry.rating) : 'Not rated'}
                </td>
                <td className="py-2 pr-3 text-right text-sp-muted">
                  {rated && `${entry.ciLow}–${entry.ciHigh}`}
                </td>
                <td className="py-2 pr-3 text-right">{entry.wins}</td>
                <td className="py-2 pr-3 text-right">{entry.losses}</td>
                <td className="py-2 text-right">{entry.ties}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
