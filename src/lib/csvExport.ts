export interface ScoreExportRow {
  playerName: string;
  depth: number;
  score: number;
  gridText: string;
  funnyMiss?: string | null;
  createdAt?: string | null;
}

const CSV_HEADER = [
  'rank',
  'player_name',
  'depth_m',
  'score_pts',
  'round_grid',
  'top_no_echo',
  'submitted_at_utc',
] as const;

/**
 * Escapes one cell according to RFC 4180 and neutralizes Excel/Sheets formula injection.
 */
export function escapeCsvCell(value: unknown): string {
  const raw = value === null || value === undefined ? '' : String(value);
  let normalized = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

  if (typeof value !== 'number') {
    if (/^[\t\r]/.test(raw) || /^[=+\-@]/.test(normalized.trimStart())) {
      normalized = `'${normalized}`;
    }
  }

  if (/[",\n\r]/.test(normalized)) {
    return `"${normalized.replace(/"/g, '""')}"`;
  }

  return normalized;
}

/**
 * Formats leaderboard/score rows as UTF-8 BOM + CRLF CSV for Excel & Google Sheets compatibility.
 */
export function formatScoresCsv(rows: readonly ScoreExportRow[]): string {
  const lines: string[] = [CSV_HEADER.join(',')];

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    lines.push(
      [
        escapeCsvCell(i + 1),
        escapeCsvCell(row.playerName),
        escapeCsvCell(Number.isFinite(row.depth) ? row.depth : 0),
        escapeCsvCell(Number.isFinite(row.score) ? row.score : 0),
        escapeCsvCell(row.gridText),
        escapeCsvCell(row.funnyMiss ?? ''),
        escapeCsvCell(row.createdAt ?? ''),
      ].join(',')
    );
  }

  return `\uFEFF${lines.join('\r\n')}\r\n`;
}
