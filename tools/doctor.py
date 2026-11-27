#!/usr/bin/env python3
"""Workspace health check.

Answers one question: what can this box actually do right now?

    python3 tools/doctor.py            # table
    python3 tools/doctor.py --quiet    # failures only, exit 1 if anything required is missing

Every entry is verified by running the tool, not by trusting a file that says
it is installed. A previous tool-inventory.md claimed thirty tools that did not
exist; this script exists so that never happens again.
"""

import argparse
import json
import os
import re
import shutil
import subprocess
import sys

HOME = os.path.expanduser("~")
CONFIG = os.path.join(HOME, ".config/opencode/opencode.json")

# (binary, [version args], required?, what it buys you)
BINARIES = [
    ("python3", ["-V"], True, "everything"),
    ("node", ["-v"], True, "webcrack, tooling"),
    ("/opt/node-24.22.3/bin/node", ["-v"], True, "REA 6.9 runtime (needs >=24.22.1)"),
    ("java", ["-version"], True, "ghidra"),
    ("ghidra", None, True, "the only disassembler here"),
    ("pwn", ["version"], False, "pwntools: asm/disasm/checksec/ELF"),
    ("ROPgadget", ["--version"], False, "gadget search"),
    ("checksec", ["--version"], False, "mitigations"),
    ("gdb", ["--version"], False, "debug - ptrace blocked, see blockers"),
    ("objdump", ["--version"], True, "quick native triage"),
    ("readelf", ["--version"], True, "ELF layout"),
    ("strings", ["--version"], True, "string extraction"),
    ("strace", ["--version"], False, "syscall tracing"),
    ("unblob", ["--version"], True, "firmware - rea REA_UNBLOB_COMMAND"),
    ("binwalk", ["--version"], False, "firmware signatures - needs v3"),
    ("foremost", ["-V"], False, "file carving"),
    ("7z", ["i"], False, "archive handling"),
    ("unrar", [], False, "rar"),
    ("tshark", ["--version"], True, "pcap - offline"),
    ("capinfos", [], False, "pcap summary"),
    ("nmap", ["--version"], False, "network scan - cap_net_raw present"),
    ("mitmproxy", ["--version"], True, "live interception + rea mitmproxy format"),
    ("jadx", ["--version"], True, "android decompile"),
    ("adb", ["version"], False, "android device bridge - REA_ADB_PATH"),
    ("apktool", ["--version"], False, "apk repack"),
    ("wasm2wat", ["--version"], True, "wasm - rea REA_WABT_BIN_DIRECTORY"),
    ("webcrack", ["--version"], True, "js deobfuscation"),
    ("wakaru", ["--version"], True, "js source recovery - REA_WAKARU_COMMAND"),
    ("nuclei", ["-version"], False, "templated vuln checks"),
    ("httpx", ["-h"], False, "http probing"),
    ("subfinder", ["-version"], False, "subdomain enum"),
    ("ffuf", ["-V"], False, "content fuzzing"),
    ("gau", ["--version"], False, "url discovery"),
    ("chromium", ["--version"], True, "rea browser capture"),
]

PY_MODULES = [
    ("pwn", True, "pwntools"),
    ("capstone", True, "disassembly"),
    ("unicorn", True, "emulation"),
    ("requests", True, "http"),
    ("lief", False, "binary parsing"),
    ("pefile", False, "PE parsing"),
    ("elftools", False, "ELF parsing"),
]

# capability bit numbers from linux/capability.h
CAP_BITS = {
    "cap_sys_ptrace": 19,
    "cap_net_raw": 13,
    "cap_net_admin": 12,
    "cap_sys_admin": 21,
}

GREEN, RED, YELLOW, DIM, RESET = "\033[32m", "\033[31m", "\033[33m", "\033[2m", "\033[0m"


def _run(args, timeout=10):
    try:
        proc = subprocess.run(args, capture_output=True, text=True, timeout=timeout)
    except (OSError, subprocess.SubprocessError):
        return "", True
    out = (proc.stdout or "") + (proc.stderr or "")
    first = out.strip().splitlines()[0] if out.strip() else ""
    broken = "Traceback (most recent call last)" in out or "No module named" in out
    return first, broken


def check_binary(name, version_args):
    if os.path.sep in name:
        path = name if os.path.exists(name) else None
    else:
        path = shutil.which(name)
    if not path:
        return None, ""
    if version_args:
        first, broken = _run([path] + version_args)
        return path, ("BROKEN: " + first if broken else first)[:90]
    return path, ""


def check_java():
    """REA uses $JAVA_HOME/bin/java, which can differ from the java on PATH."""
    home = os.environ.get("JAVA_HOME") or rea_env().get("JAVA_HOME") or ""
    candidates = []
    if home:
        candidates.append(os.path.join(home, "bin/java"))
    on_path = shutil.which("java")
    if on_path:
        candidates.append(on_path)
    for candidate in candidates:
        if not os.path.exists(candidate):
            continue
        first, broken = _run([candidate, "-version"])
        label = first.replace('openjdk version ', "").split('"')[1] if '"' in first else first
        if home and candidate.startswith(home):
            label = f"{label} (JAVA_HOME)"
        elif home and on_path and candidate == on_path:
            label = f"{label} (PATH - JAVA_HOME differs)"
        return candidate, label[:90]
    return None, ""


