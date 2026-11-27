/**
 * Cheap-first triage: string extraction plus weighted pattern rules.
 *
 * No disassembler. No Ghidra. This is the layer that decides whether an
 * artifact is worth escalating. It is deliberately noisy-but-ranked rather
 * than precise: every hit is an observation with a weight, and the weights
 * are what the queue sorts on.
 *
 * Secrets are recorded, never stored. A key hit produces a redacted value
 * (prefix + length + sha256) so the ledger proves the finding without
 * becoming a credential dump.
 */
import { createHash } from "node:crypto";

const MIN_STRING = 4;
const MAX_STRINGS = 250_000;

/** Printable-ASCII and UTF-16LE string extraction. */
export function extractStrings(buf, opts = {}) {
  const minLength = opts.minLength ?? MIN_STRING;
  const maxStrings = opts.maxStrings ?? MAX_STRINGS;
  const out = [];

  let start = -1;
  for (let i = 0; i < buf.length && out.length < maxStrings; i++) {
    const c = buf[i];
    if ((c >= 0x20 && c <= 0x7e) || c === 0x09) {
      if (start < 0) start = i;
    } else {
      if (start >= 0) {
        if (i - start >= minLength) out.push(buf.toString("latin1", start, i));
        start = -1;
      }
    }
  }
  if (start >= 0 && buf.length - start >= minLength) {
    out.push(buf.toString("latin1", start, buf.length));
  }

  // UTF-16LE: printable byte followed by a zero byte.
  let ustart = -1;
  for (let i = 0; i + 1 < buf.length && out.length < maxStrings; i += 2) {
    const lo = buf[i];
    const hi = buf[i + 1];
    if (hi === 0 && ((lo >= 0x20 && lo <= 0x7e) || lo === 0x09)) {
      if (ustart < 0) ustart = i;
    } else {
      if (ustart >= 0 && (i - ustart) / 2 >= minLength) {
        const chars = [];
        for (let j = ustart; j < i; j += 2) chars.push(String.fromCharCode(buf[j]));
        out.push(chars.join(""));
      }
      ustart = -1;
    }
  }
  if (ustart >= 0 && (buf.length - ustart) / 2 >= minLength) {
    const chars = [];
    for (let j = ustart; j + 1 < buf.length; j += 2) chars.push(String.fromCharCode(buf[j]));
    out.push(chars.join(""));
  }

  return out;
}

function redact(value) {
  const digest = createHash("sha256").update(value).digest("hex").slice(0, 12);
  return `${value.slice(0, 4)}…[redacted len=${value.length} sha256:${digest}]`;
}

const URL_TRAIL = /[.,;:)\]}>'"!?]+$/;

const TELEMETRY_HOSTS =
  /(?:sentry\.io|ingest\.sentry|segment\.(?:io|com)|api\.segment|amplitude\.com|mixpanel\.com|posthog\.com|datadoghq\.(?:com|eu)|newrelic\.com|honeycomb\.io|statsig\.(?:com|api)|launchdarkly\.com|google-analytics\.com|googletagmanager\.com|bugsnag\.com|rollbar\.com|logrocket\.com|fullstory\.com|heap\.io|plausible\.io|matomo|opentelemetry|otel|telemetry)/i;
const TELEMETRY_PATH =
  /\/(?:collect|track|tracking|events?|v1\/events|batch|beacon|metrics|telemetry|ingest)(?:\/|$|\?)/i;

/**
 * Rules are ordered: secrets first, then high-signal infrastructure, then
 * low-signal inventory. `needles` is a cheap prefilter so the regex never
 * runs on a string that cannot possibly match.
 */
