/**
 * Markdown rendering. The ledger is the truth; this is a view over it.
 * Nothing here computes new facts — it only formats rows.
 */
import { counts } from "./db.mjs";

const esc = (s) => String(s ?? "").replaceAll("|", "\\|").replace(/\n/g, " ");
const short = (s, n = 160) => {
  const v = String(s ?? "");
  return v.length > n ? `${v.slice(0, n)}…` : v;
};
const bytes = (n) => {
  if (n == null) return "?";
  const units = ["B", "KiB", "MiB", "GiB"];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(i ? 1 : 0)} ${units[i]}`;
};

function formatTable(db) {
  const rows = db
    .prepare(
      `SELECT format, kind, COUNT(*) AS n, SUM(size) AS bytes
       FROM artifacts GROUP BY format, kind ORDER BY n DESC`,
    )
    .all();
  if (!rows.length) return "_no artifacts yet_";
  return [
    "| Format | Kind | Count | Size |",
    "|---|---|---:|---:|",
    ...rows.map((r) => `| ${esc(r.format)} | ${esc(r.kind)} | ${r.n} | ${bytes(r.bytes)} |`),
  ].join("\n");
}

function categoryTable(db) {
  const rows = db
    .prepare(
      `SELECT category, COUNT(*) AS n, MAX(weight) AS weight, COUNT(DISTINCT sha256) AS artifacts
       FROM findings GROUP BY category ORDER BY weight DESC, n DESC`,
    )
    .all();
  if (!rows.length) return "_no findings yet_";
  return [
    "| Category | Weight | Findings | Artifacts |",
    "|---|---:|---:|---:|",
    ...rows.map((r) => `| ${esc(r.category)} | ${r.weight} | ${r.n} | ${r.artifacts} |`),
  ].join("\n");
}

export function statusMarkdown(db) {
  const c = counts(db);
  const runs = db
    .prepare("SELECT id, command, started_at, finished_at FROM runs ORDER BY id DESC LIMIT 5")
    .all();
  const lines = [
    "# Ledger status",
    "",
    `- artifacts: **${c.total}** (pending ${c.pending ?? 0}, triaged ${c.triaged ?? 0}, analyzed ${c.analyzed ?? 0}, error ${c.error ?? 0})`,
    `- locations: ${c.locations}`,
    `- findings: ${c.findings}`,
    "",
    "## Formats",
    "",
    formatTable(db),
    "",
    "## Finding categories",
    "",
    categoryTable(db),
  ];
  if (runs.length) {
    lines.push("", "## Recent runs", "");
    lines.push("| id | command | started | finished |", "|---:|---|---|---|");
    for (const r of runs) {
      lines.push(`| ${r.id} | ${esc(r.command)} | ${esc(r.started_at)} | ${esc(r.finished_at ?? "running")} |`);
    }
  }
  return lines.join("\n");
}

export function topMarkdown(db, { limit = 25, category = null } = {}) {
  if (category) {
    const rows = db
      .prepare(
        `SELECT f.sha256, f.value, f.weight, a.format, a.kind, a.size
         FROM findings f JOIN artifacts a ON a.sha256 = f.sha256
         WHERE f.category = ? ORDER BY f.weight DESC, a.size ASC LIMIT ?`,
      )
      .all(category, limit);
    if (!rows.length) return `_no findings in category \`${category}\`_`;
    return [
      `# Top findings — ${category}`,
      "",
      "| Weight | Value | Format | Size | sha256 |",
      "|---:|---|---|---:|---|",
      ...rows.map(
        (r) =>
          `| ${r.weight} | ${esc(short(r.value))} | ${esc(r.format)} | ${bytes(r.size)} | \`${r.sha256.slice(0, 12)}\` |`,
      ),
    ].join("\n");
  }

  const rows = db
    .prepare(
      `SELECT a.sha256, a.format, a.kind, a.size, a.status,
              SUM(f.weight) AS weight, COUNT(f.id) AS findings
       FROM artifacts a JOIN findings f ON f.sha256 = a.sha256
       GROUP BY a.sha256 ORDER BY weight DESC, findings DESC LIMIT ?`,
    )
    .all(limit);
  if (!rows.length) return "_no artifacts with findings yet_";
  return [
    "# Top artifacts by finding weight",
    "",
    "| Weight | Findings | Format | Kind | Size | Status | sha256 |",
    "|---:|---:|---|---|---:|---|---|",
    ...rows.map(
      (r) =>
        `| ${r.weight} | ${r.findings} | ${esc(r.format)} | ${esc(r.kind)} | ${bytes(r.size)} | ${esc(r.status)} | \`${r.sha256.slice(0, 12)}\` |`,
    ),
  ].join("\n");
}