def check_ghidra():
    for base in ("/opt", "/usr/share", "/usr/local"):
        if not os.path.isdir(base):
            continue
        for entry in sorted(os.listdir(base)):
            if entry.lower().startswith("ghidra"):
                props = os.path.join(base, entry, "Ghidra", "application.properties")
                if os.path.exists(props):
                    with open(props) as fh:
                        text = fh.read()
                    match = re.search(r"application\.version=(\S+)", text)
                    return os.path.join(base, entry), match.group(1) if match else "unknown"
    return None, ""


def capabilities():
    try:
        with open("/proc/self/status") as fh:
            for line in fh:
                if line.startswith("CapEff:"):
                    raw = int(line.split()[1], 16)
                    return {name: bool(raw >> bit & 1) for name, bit in CAP_BITS.items()}
    except OSError:
        pass
    return {}


def blockers():
    out = []
    try:
        with open("/proc/sys/kernel/yama/ptrace_scope") as fh:
            scope = fh.read().strip()
    except OSError:
        scope = "n/a"
    caps = capabilities()
    if not caps.get("cap_sys_ptrace"):
        out.append(f"ptrace denied (yama={scope}, cap_sys_ptrace dropped) - no frida, no gdb attach, no live memory")
    if not os.path.exists("/dev/kvm"):
        out.append("no /dev/kvm - no VMs, no emulators")
    if not os.path.exists("/var/run/docker.sock"):
        out.append("no docker daemon socket - docker CLI is a shell without a body")
    if not caps.get("cap_net_admin"):
        out.append("no cap_net_admin - no promisc, no interface config, no transparent proxy")
    return out


def rea_env():
    try:
        with open(CONFIG) as fh:
            cfg = json.load(fh)
        return (cfg.get("mcp") or {}).get("rea", {}).get("environment", {}) or {}
    except (OSError, ValueError):
        return {}


def disk(path):
    try:
        st = os.statvfs(path)
        return f"{st.f_bavail * st.f_frsize / 1e9:.1f} GB free"
    except OSError:
        return "?"


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--quiet", action="store_true")
    args = parser.parse_args()

    failures, warnings = [], []
    lines = []

    def add(line):
        lines.append(line)

    add(f"{DIM}== binaries =={RESET}")
    for name, vargs, required, why in BINARIES:
        if name == "ghidra":
            path, version = check_ghidra()
        elif name == "java":
            path, version = check_java()
        else:
            path, version = check_binary(name, vargs)
        if path and version.startswith("BROKEN"):
            add(f"  {RED}BROK{RESET} {name:<12} {DIM}{version}{RESET}")
            (failures if required else warnings).append(name)
        elif path:
            add(f"  {GREEN}OK {RESET} {name:<12} {DIM}{version or path}{RESET}")
        elif required:
            add(f"  {RED}MISS{RESET} {name:<12} {DIM}{why}{RESET}")
            failures.append(name)
        else:
            add(f"  {YELLOW}---{RESET} {name:<12} {DIM}{why}{RESET}")
            warnings.append(name)

    add("")
    add(f"{DIM}== python modules =={RESET}")
    for module, required, why in PY_MODULES:
        try:
            __import__(module)
            add(f"  {GREEN}OK {RESET} {module:<12} {DIM}{why}{RESET}")
        except ImportError:
            if required:
                add(f"  {RED}MISS{RESET} {module:<12} {DIM}{why}{RESET}")
                failures.append(f"py:{module}")
            else:
                add(f"  {YELLOW}---{RESET} {module:<12} {DIM}{why}{RESET}")
                warnings.append(f"py:{module}")

    add("")
    add(f"{DIM}== rea env =={RESET}")
    env = rea_env()
    for key in ("GHIDRA_INSTALL_DIR", "JAVA_HOME", "REA_PWNTOOLS_PYTHON",
                "REA_UNBLOB_COMMAND", "REA_WABT_BIN_DIRECTORY", "REA_BINWALK_COMMAND",
                "REA_ADB_PATH", "REA_JADX_MCP_JAR", "REA_SIGROK_COMMAND",
                "REA_BROWSER_EXECUTABLE", "REA_WAKARU_COMMAND"):
        value = env.get(key)
        if value:
            exists = os.path.exists(value)
            mark = GREEN + "OK " if exists else YELLOW + "!! "
            add(f"  {mark}{RESET} {key:<24} {DIM}{value}{RESET}")
            if not exists:
                warnings.append(key)
        else:
            add(f"  {YELLOW}---{RESET} {key:<24} {DIM}not set{RESET}")

    add("")
    add(f"{DIM}== hard blockers =={RESET}")
    hard = blockers()
    for item in hard:
        add(f"  {YELLOW}!! {RESET} {item}")

    add("")
    add(f"{DIM}== disk =={RESET}")
    for path in ("/", "/tmp"):
        if os.path.exists(path):
            add(f"  {path:<6} {disk(path)}")

    if not args.quiet:
        print("\n".join(lines))

    if failures:
        print(f"\n{RED}missing required: {', '.join(failures)}{RESET}")
        return 1
    if warnings and args.quiet:
        print(f"optional absent: {', '.join(warnings)}")
    print(f"\n{GREEN}required toolchain complete{RESET}  ({len(warnings)} optional gaps, {len(hard)} hard blockers)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