const RULES = [
  // ---- credentials (redacted, high weight) ----
  {
    category: "private_key", weight: 95, redact: true, cap: 5,
    needles: ["PRIVATE KEY"],
    re: /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/g,
  },
  {
    category: "aws_access_key", weight: 95, redact: true, cap: 20,
    needles: ["AKIA", "ASIA"],
    re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  },
  {
    category: "github_token", weight: 90, redact: true, cap: 20,
    needles: ["ghp_", "gho_", "ghu_", "ghs_", "ghr_", "github_pat_"],
    re: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{50,})\b/g,
  },
  {
    category: "slack_token", weight: 90, redact: true, cap: 10,
    needles: ["xoxb-", "xoxp-", "xoxa-", "xoxr-", "xoxs-"],
    re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
  },
  {
    category: "stripe_key", weight: 90, redact: true, cap: 10,
    needles: ["sk_live_", "rk_live_"],
    re: /\b(?:sk|rk)_live_[A-Za-z0-9]{20,}\b/g,
  },
  {
    category: "google_api_key", weight: 85, redact: true, cap: 10,
    needles: ["AIza"],
    re: /\bAIza[0-9A-Za-z_-]{35}\b/g,
  },
  {
    category: "openai_key", weight: 90, redact: true, cap: 10,
    needles: ["sk-"],
    re: /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}\b/g,
  },
  {
    category: "jwt", weight: 80, redact: true, cap: 20,
    needles: ["eyJ"],
    re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/g,
  },

  // ---- infrastructure signal ----
  {
    category: "url", weight: 40, cap: 300,
    needles: ["://"],
    re: /\bhttps?:\/\/[^\s"'<>\\{}|^`\[\]]{4,}/gi,
    trim: true,
  },
  {
    category: "onion", weight: 60, cap: 20,
    needles: [".onion"],
    re: /\b[a-z2-7]{16,56}\.onion\b/g,
  },
  {
    category: "eth_address", weight: 40, cap: 20,
    needles: ["0x"],
    re: /\b0x[a-fA-F0-9]{40}\b/g,
  },
  {
    category: "build_path", weight: 35, cap: 100,
    needles: ["/home/runner/", "/builds/", "C:\\Users\\", "/github/workspace/", "/root/"],
    re: /(?:\/home\/runner\/work\/|\/builds?\/|\/github\/workspace\/|C:\\Users\\|\/root\/)[^\s"'<>|]{3,}/g,
  },
  {
    category: "debug_symbol", weight: 30, cap: 5,
    needles: [".debug_info", ".debug_str", ".symtab", "DWARF"],
    re: /(?:\.debug_info|\.debug_str|\.symtab|DWARF)/g,
    fixed: "DWARF/debug sections present",
  },
  {
    category: "env_var", weight: 30, cap: 120,
    needles: ["_"],
    // Match the token shape linearly, then filter by suffix. A nested
    // quantifier here would be a ReDoS waiting for a long uppercase string.
    re: /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/g,
    filter: (v) =>
      v.length >= 6 &&
      /_(?:URL|URI|KEY|TOKEN|SECRET|HOST|PORT|PASS|PASSWORD|ENDPOINT|BUCKET|REGION|PROFILE|DEBUG|DIR|PATH|CONFIG|ENV|LOG|MODE|LEVEL|ID|NAME)$/.test(v),
  },
  {
    category: "registry_key", weight: 20, cap: 50,
    needles: ["HKEY_"],
    re: /HKEY_(?:LOCAL_MACHINE|CURRENT_USER|CLASSES_ROOT|USERS|CURRENT_CONFIG)\\[^\s"'<>]+/g,
  },
  {
    category: "user_agent", weight: 20, cap: 20,
    needles: ["Mozilla/"],
    re: /Mozilla\/5\.0 \([^)\n]{5,200}\)/g,
  },

  // ---- inventory ----
  {
    category: "domain", weight: 25, cap: 300,
    needles: ["."],
    re: /(?<![\w./@-])(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:com|net|org|io|dev|app|co|ai|cloud|xyz|me|gg|to|us|uk|de|fr|jp|cn|ru|br|in|it|nl|se|no|fi|es|pl|ca|au|kr|tw|hk|sg|ch|at|be|dk|cz|pt|gr|il|mx|ar|za|nz|ie|ee|lt|lv|sk|si|hu|ro|bg|hr|ua|tr|id|my|th|vn|ph|pk|ng|ke|eg|sa|ae)(?![\w./@-])/gi,
  },
  {
    category: "ipv4", weight: 20, cap: 200,
    needles: ["."],
    re: /(?<![\w.])(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?![\w.])/g,
  },
  {
    category: "email", weight: 15, cap: 100,
    needles: ["@"],
    re: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
  },
  {
    category: "source_file", weight: 25, cap: 150,
    needles: ["/"],
    re: /(?:[A-Za-z]:\\|\/)[^\s"'<>|:]*\.(?:rs|go|c|cc|cpp|h|hpp|py|js|mjs|ts|tsx|jsx|java|kt|swift|cs|rb|php)\b/g,
  },
  {
    category: "file_path", weight: 10, cap: 150,
    needles: ["/"],
    re: /\/(?:usr|etc|opt|var|home|root|tmp|bin|sbin|lib|lib64|proc|sys|dev|srv|mnt|media)\/[^\s"'<>|:]{2,}/g,
  },
  {
    category: "crypto_algorithm", weight: 15, cap: 40,
    needles: ["AES", "RSA", "SHA", "TLS", "ECDSA", "ChaCha", "Ed25519", "HMAC", "argon2", "bcrypt", "scrypt", "X25519", "secp256k1"],
    re: /\b(?:AES(?:-\d{3})?(?:-GCM|-CBC|-CTR)?|RSA(?:-\d{3,4})?|ECDSA|Ed25519|X25519|ChaCha20(?:-Poly1305)?|SHA-?(?:1|256|384|512)|MD5|HMAC|PBKDF2|bcrypt|scrypt|argon2(?:id|i|d)?|secp256k1|TLSv?1\.[0-3])\b/g,
  },
  {
    category: "uuid", weight: 5, cap: 50,
    needles: ["-"],
    re: /\b[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/gi,
  },
  {
    category: "mac_address", weight: 8, cap: 20,
    needles: [":"],
    re: /\b(?:[0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}\b/g,
  },
];

const RUNTIME_NEEDLES = [
  "rustc", "cargo", "go1.", "GCC:", "clang version", "Python/",
  "node.js/", "Electron/", "V8 version", "v8 ", ".NETCoreApp", "mscorlib",
  "Apple Swift", "OpenJDK", "Microsoft (R) C/C++",
];

function detectRuntimes(strings) {
  const out = new Set();
  for (const s of strings) {
    for (const needle of RUNTIME_NEEDLES) {
      if (!s.includes(needle)) continue;
      const m = s.match(
        /(?:rustc|go1\.|GCC:|clang version|Python\/|node\.js\/|Electron\/|V8 version|v8 |\.NETCoreApp,Version=|OpenJDK|Microsoft \(R\) C\/C\+\+)[^\s,;]{0,40}/i,
      );
      out.add((m ? m[0] : s.slice(0, 60)).trim());
      if (out.size >= 25) return [...out];
    }
  }
  return [...out];
}

function detectRustCrates(strings) {
  const out = new Set();
  for (const s of strings) {
    if (!s.includes("crates.io") && !s.includes("registry/src")) continue;
    const re = /(?:index\.crates\.io-[0-9a-f]+|registry\/src\/[^/]+)\/([A-Za-z0-9_-]+)-(\d+\.\d+\.\d+[^/]*)\//g;
    for (const m of s.matchAll(re)) {
      out.add(`${m[1]} ${m[2]}`);
      if (out.size >= 200) return [...out];
    }
  }
  return [...out];
}

function detectGoModules(strings) {
  const out = new Set();
  for (const s of strings) {
    if (!s.includes("@v")) continue;
    const re = /([a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*)+)@v(\d+\.\d+\.\d+[^\s/]*)/g;
    for (const m of s.matchAll(re)) {
      out.add(`${m[1]}@v${m[2]}`);
      if (out.size >= 200) return [...out];
    }
  }
  return [...out];
}

/** Run all rules over an extracted string set. */
export function triageStrings(strings) {
  const buckets = new Map(); // category -> Map(value -> weight)
  const push = (category, value, weight, rule) => {
    if (!value) return;
    let v = value.trim();
    if (!v || v.length < 2) return;
    if (rule.trim) v = v.replace(URL_TRAIL, "");
    if (v.length > 500) v = v.slice(0, 500);
    if (rule.redact) v = redact(v);
    let bucket = buckets.get(category);
    if (!bucket) buckets.set(category, (bucket = new Map()));
    if (!bucket.has(v)) bucket.set(v, weight);
  };

  for (const s of strings) {
    if (s.length > 4096) continue;
    for (const rule of RULES) {
      const bucket = buckets.get(rule.category);
      if (bucket && bucket.size >= rule.cap) continue;
      if (rule.needles && !rule.needles.some((n) => s.includes(n))) continue;

      if (rule.fixed) {
        rule.re.lastIndex = 0;
        if (rule.re.test(s)) push(rule.category, rule.fixed, rule.weight, rule);
        continue;
      }

      rule.re.lastIndex = 0;
      if (!rule.re.global) {
        const m = rule.re.exec(s);
        if (m && (!rule.filter || rule.filter(m[0]))) {
          push(rule.category, m[0], rule.weight, rule);
        }
        continue;
      }
      for (const m of s.matchAll(rule.re)) {
        if (rule.filter && !rule.filter(m[0])) continue;
        push(rule.category, m[0], rule.weight, rule);
        if (bucket && bucket.size >= rule.cap) break;
      }
    }
  }

  // Telemetry is a property of the URL set, not a separate scan.
  const urls = buckets.get("url");
  if (urls) {
    const telemetry = new Map();
    for (const u of urls.keys()) {
      if (TELEMETRY_HOSTS.test(u) || TELEMETRY_PATH.test(u)) {
        telemetry.set(u, 55);
        if (telemetry.size >= 50) break;
      }
    }
    if (telemetry.size) buckets.set("telemetry_endpoint", telemetry);
  }

  // IPv4 noise filter: 0.0.0.0 and 255.255.255.255 carry no information.
  const ips = buckets.get("ipv4");
  if (ips) {
    for (const ip of [...ips.keys()]) {
      if (ip === "0.0.0.0" || ip === "255.255.255.255" || ip === "127.0.0.1") {
        ips.delete(ip);
      }
    }
    if (!ips.size) buckets.delete("ipv4");
  }

  // Domain noise filter: reject anything that is actually a source filename
  // or a version-like dotted token.
  const domains = buckets.get("domain");
  if (domains) {
    for (const d of [...domains.keys()]) {
      if (/\/(?:src|lib|dist|node_modules)\//.test(d) || /\.(?:js|ts|json|md|txt|so|dll)$/i.test(d)) {
        domains.delete(d);
      }
    }
    if (!domains.size) buckets.delete("domain");
  }

  const findings = [];
  for (const [category, bucket] of buckets) {
    for (const [value, weight] of bucket) {
      findings.push({ category, value, weight, confidence: "observed" });
    }
  }

  for (const runtime of detectRuntimes(strings)) {
    findings.push({
      category: "language_runtime", value: runtime, weight: 25, confidence: "observed",
    });
  }
  for (const crate of detectRustCrates(strings)) {
    findings.push({
      category: "crate_name", value: crate, weight: 20, confidence: "observed",
    });
  }
  for (const mod of detectGoModules(strings)) {
    findings.push({
      category: "go_module", value: mod, weight: 20, confidence: "observed",
    });
  }

  findings.push({
    category: "strings_summary",
    value: `extracted ${strings.length} strings`,
    weight: 0,
    confidence: "observed",
  });

  return findings;
}

export function triageBuffer(buf) {
  return triageStrings(extractStrings(buf));
}

export const CATEGORY_WEIGHTS = Object.fromEntries(
  RULES.map((r) => [r.category, r.weight]),
);
