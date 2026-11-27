/**
 * Discovery: walk roots, hash files, upsert artifacts and locations.
 *
 * The only expensive operation is sha256, and it is skipped whenever the
 * path's size and mtime are unchanged since the last run. That is what makes
 * re-running discovery over a 5 GB tree cheap.
 */
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readdir, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import { classifyFile, priorityFor } from "./classify.mjs";
import { now } from "./db.mjs";

export const DEFAULT_EXCLUDES = [
  "/.git/", "/.hg/", "/.svn/", "/node_modules/.cache/", "/__pycache__/",
  "/.cache/", "/ledger/", "/.turbo/", "/.next/", "/dist/.vite/",
];

export function makeExcluder(patterns = []) {
  const all = [...DEFAULT_EXCLUDES, ...patterns];
  return (path) => {
    const norm = `/${path.replaceAll("\\", "/").replace(/^\/+/, "")}/`;
    return all.some((p) => {
      if (!p) return false;
      if (p.includes("*")) {
        const re = new RegExp(
          p.replace(/[.+^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*"),
        );
        return re.test(norm);
      }
      return norm.includes(p);
    });
  };
}

async function* walk(root, opts) {
  const st = await lstat(root);
  if (st.isFile()) {
    if (!opts.exclude(root)) yield root;
    return;
  }
  if (!st.isDirectory()) return;

  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (err) {
      opts.onError?.(dir, err);
      continue;
    }
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (opts.exclude(path)) continue;
      if (entry.isSymbolicLink()) {
        if (opts.follow) {
          try {
            const target = await realpath(path);
            const ts = await lstat(target);
            if (ts.isDirectory()) stack.push(path);
            else if (ts.isFile()) yield path;
          } catch {
            /* dangling link */
          }
        }
        continue;
      }
      if (entry.isDirectory()) stack.push(path);
      else if (entry.isFile()) yield path;
    }
  }
}

export async function sha256File(path) {
  const hash = createHash("sha256");
  const stream = createReadStream(path, { highWaterMark: 1 << 20 });
  for await (const chunk of stream) hash.update(chunk);
  return hash.digest("hex");
}

const INSERT_ARTIFACT = `
INSERT INTO artifacts
  (sha256, size, format, arch, kind, status, priority, first_seen, last_seen)
VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?)
ON CONFLICT(sha256) DO UPDATE SET last_seen = excluded.last_seen
`;

const UPSERT_LOCATION = `
INSERT INTO locations (path, sha256, size, mtime, last_seen)
VALUES (?, ?, ?, ?, ?)
ON CONFLICT(path) DO UPDATE SET
  sha256    = excluded.sha256,
  size      = excluded.size,
  mtime     = excluded.mtime,
  last_seen = excluded.last_seen
`;

/**
 * @param db       open ledger
 * @param roots    files or directories
 * @param options  { exclude: string[], follow, maxBytes, onProgress }
 */
export async function discover(db, roots, options = {}) {
  const exclude = makeExcluder(options.exclude ?? []);
  const follow = options.follow ?? false;
  const maxBytes = options.maxBytes ?? 512 * 1024 * 1024;
  const ts = now();

  const insertArtifact = db.prepare(INSERT_ARTIFACT);
  const upsertLocation = db.prepare(UPSERT_LOCATION);
  const getLocation = db.prepare(
    "SELECT sha256, size, mtime FROM locations WHERE path = ?",
  );
  const getArtifact = db.prepare(
    "SELECT sha256, format, priority FROM artifacts WHERE sha256 = ?",
  );
  const touchArtifact = db.prepare(
    "UPDATE artifacts SET last_seen = ? WHERE sha256 = ?",
  );
  const touchLocation = db.prepare(
    "UPDATE locations SET last_seen = ? WHERE path = ?",
  );
  const backfill = db.prepare(
    "UPDATE artifacts SET format = ?, arch = ?, kind = ?, priority = ? WHERE sha256 = ? AND format IS NULL",
  );

  const stats = {
    files: 0, hashed: 0, unchanged: 0, newArtifacts: 0, duplicates: 0,
    skippedLarge: 0, errors: 0, bytes: 0,
  };

  for (const root of roots) {
    for await (const path of walk(resolve(root), { exclude, follow, onError: () => stats.errors++ })) {
      let st;
      try {
        st = await lstat(path);
      } catch {
        stats.errors++;
        continue;
      }
      if (!st.isFile()) continue;
      stats.files++;

      if (st.size > maxBytes) {
        stats.skippedLarge++;
        continue;
      }

      const mtime = Math.floor(st.mtimeMs);
      const existing = getLocation.get(path);

      if (existing && existing.size === st.size && existing.mtime === mtime) {
        stats.unchanged++;
        touchLocation.run(ts, path);
        touchArtifact.run(ts, existing.sha256);
        continue;
      }

      let sha;
      try {
        sha = await sha256File(path);
      } catch (err) {
        stats.errors++;
        options.onProgress?.(path, `hash failed: ${err.message}`);
        continue;
      }
      stats.hashed++;
      stats.bytes += st.size;

      const artifact = getArtifact.get(sha);
      if (!artifact) {
        const cls = await classifyFile(path, st.size);
        const priority = priorityFor({ ...cls, size: st.size });
        insertArtifact.run(
          sha, st.size, cls.format, cls.arch, cls.kind, priority, ts, ts,
        );
        stats.newArtifacts++;
        options.onProgress?.(path, `${cls.format}/${cls.arch}/${cls.kind}`);
      } else {
        stats.duplicates++;
        if (!artifact.format) {
          const cls = await classifyFile(path, st.size);
          backfill.run(
            cls.format, cls.arch, cls.kind,
            priorityFor({ ...cls, size: st.size }), sha,
          );
        }
      }

      upsertLocation.run(path, sha, st.size, mtime, ts);
    }
  }

  return stats;
}
