/**
 * Magic-byte classification. No external `file` binary, no dependencies.
 *
 * Everything here is *observation*: a byte signature and, where the header
 * carries it, the declared architecture and object kind. Nothing is inferred
 * from the filename except as a fallback when the bytes are ambiguous.
 */
import { open } from "node:fs/promises";
import { extname } from "node:path";

const ELF_MACHINES = {
  0x02: "sparc",
  0x03: "x86",
  0x08: "mips",
  0x14: "ppc",
  0x15: "ppc64",
  0x16: "s390x",
  0x28: "arm",
  0x2b: "sparc64",
  0x32: "ia64",
  0x3e: "x86_64",
  0xb7: "arm64",
  0xf3: "riscv",
};

const PE_MACHINES = {
  0x014c: "x86",
  0x8664: "x86_64",
  0x01c0: "arm",
  0x01c4: "arm",
  0xaa64: "arm64",
  0x0200: "ia64",
  0x5032: "riscv32",
  0x5064: "riscv64",
};

const MACHO_CPUS = {
  7: "x86",
  0x01000007: "x86_64",
  12: "arm",
  0x0100000c: "arm64",
  18: "ppc",
  0x01000012: "ppc64",
};

const TEXT_EXT = new Set([
  ".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".json", ".map",
  ".py", ".rb", ".php", ".sh", ".bash", ".zsh", ".ps1", ".bat", ".cmd",
  ".c", ".h", ".cc", ".cpp", ".hpp", ".rs", ".go", ".java", ".kt",
  ".cs", ".swift", ".lua", ".pl", ".sql", ".yaml", ".yml", ".toml",
  ".ini", ".cfg", ".conf", ".xml", ".html", ".htm", ".css", ".md", ".txt",
]);

const u16 = (b, o, le) =>
  o + 2 <= b.length ? (le ? b.readUInt16LE(o) : b.readUInt16BE(o)) : null;
const u32 = (b, o, le) =>
  o + 4 <= b.length ? (le ? b.readUInt32LE(o) : b.readUInt32BE(o)) : null;

const starts = (b, sig, off = 0) => {
  if (b.length < off + sig.length) return false;
  for (let i = 0; i < sig.length; i++) if (b[off + i] !== sig[i]) return false;
  return true;
};

const asciiAt = (b, off, len) =>
  b.length >= off + len ? b.toString("latin1", off, off + len) : "";

/** True when an ELF program-header table declares PT_INTERP (i.e. PIE). */
function hasElfInterp(b, cls, le) {
  let phoff;
  let phentsize;
  let phnum;
  if (cls === 2) {
    if (b.length < 64) return false;
    phoff = Number(le ? b.readBigUInt64LE(32) : b.readBigUInt64BE(32));
    phentsize = u16(b, 54, le);
    phnum = u16(b, 56, le);
  } else {
    if (b.length < 52) return false;
    phoff = u32(b, 28, le);
    phentsize = u16(b, 42, le);
    phnum = u16(b, 44, le);
  }
  if (!phoff || !phentsize || !phnum) return false;
  for (let i = 0; i < Math.min(phnum, 64); i++) {
    const off = phoff + i * phentsize;
    if (off + 4 > b.length) break;
    if (u32(b, off, le) === 3) return true; // PT_INTERP
  }
  return false;
}

/**
 * ET_DYN covers both shared objects and PIE executables. A PIE has a
 * PT_INTERP or a non-zero entry point; a loadable library has neither.
 * Static-PIE binaries (Rust's default) have no PT_INTERP but do have an
 * entry point, so both signals matter.
 */
function elfEntryPoint(b, cls, le) {
  if (cls === 2) {
    if (b.length < 32) return 0;
    return Number(le ? b.readBigUInt64LE(24) : b.readBigUInt64BE(24));
  }
  return u32(b, 24, le) ?? 0;
}

const result = (format, arch, kind, detail) => ({
  format,
  arch: arch ?? "unknown",
  kind: kind ?? "unknown",
  detail: detail ?? null,
});