export function artifactMarkdown(db, sha) {
  const a = db.prepare("SELECT * FROM artifacts WHERE sha256 = ?").get(sha);
  if (!a) return `_no artifact \`${sha}\`_`;
  const locs = db
    .prepare("SELECT path, size, mtime FROM locations WHERE sha256 = ? ORDER BY path")
    .all(sha);
  const findings = db
    .prepare(
      "SELECT category, value, weight, confidence FROM findings WHERE sha256 = ? ORDER BY weight DESC, category ASC",
    )
    .all(sha);

  const byCategory = new Map();
  for (const f of findings) {
    if (!byCategory.has(f.category)) byCategory.set(f.category, []);
    byCategory.get(f.category).push(f);
  }

  const lines = [
    `# ${a.format ?? "unknown"} · ${a.arch ?? "?"} · ${a.kind ?? "?"}`,
    "",
    `- sha256: \`${a.sha256}\``,
    `- size: ${bytes(a.size)}`,
    `- status: ${a.status} (priority ${a.priority}, attempts ${a.attempts})`,
    `- first seen: ${a.first_seen}`,
    `- last seen: ${a.last_seen}`,
    a.evidence_id ? `- evidence bundle: ${a.evidence_id}` : null,
    a.last_error ? `- last error: ${esc(a.last_error)}` : null,
    "",
    "## Locations",
    "",
    ...locs.map((l) => `- \`${l.path}\``),
    "",
    "## Findings",
    "",
  ].filter(Boolean);

  if (!findings.length) {
    lines.push("_none — artifact has not been triaged_");
  } else {
    for (const [category, items] of [...byCategory.entries()].sort(
      (x, y) => (y[1][0]?.weight ?? 0) - (x[1][0]?.weight ?? 0),
    )) {
      lines.push(`### ${category} (weight ${items[0].weight})`, "");
      for (const f of items) lines.push(`- ${esc(f.value)}`);
      lines.push("");
    }
  }
  return lines.join("\n");
}

export function reportMarkdown(db, { limit = 25 } = {}) {
  const c = counts(db);
  const generated = new Date().toISOString();
  return [
    "# REA ledger report",
    "",
    `Generated ${generated}. ${c.total} artifacts, ${c.findings} findings across ${c.locations} paths.`,
    "",
    "## Coverage",
    "",
    formatTable(db),
    "",
    "## Signal by category",
    "",
    categoryTable(db),
    "",
    "## Highest-weight artifacts",
    "",
    topMarkdown(db, { limit }),
    "",
    "## Open queue",
    "",
    queueMarkdown(db, { limit: 50 }),
    "",
  ].join("\n");
}

export function queueMarkdown(db, { limit = 25, status = "pending" } = {}) {
  const rows = db
    .prepare(
      `SELECT a.sha256, a.format, a.kind, a.size, a.priority, a.status,
              (SELECT path FROM locations l WHERE l.sha256 = a.sha256 ORDER BY path LIMIT 1) AS path
       FROM artifacts a WHERE a.status = ?
       ORDER BY a.priority DESC, a.size ASC LIMIT ?`,
    )
    .all(status, limit);
  if (!rows.length) return `_queue empty (status=${status})_`;
  return [
    `| Priority | Format | Kind | Size | sha256 | Path |`,
    `|---:|---|---|---:|---|---|`,
    ...rows.map(
      (r) =>
        `| ${r.priority} | ${esc(r.format)} | ${esc(r.kind)} | ${bytes(r.size)} | \`${r.sha256.slice(0, 12)}\` | \`${esc(short(r.path, 90))}\` |`,
    ),
  ].join("\n");
}
