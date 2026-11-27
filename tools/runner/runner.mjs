#!/usr/bin/env node
/**
 * rea-runner — durable discovery + triage ledger for REA investigations.
 *
 * The brain is the agent. This is the memory and the queue. Every command
 * writes back to disk so the next session resumes from evidence, not from
 * recollection.
 *
 *   node runner.mjs discover <root...> [--exclude pat] [--follow] [--max-mb N]
 *   node runner.mjs triage   [--limit N] [--sha sha] [--max-mb N] [--dry-run]
 *   node runner.mjs status
 *   node runner.mjs queue    [--limit N]
 *   node runner.mjs top      [--limit N] [--category c]
 *   node runner.mjs show     <sha-prefix|path>
 *   node runner.mjs report   [--out file.md] [--limit N]
 *   node runner.mjs reset    <sha>
 */
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  counts, finishRun, now, openLedger, startRun,
} from "./lib/db.mjs";
import { discover, makeExcluder } from "./lib/discover.mjs";
import { triageBuffer } from "./lib/triage.mjs";
import {
  artifactMarkdown, queueMarkdown, reportMarkdown, statusMarkdown, topMarkdown,
} from "./lib/report.mjs";

const MB = 1024 * 1024;

const USAGE = `rea-runner — discovery + triage ledger

  discover <root...>   walk roots, hash, classify, upsert
    --exclude <pat>    extra exclusion (repeatable, substring or glob)
    --follow           follow symlinks
    --max-mb <n>       skip files larger than n MiB (default 512)
    --quiet            no per-file progress

  triage               extract strings + apply weighted rules to pending artifacts
    --limit <n>        max artifacts this pass (default 20)
    --sha <sha>        triage one artifact
    --max-mb <n>       skip files larger than n MiB (default 256)
    --dry-run          list what would run, change nothing

  status               ledger counts, formats, categories, recent runs
  queue [--limit n]    pending artifacts ordered by priority
  top [--limit n] [--category c]
  show <sha|path>      one artifact in detail
  report [--out f] [--limit n]
  reset <sha>          set artifact back to pending
`;

function print(md) {
  process.stdout.write(`${md}\n`);
}

function resolveArtifact(db, key) {
  if (key.includes("/")) {
    const row = db
      .prepare("SELECT sha256 FROM locations WHERE path = ?")
      .get(resolve(key));
    if (row) return row.sha256;
  }
  const exact = db.prepare("SELECT sha256 FROM artifacts WHERE sha256 = ?").get(key);
  if (exact) return exact.sha256;
  const pref = db
    .prepare("SELECT sha256 FROM artifacts WHERE sha256 LIKE ? LIMIT 2")
    .all(`${key}%`);
  if (pref.length === 1) return pref[0].sha256;
  if (pref.length > 1) throw new Error(`ambiguous sha prefix: ${key}`);
  return null;
}

async function cmdDiscover(db, positionals, values) {
  if (!positionals.length) throw new Error("discover needs at least one root");
  const runId = startRun(db, `discover ${positionals.join(" ")}`);
  const quiet = values.quiet ?? false;
  const stats = await discover(db, positionals, {
    exclude: values.exclude ?? [],
    follow: values.follow ?? false,
    maxBytes: Number(values["max-mb"] ?? 512) * MB,
    onProgress: quiet
      ? undefined
      : (path, note) => process.stderr.write(`  ${path} — ${note}\n`),
  });
  finishRun(db, runId, stats);
  print(
    [
      "# discover",
      "",
      `- files seen: ${stats.files}`,
      `- hashed: ${stats.hashed} (${(stats.bytes / MB).toFixed(1)} MiB)`,
      `- unchanged (skipped re-hash): ${stats.unchanged}`,
      `- new artifacts: ${stats.newArtifacts}`,
      `- duplicate content: ${stats.duplicates}`,
      `- skipped large: ${stats.skippedLarge}`,
      `- errors: ${stats.errors}`,
    ].join("\n"),
  );
}