/** Classify an already-read header buffer. Pure, synchronous, no I/O. */
export function classifyBuffer(head, ctx = {}) {
  const path = ctx.path ?? "";
  const size = ctx.size ?? head.length;
  const ext = extname(path).toLowerCase();
  const b = head;

  if (b.length >= 4) {
    // ---- ELF ----
    if (starts(b, [0x7f, 0x45, 0x4c, 0x46])) {
      const cls = b[4];
      const data = b[5];
      const le = data === 1;
      const machine = u16(b, 18, le);
      const type = u16(b, 16, le);
      let arch = ELF_MACHINES[machine] ?? `elf-machine-${machine}`;
      if (machine === 0xf3) arch = cls === 2 ? "riscv64" : "riscv32";
      if (machine === 0x08 && le) arch = "mipsel";
      let kind =
        { 1: "object", 2: "executable", 3: "shared-library", 4: "core" }[type] ??
        "unknown";
      // PIE executables are ET_DYN too. PT_INTERP or a non-zero entry point
      // is what separates "runs as a program" from "loaded as a library".
      if (type === 3 && (hasElfInterp(b, cls, le) || elfEntryPoint(b, cls, le) !== 0)) {
        kind = "executable";
      }
      return result("elf", arch, kind, `ELF${cls === 2 ? 64 : 32} ${le ? "LE" : "BE"}`);
    }

    // ---- PE / DOS ----
    if (starts(b, [0x4d, 0x5a])) {
      const peOff = u32(b, 0x3c, true);
      if (peOff != null && starts(b, [0x50, 0x45, 0x00, 0x00], peOff)) {
        const machine = u16(b, peOff + 4, true);
        const chars = u16(b, peOff + 22, true) ?? 0;
        const optMagic = u16(b, peOff + 24, true);
        const subsystem = u16(b, peOff + 24 + 68, true);
        const arch = PE_MACHINES[machine] ?? `pe-machine-${machine}`;
        let kind = "executable";
        if (chars & 0x2000) kind = "shared-library";
        else if (subsystem === 1) kind = "driver";
        const bits = optMagic === 0x20b ? "PE32+" : "PE32";
        return result("pe", arch, kind, `${bits} subsystem=${subsystem ?? "?"}`);
      }
      return result("dos-mz", "x86", "executable", "DOS MZ");
    }

    // ---- Mach-O / Java class / fat ----
    const magicLE = b.readUInt32LE(0);
    const magicBE = b.readUInt32BE(0);
    const machoMagic = {
      0xfeedface: { le: true, bits: 32 },
      0xcefaedfe: { le: false, bits: 32 },
      0xfeedfacf: { le: true, bits: 64 },
      0xcffaedfe: { le: false, bits: 64 },
    }[magicLE];
    if (machoMagic) {
      const cpu = u32(b, 4, machoMagic.le);
      const filetype = u32(b, 12, machoMagic.le);
      const arch = MACHO_CPUS[cpu] ?? `macho-cpu-${cpu}`;
      const kind =
        { 1: "object", 2: "executable", 4: "core", 6: "shared-library", 8: "bundle" }[
          filetype
        ] ?? "unknown";
      return result("macho", arch, kind, `Mach-O ${machoMagic.bits}`);
    }
    if (magicBE === 0xcafebabe || magicLE === 0xcafebabe) {
      // Java class files and Mach-O fat binaries share 0xCAFEBABE.
      const minor = u16(b, 4, false);
      const major = u16(b, 6, false);
      if (minor === 0 && major >= 45 && major <= 80) {
        return result("java-class", "jvm", "object", `class major=${major}`);
      }
      return result("macho-fat", "universal", "executable", "Mach-O universal");
    }
    if (magicBE === 0xbebafeca || magicLE === 0xbebafeca) {
      return result("macho-fat", "universal", "executable", "Mach-O universal (64)");
    }

    // ---- WASM ----
    if (starts(b, [0x00, 0x61, 0x73, 0x6d])) {
      return result("wasm", "wasm32", "object", "WebAssembly module");
    }

    // ---- DEX ----
    if (starts(b, [0x64, 0x65, 0x78, 0x0a])) {
      return result("dex", "dalvik", "executable", asciiAt(b, 0, 8).trim());
    }

    // ---- SQLite ----
    if (asciiAt(b, 0, 16) === "SQLite format 3\u0000") {
      return result("sqlite", "any", "database", "SQLite 3");
    }

    // ---- Packet captures ----
    if (
      starts(b, [0xd4, 0xc3, 0xb2, 0xa1]) ||
      starts(b, [0xa1, 0xb2, 0xc3, 0xd4]) ||
      starts(b, [0x4d, 0x3c, 0xb2, 0xa1])
    ) {
      return result("pcap", "any", "capture", "libpcap");
    }
    if (starts(b, [0x0a, 0x0d, 0x0d, 0x0a])) {
      return result("pcapng", "any", "capture", "pcapng");
    }

    // ---- Archives / compression ----
    if (starts(b, [0x50, 0x4b, 0x03, 0x04]) || starts(b, [0x50, 0x4b, 0x05, 0x06])) {
      const probe = b.toString("latin1", 0, Math.min(b.length, 8192));
      let format = "zip";
      let kind = "archive";
      if (probe.includes("AndroidManifest.xml") || ext === ".apk") {
        format = "apk";
      } else if (probe.includes("META-INF/MANIFEST.MF") || ext === ".jar") {
        format = "jar";
      } else if (probe.includes("package.json") && ext === ".asar") {
        format = "asar";
      } else if (ext === ".whl") {
        format = "wheel";
      } else if (ext === ".nupkg") {
        format = "nupkg";
      }
      return result(format, "any", kind, "ZIP container");
    }
    if (starts(b, [0x1f, 0x8b])) return result("gzip", "any", "archive", "gzip");
    if (starts(b, [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00]))
      return result("xz", "any", "archive", "xz");
    if (starts(b, [0x42, 0x5a, 0x68])) return result("bzip2", "any", "archive", "bzip2");
    if (starts(b, [0x28, 0xb5, 0x2f, 0xfd]))
      return result("zstd", "any", "archive", "zstd");
    if (starts(b, [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]))
      return result("7z", "any", "archive", "7-Zip");
    if (starts(b, [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07]))
      return result("rar", "any", "archive", "RAR");
    if (asciiAt(b, 0, 8) === "!<arch>\n") {
      const probe = b.toString("latin1", 0, Math.min(b.length, 4096));
      if (probe.includes("debian-binary")) {
        return result("deb", "any", "archive", "Debian package");
      }
      return result("ar", "any", "archive", "ar archive");
    }
    if (asciiAt(b, 0, 5) === "07070") {
      return result("cpio", "any", "archive", "cpio");
    }
    if (asciiAt(b, 257, 5) === "ustar") {
      return result("tar", "any", "archive", "POSIX tar");
    }

    // ---- Firmware containers ----
    if (asciiAt(b, 0, 4) === "hsqs" || asciiAt(b, 0, 4) === "sqsh")
      return result("squashfs", "any", "filesystem", "SquashFS");
    if (asciiAt(b, 0, 4) === "UBI#")
      return result("ubifs", "any", "filesystem", "UBI");
    if (starts(b, [0x48, 0x44, 0x52, 0x30]))
      return result("trx", "any", "firmware", "TRX firmware");
    if (starts(b, [0x27, 0x05, 0x19, 0x56]))
      return result("uimage", "any", "firmware", "U-Boot uImage");
    if (asciiAt(b, 0, 8) === "ANDROID!")
      return result("android-boot", "any", "firmware", "Android boot image");
    if (starts(b, [0xd0, 0x0d, 0xfe, 0xed]))
      return result("dtb", "any", "firmware", "Flattened devicetree");

    // ---- Media / documents ----
    if (starts(b, [0x89, 0x50, 0x4e, 0x47])) return result("png", "any", "media", null);
    if (starts(b, [0xff, 0xd8, 0xff])) return result("jpeg", "any", "media", null);
    if (asciiAt(b, 0, 4) === "GIF8") return result("gif", "any", "media", null);
    if (asciiAt(b, 0, 4) === "%PDF") return result("pdf", "any", "document", null);
  }

  // ---- Text fallbacks ----
  const probe = b.toString("latin1", 0, Math.min(b.length, 4096));
  const trimmed = probe.trimStart();
  if (probe.startsWith("#!")) {
    return result("script", "any", "script", probe.split("\n", 1)[0].slice(0, 80));
  }
  if (trimmed.startsWith("<?xml")) return result("xml", "any", "document", null);
  if (/^<!doctype html/i.test(trimmed) || /^<html[\s>]/i.test(trimmed))
    return result("html", "any", "document", null);
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    return result("json", "any", "document", null);
  }
  if (TEXT_EXT.has(ext)) {
    return result("text", "any", "document", null);
  }
  const sample = b.subarray(0, Math.min(b.length, 2048));
  let printable = 0;
  for (const c of sample) {
    if (c === 0x09 || c === 0x0a || c === 0x0d || (c >= 0x20 && c <= 0x7e)) {
      printable++;
    }
  }
  if (sample.length > 0 && printable / sample.length > 0.92) {
    return result("text", "any", "data", null);
  }

  return result("unknown", "unknown", "data", null);
}

