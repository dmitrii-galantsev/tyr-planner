// One match as the replay analyzer keeps it: who played what, who killed whom, how the teams' health went and
// how it ended. A few kilobytes, so hundreds fit in the browser (IndexedDB) and in an exported file; the replay
// itself (5 MB or so) is read once and never kept or sent anywhere. No DOM: runs in a worker and in Node.
import { replayBuilds, wallClock } from './replay.js';
import { encodeShare } from './sharing.js';

export const SUMMARY_VERSION = 2; // 2: the scoreboard (how it ended, the game's winner, stats per player)

// Map_WindValley -> Wind Valley, Map_Core_V2 -> Core
export const mapName = (level) => String(level ?? '?').replace(/^Map_/, '').replace(/_V\d+$/, '').replace(/_/g, ' ')
  .replace(/([a-z])([A-Z])/g, '$1 $2');

// Every n-th point, keeping the first and last, so a health line costs a few hundred bytes.
function thin(points, max) {
  if (points.length <= max) return points;
  const step = (points.length - 1) / (max - 1);
  return Array.from({ length: max }, (_, i) => points[Math.round(i * step)]);
}

/**
 * @param index planner catalog
 * @param buffer the .replay file's bytes
 * @param file { name, size, modified } of the file it came from, kept to skip it on the next scan
 */
export async function summarizeReplay(index, buffer, { builds, file = null } = {}) {
  const r = await replayBuilds(index, buffer, { builds });
  const board = new Map((r.end?.players ?? []).map((s) => [s.name, s])); // the scoreboard, by player name
  const players = r.players.map((p) => ({
    name: p.name,
    team: p.team,
    me: p.isRecorder || undefined,
    tank: p.vehicle?.id ?? null,
    keystone: p.keystone?.id ?? null,
    components: p.components.map((c) => c.id),
    party: p.party ?? null,
    clan: p.clan ?? null,
    title: p.title?.split('.').pop() ?? null,
    diedAt: p.diedAt == null ? null : Math.round(p.diedAt * 10) / 10,
    killedBy: p.killedBy ?? null,
    ping: p.ping ?? null,
    build: p.selection ? encodeShare(p.selection, p.name) : null, // a planner share code
    exact: p.selection ? p.exact : undefined,
    // scoreboard numbers (only when the replay reaches the end): damage, spotting assist, blocked, tanks destroyed
    score: board.has(p.name) ? (({ damage, spotting, blocked, kills }) => ({ damage, spotting, blocked, kills }))(board.get(p.name)) : undefined,
  }));
  return {
    v: SUMMARY_VERSION,
    key: r.matchId ?? `${r.startedAt}|${r.map}`, // one record per match, whoever's file it came from
    matchId: r.matchId,
    file,
    map: mapName(r.map),
    mode: r.mode?.split('.').pop() ?? null,
    startedAt: r.startedAt,
    clock: 'local', // startedAt read as the game computer's local time (older summaries read it as UTC)
    seconds: Math.round(r.endTime), // how much of the match the replay holds
    changelist: r.changelist,
    outcome: r.outcome, // 'win' | 'loss' | 'ahead' | 'behind' | null, for the recorder's team
    end: r.end ? { condition: r.end.condition, seconds: r.end.seconds } : null, // how it ended: eliminated, captured, time
    teams: r.teams.map((t) => ({ team: t.team, health: t.health, maxHealth: t.maxHealth, healthOverTime: thin(t.healthOverTime, 120) })),
    players,
  };
}

// Summaries made before `clock: 'local'` read the game's wall-clock time as UTC; move them to local time.
export function fixClock(m) {
  if (!m || m.clock === 'local' || !m.startedAt) return m;
  const t = Date.parse(m.startedAt);
  return Number.isFinite(t) ? { ...m, startedAt: wallClock(t), clock: 'local' } : m;
}