async function cmdTriage(db, values) {
  const limit = Number(values.limit ?? 20);
  const maxBytes = Number(values["max-mb"] ?? 256) * MB;
  const dryRun = values["dry-run"] ?? false;
  const sha = values.sha ?? null;

  const rows = sha
    ? db.prepare("SELECT * FROM artifacts WHERE sha256 = ?").all(sha)
    : db
        .prepare(
          `SELECT * FROM artifacts WHERE status = 'pending'
           ORDER BY priority DESC, size ASC LIMIT ?`,
        )
        .all(limit);

  if (!rows.length) {
    print("_nothing pending_");
    return;
  }
  if (dryRun) {
    print(
      [
        "# triage — dry run",
        "",
        "| Priority | Format | Kind | Size | sha256 |",
        "|---:|---|---|---:|---|",
        ...rows.map(
          (r) =>
            `| ${r.priority} | ${r.format} | ${r.kind} | ${(r.size / MB).toFixed(2)} MiB | \`${r.sha256.slice(0, 12)}\` |`,
        ),
      ].join("\n"),
    );
    return;
  }

  const runId = startRun(db, `triage limit=${limit}${sha ? ` sha=${sha}` : ""}`);
  const insert = db.prepare(
    `INSERT OR IGNORE INTO findings
       (sha256, category, value, weight, confidence, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  const setTriaged = db.prepare(
    "UPDATE artifacts SET status = 'triaged', attempts = attempts + 1, priority = ?, last_error = NULL WHERE sha256 = ?",
  );
  const setError = db.prepare(
    "UPDATE artifacts SET status = 'error', attempts = attempts + 1, last_error = ? WHERE sha256 = ?",
  );

  const stats = { considered: rows.length, triaged: 0, failed: 0, findings: 0, bytes: 0 };

  for (const art of rows) {
    const loc = db
      .prepare("SELECT path FROM locations WHERE sha256 = ? ORDER BY path LIMIT 1")
      .get(art.sha256);
    if (!loc) {
      setError.run("no location on disk", art.sha256);
      stats.failed++;
      continue;
    }
    if (art.size > maxBytes) {
      setError.run(`too large for triage: ${art.size} bytes`, art.sha256);
      stats.failed++;
      continue;
    }

    let buf;
    try {
      buf = await readFile(loc.path);
    } catch (err) {
      setError.run(`read failed: ${err.message}`, art.sha256);
      stats.failed++;
      continue;
    }

    let findings;
    try {
      findings = triageBuffer(buf);
    } catch (err) {
      setError.run(`triage failed: ${err.message}`, art.sha256);
      stats.failed++;
      continue;
    }

    const at = now();
    let inserted = 0;
    let weight = 0;
    db.exec("BEGIN");
    try {
      for (const f of findings) {
        const info = insert.run(
          art.sha256, f.category, f.value, f.weight, f.confidence, at,
        );
        if (info.changes > 0) {
          inserted++;
          weight += f.weight;
        }
      }
      // Escalate the queue by evidence, not by guess. Cap the bump so a
      // noisy file cannot permanently own the top of the queue.
      const bump = Math.min(Math.round(weight / 10), 60);
      setTriaged.run(art.priority + bump, art.sha256);
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      setError.run(`ledger write failed: ${err.message}`, art.sha256);
      stats.failed++;
      continue;
    }

    stats.triaged++;
    stats.findings += inserted;
    stats.bytes += art.size;
    process.stderr.write(
      `  ${art.sha256.slice(0, 12)} ${art.format}/${art.kind} ${(art.size / MB).toFixed(2)} MiB → ${inserted} findings\n`,
    );
  }

  finishRun(db, runId, stats);
  print(
    [
      "# triage",
      "",
      `- considered: ${stats.considered}`,
      `- triaged: ${stats.triaged}`,
      `- failed: ${stats.failed}`,
      `- findings inserted: ${stats.findings}`,
      `- bytes read: ${(stats.bytes / MB).toFixed(1)} MiB`,
    ].join("\n"),
  );
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    strict: false,
    options: {
      limit: { type: "string" },
      sha: { type: "string" },
      category: { type: "string" },
      exclude: { type: "string", multiple: true },
      follow: { type: "boolean" },
      quiet: { type: "boolean" },
      "max-mb": { type: "string" },
      "dry-run": { type: "boolean" },
      out: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });

  const [command, ...rest] = positionals;
  if (!command || values.help) {
    process.stdout.write(USAGE);
    return;
  }

  const db = openLedger();
  try {
    switch (command) {
      case "discover":
        await cmdDiscover(db, rest, values);
        break;
      case "triage":
        await cmdTriage(db, values);
        break;
      case "status":
        print(statusMarkdown(db));
        break;
      case "queue":
        print(queueMarkdown(db, { limit: Number(values.limit ?? 25) }));
        break;
      case "top":
        print(
          topMarkdown(db, {
            limit: Number(values.limit ?? 25),
            category: values.category ?? null,
          }),
        );
        break;
      case "show": {
        const key = rest[0];
        if (!key) throw new Error("show needs a sha or path");
        const sha = resolveArtifact(db, key);
        if (!sha) throw new Error(`not found: ${key}`);
        print(artifactMarkdown(db, sha));
        break;
      }
      case "report": {
        const md = reportMarkdown(db, { limit: Number(values.limit ?? 25) });
        if (values.out) {
          const { writeFile } = await import("node:fs/promises");
          await writeFile(values.out, `${md}\n`);
          print(`wrote ${values.out}`);
        } else {
          print(md);
        }
        break;
      }
      case "reset": {
        const key = rest[0];
        if (!key) throw new Error("reset needs a sha");
        const sha = resolveArtifact(db, key);
        if (!sha) throw new Error(`not found: ${key}`);
        db.prepare("UPDATE artifacts SET status = 'pending', last_error = NULL WHERE sha256 = ?").run(sha);
        print(`reset ${sha}`);
        break;
      }
      default:
        throw new Error(`unknown command: ${command}`);
    }
  } finally {
    db.close();
  }
}

main().catch((err) => {
  process.stderr.write(`error: ${err.message}\n`);
  process.exitCode = 1;
});