/** Read a header without pulling the whole file into memory. */
export async function readHead(path, bytes = 8192) {
  const fh = await open(path, "r");
  try {
    const buf = Buffer.alloc(bytes);
    const { bytesRead } = await fh.read(buf, 0, bytes, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await fh.close();
  }
}

export async function classifyFile(path, size) {
  const head = await readHead(path, 8192);
  return classifyBuffer(head, { path, size });
}

/**
 * Triage priority. Higher runs first. This is what keeps a 40 MB stripped
 * binary ahead of a 200-byte PNG in the queue, and what makes the cheap
 * inspectors earn their keep before Ghidra is ever considered.
 */
export function priorityFor({ format, kind, size }) {
  const base = {
    executable: 60,
    driver: 55,
    core: 50,
    "shared-library": 45,
    script: 40,
    archive: 35,
    database: 30,
    object: 30,
    firmware: 55,
    filesystem: 50,
    capture: 45,
    document: 10,
    media: 5,
    data: 15,
    unknown: 10,
  }[kind] ?? 10;

  const formatBoost = {
    apk: 20, dex: 25, wasm: 20, asar: 20, jar: 10, sqlite: 15,
    pcap: 25, pcapng: 25, squashfs: 25, ubifs: 25, trx: 25,
    uimage: 25, "android-boot": 25, dtb: 15, deb: 10,
  }[format] ?? 0;

  const sizeBoost =
    size < 1 << 20 ? 10 : size < 10 << 20 ? 5 : size > 200 << 20 ? -10 : 0;

  return base + formatBoost + sizeBoost;
}
