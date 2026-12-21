#!/usr/bin/env python3
"""Build a reproducible, auditable Ubuntu x64 offline release archive for Lanlan V1.

Usage:
  python deploy/lanlan/pack.py [--deps <linux-deps dir>] --output <new .tar.gz>

The archive contains only whitelisted relative paths accepted by lanlan-v1.sh:
  .revision, apps/lanlan/{dist,server,shared,contract.ts,package.json},
  packages/{shared,meal-engine,shopping-engine}, node_modules.

Sources:
  * app dist is rebuilt by vite from the clean, committed working tree
  * server/contract/workspace packages come from git HEAD blobs
  * linux production dependencies are installed in isolation or come from --deps (read-only), after
    verifying package-lock.json matches HEAD and native binaries are linux x64
  * workspace packages are copied into node_modules/@cooking-atlas/<pkg>;
    Windows junctions and any node_modules/.bin directories are never followed

Only Python standard library, git, node and vite (workspace dependency) are needed.
"""

from __future__ import annotations

import argparse
import gzip
import hashlib
import io
import os
import re
import shutil
import stat
import subprocess
import sys
import tarfile
import tempfile
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
REVISION_RE = re.compile(r"^[0-9a-f]{40}$")
WORKSPACE_PACKAGES = ("shared", "meal-engine", "shopping-engine")
SHARED_MODULES = (
    "apps/lanlan/shared/foods.ts",
    "apps/lanlan/shared/energy.ts",
    "apps/lanlan/shared/mealConditions.ts",
)
SELECTED_SOURCE_PATHS = (
    "apps/lanlan/server",
    "apps/lanlan/shared",
    "apps/lanlan/contract.ts",
    "apps/lanlan/package.json",
    "packages/shared",
    "packages/meal-engine",
    "packages/shopping-engine",
)
MANIFEST_PATHS = (
    "package.json",
    "package-lock.json",
    "apps/lanlan/package.json",
    "packages/shared/package.json",
    "packages/meal-engine/package.json",
    "packages/shopping-engine/package.json",
)

SKIP_DIR_NAMES = {".git", ".data", ".backups", ".ssh", ".aws", ".gnupg"}
TEST_DIR_NAMES = {"test", "tests", "__tests__", "__mocks__", "spec"}
SENSITIVE_NAMES = {
    ".npmrc",
    ".netrc",
    ".git-credentials",
    ".yarnrc",
    ".pypirc",
    "credentials",
    "credentials.json",
    "secrets.json",
}
SENSITIVE_SUFFIXES = (
    ".pem",
    ".key",
    ".p12",
    ".pfx",
    ".jks",
    ".keystore",
    ".sqlite",
    ".sqlite3",
    ".db",
    ".db-wal",
    ".db-shm",
    ".sqlite-wal",
    ".sqlite-shm",
)
TEST_FILE_RE = re.compile(r"\.(test|spec)(\.[^.]+)?$", re.IGNORECASE)
NATIVE_FILE_RE = re.compile(r"\.(node|so)(\.\d+)*$", re.IGNORECASE)
WINDOWS_BINARY_SUFFIXES = (".exe", ".dll", ".dylib", ".pdb")


class PackError(Exception):
    pass


def fail(message: str) -> "None":
    raise PackError(message)


def is_link_like(path: Path, st: os.stat_result | None = None) -> bool:
    if st is None:
        st = os.lstat(path)
    if stat.S_ISLNK(st.st_mode):
        return True
    # Windows junctions are directories with FILE_ATTRIBUTE_REPARSE_POINT and
    # os.path.islink() returns False for them on Python 3.11.
    attrs = getattr(st, "st_file_attributes", 0)
    tag = getattr(st, "st_reparse_tag", 0)
    return bool(attrs & 0x400) or tag != 0


def run_git(args: list[str], binary: bool = False) -> bytes | str:
    proc = subprocess.run(
        ["git", *args],
        cwd=REPO_ROOT,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        check=False,
    )
    if proc.returncode != 0:
        err = proc.stderr.decode("utf-8", "replace").strip()
        fail(f"git {' '.join(args)} failed: {err}")
    if binary:
        return proc.stdout
    return proc.stdout.decode("utf-8")


def check_clean_sources() -> str:
    revision = str(run_git(["rev-parse", "HEAD"])).strip()
    if not REVISION_RE.match(revision):
        fail(f"invalid HEAD revision: {revision!r}")
    status = str(run_git(["-c", "core.quotepath=false", "status", "--porcelain", "--untracked-files=all"]))
    problems = []
    for line in status.splitlines():
        if not line:
            continue
        code, name = line[:2], line[3:]
        if code == "??":
            if name.startswith("apps/lanlan/") or name.startswith("packages/"):
                problems.append(f"untracked source file: {name}")
        else:
            problems.append(f"uncommitted change: {line}")
    if problems:
        fail("worktree is not clean; commit or remove changes before packaging:\n  " + "\n  ".join(problems))
    return revision


def list_head_files() -> list[tuple[str, str, str]]:
    raw = run_git(["ls-tree", "-r", "-z", "HEAD", "--", *SELECTED_SOURCE_PATHS], binary=True)
    entries: list[tuple[str, str, str]] = []
    assert isinstance(raw, bytes)
    for record in raw.split(b"\0"):
        if not record:
            continue
        meta, _, name_bytes = record.partition(b"\t")
        mode, obj_type, oid = meta.decode("ascii").split(" ")
        name = name_bytes.decode("utf-8")
        if obj_type != "blob":
            fail(f"unsupported git tree entry type {obj_type}: {name}")
        if mode == "120000":
            fail(f"symbolic link is not allowed in packaged source: {name}")
        if mode not in ("100644", "100755"):
            fail(f"unsupported git file mode {mode}: {name}")
        entries.append((name, mode, oid))
    if not entries:
        fail("git ls-tree returned no source files")
    return entries


def path_parts(rel: str) -> list[str]:
    return rel.split("/")


def is_sensitive_file(name: str) -> bool:
    low = name.lower()
    if low.startswith(".env"):
        return True
    if low in SENSITIVE_NAMES:
        return True
    return low.endswith(SENSITIVE_SUFFIXES)


def is_test_file(name: str) -> bool:
    return bool(TEST_FILE_RE.search(name))


def is_test_or_skipped_dir(name: str) -> bool:
    low = name.lower()
    return name in TEST_DIR_NAMES or name in SKIP_DIR_NAMES or low in {".github", "coverage"}


def banned_reason(rel: str) -> str | None:
    parts = path_parts(rel)
    for part in parts:
        low = part.lower()
        if part == ".bin":
            return ".bin directory is not packaged"
        if low in (".env",) or low.startswith(".env."):
            return "env file is not allowed"
        if part in TEST_DIR_NAMES:
            return "test directory is not allowed"
        if part in SKIP_DIR_NAMES:
            return "skipped directory is not allowed"
    name = parts[-1]
    if is_sensitive_file(name):
        return "sensitive/local database file is not allowed"
    if is_test_file(name):
        return "test file is not allowed"
    return None


def is_allowed_member(rel: str) -> bool:
    if not rel or rel.startswith("/") or "\\" in rel:
        return False
    parts = path_parts(rel)
    if any(part in ("", ".", "..") for part in parts):
        return False
    if rel in {
        ".revision",
        "apps",
        "apps/lanlan",
        "packages",
        "node_modules",
        "apps/lanlan/contract.ts",
        "apps/lanlan/package.json",
        "apps/lanlan/dist",
        "apps/lanlan/server",
        "apps/lanlan/shared",
        *SHARED_MODULES,
        "packages/shared",
        "packages/meal-engine",
        "packages/shopping-engine",
    }:
        return True
    for prefix in (
        "apps/lanlan/dist/",
        "apps/lanlan/server/",
        "packages/shared/",
        "packages/meal-engine/",
        "packages/shopping-engine/",
        "node_modules/",
    ):
        if rel.startswith(prefix):
            return True
    return False


def read_head_blob(oid: str) -> bytes:
    data = run_git(["cat-file", "blob", oid], binary=True)
    assert isinstance(data, bytes)
    return data


def check_deps_manifests(deps: Path) -> str:
    lock_path = deps / "package-lock.json"
    if not lock_path.is_file() or is_link_like(lock_path):
        fail(f"missing package-lock.json in --deps: {deps}")
    deps_lock = lock_path.read_bytes()
    head_lock = run_git(["show", "HEAD:package-lock.json"], binary=True)
    assert isinstance(head_lock, bytes)
    if deps_lock != head_lock:
        fail("--deps package-lock.json does not match the committed package-lock.json")
    for manifest in MANIFEST_PATHS:
        path = deps / manifest
        if not path.is_file() or is_link_like(path):
            if manifest in ("package.json", "apps/lanlan/package.json"):
                fail(f"missing manifest in --deps: {manifest}")
            continue
        head_bytes = run_git(["show", f"HEAD:{manifest}"], binary=True)
        assert isinstance(head_bytes, bytes)
        if path.read_bytes() != head_bytes:
            fail(f"--deps {manifest} does not match the committed {manifest}")
    return hashlib.sha256(deps_lock).hexdigest()


def parse_elf_header(path: Path) -> dict[str, int]:
    with open(path, "rb") as fh:
        head = fh.read(20)
    if len(head) < 20 or head[:4] != b"\x7fELF":
        fail(f"not an ELF file: {path}")
    elf_class, data_encoding = head[4], head[5]
    endian = "little" if data_encoding == 1 else "big"
    return {
        "class": elf_class,
        "endian": data_encoding,
        "type": int.from_bytes(head[16:18], endian),
        "machine": int.from_bytes(head[18:20], endian),
    }


def require_linux_x64_elf(path: Path, label: str) -> dict[str, int]:
    if not path.is_file() or is_link_like(path):
        fail(f"missing {label}: {path}")
    info = parse_elf_header(path)
    if info["class"] != 2 or info["endian"] != 1 or info["machine"] != 0x3E:
        fail(f"{label} is not a 64-bit little-endian x86-64 ELF: {path}")
    return info


def walk_node_modules(deps: Path) -> tuple[dict[str, Path], list[str]]:
    """Return {archive_rel: source_path} and discovered directory rel paths."""
    nm = deps / "node_modules"
    if not nm.is_dir() or is_link_like(nm):
        fail(f"--deps/node_modules is missing or not a real directory: {nm}")

    files: dict[str, Path] = {}
    dirs: list[str] = []

    def walk(directory: Path, rel_prefix: str) -> None:
        try:
            entries = sorted(os.scandir(directory), key=lambda e: e.name)
        except OSError as exc:
            fail(f"cannot read directory {directory}: {exc}")
        for entry in entries:
            name = entry.name
            rel = f"{rel_prefix}/{name}"
            if name == ".bin":
                continue
            if rel == "node_modules/@cooking-atlas":
                # Skip the junction directory completely and synthesize it from HEAD later.
                continue
            full = Path(entry.path)
            st = os.lstat(full)
            if is_link_like(full, st):
                fail(f"symbolic link or junction is not allowed in --deps: {rel}")
            if stat.S_ISDIR(st.st_mode):
                if is_test_or_skipped_dir(name):
                    continue
                dirs.append(rel)
                walk(full, rel)
            elif stat.S_ISREG(st.st_mode):
                if name == ".package-lock.json":
                    continue
                if is_sensitive_file(name) or is_test_file(name):
                    continue
                reason = banned_reason(rel)
                if reason:
                    fail(f"unexpected path in --deps ({reason}): {rel}")
                files[rel] = full
            else:
                fail(f"unsupported file type in --deps: {rel}")

    walk(nm, "node_modules")
    return files, dirs


def validate_platform(deps: Path, nm_files: dict[str, Path], nm_dirs: list[str]) -> None:
    esbuild_dirs = [d for d in nm_dirs if path_parts(d)[-1] == "@esbuild"]
    if not esbuild_dirs:
        fail("no @esbuild platform package found in --deps/node_modules")
    for rel_dir in esbuild_dirs:
        base = deps / rel_dir
        children = sorted(p.name for p in base.iterdir())
        extra = [c for c in children if c != "linux-x64"]
        if extra:
            fail(f"non-linux-x64 esbuild platform packages present in {rel_dir}: {extra}")
        binary = base / "linux-x64" / "bin" / "esbuild"
        info = require_linux_x64_elf(binary, "esbuild binary")
        if info["type"] not in (2, 3):
            fail(f"esbuild binary has unexpected ELF type: {binary}")
        rel = f"{rel_dir}/linux-x64/bin/esbuild"
        if rel not in nm_files:
            fail(f"esbuild binary not discovered in archive file list: {rel}")

    if not (deps / "node_modules" / "sharp" / "package.json").is_file():
        fail("sharp is missing from --deps/node_modules")
    require_linux_x64_elf(
        deps / "node_modules" / "@img" / "sharp-linux-x64" / "lib" / "sharp-linux-x64.node",
        "sharp linux-x64 native module",
    )
    libvips_dir = deps / "node_modules" / "@img" / "sharp-libvips-linux-x64" / "lib"
    if not libvips_dir.is_dir():
        fail(f"missing sharp libvips linux-x64 directory: {libvips_dir}")
    candidates = sorted(p for p in libvips_dir.iterdir() if p.name.startswith("libvips-cpp.so"))
    if not candidates:
        fail(f"missing libvips-cpp.so in {libvips_dir}")
    for candidate in candidates:
        require_linux_x64_elf(candidate, "sharp libvips linux-x64 library")

    for rel, path in nm_files.items():
        name = path.name
        if name.lower().endswith(WINDOWS_BINARY_SUFFIXES):
            fail(f"non-Linux binary suffix in --deps: {rel}")
        if NATIVE_FILE_RE.search(name):
            require_linux_x64_elf(path, f"native binary {rel}")


def collect_workspace_sources(revision: str) -> tuple[dict[str, bytes], dict[str, int]]:
    """Collect tracked source files and synthesize workspace package files."""
    entries = list_head_files()
    files: dict[str, tuple[bytes, int]] = {}

    def add(rel: str, data: bytes, git_mode: str) -> None:
        if not is_allowed_member(rel):
            fail(f"internal error: source path outside whitelist: {rel}")
        reason = banned_reason(rel)
        if reason:
            return
        mode = 0o755 if git_mode == "100755" else detect_mode_bytes(data)
        files[rel] = (data, mode)

    for name, mode, oid in entries:
        parts = path_parts(name)
        if any(part in TEST_DIR_NAMES or part in SKIP_DIR_NAMES for part in parts[:-1]):
            continue
        if is_sensitive_file(parts[-1]) or is_test_file(parts[-1]):
            continue
        data = read_head_blob(oid)
        add(name, data, mode)
        if name.startswith("packages/"):
            pkg = parts[1]
            if pkg in WORKSPACE_PACKAGES:
                mirrored = f"node_modules/@cooking-atlas/{pkg}/" + "/".join(parts[2:])
                add(mirrored, data, mode)

    required = [
        "apps/lanlan/server/start.ts",
        *SHARED_MODULES,
        "apps/lanlan/contract.ts",
        "apps/lanlan/package.json",
    ]
    for pkg in WORKSPACE_PACKAGES:
        required.extend(
            [
                f"packages/{pkg}/package.json",
                f"packages/{pkg}/src/index.ts",
                f"node_modules/@cooking-atlas/{pkg}/package.json",
                f"node_modules/@cooking-atlas/{pkg}/src/index.ts",
            ]
        )
    missing = [p for p in required if p not in files]
    if missing:
        fail("required committed source files missing: " + ", ".join(missing))

    revision_bytes = (revision + "\n").encode("ascii")
    files[".revision"] = (revision_bytes, 0o644)
    return {k: v[0] for k, v in files.items()}, {k: v[1] for k, v in files.items()}


def detect_mode_bytes(data: bytes) -> int:
    if len(data) >= 20 and data[:4] == b"\x7fELF" and data[4] == 2 and data[5] == 1:
        etype = int.from_bytes(data[16:18], "little")
        if etype == 2:
            return 0o755
    if data[:2] == b"#!":
        return 0o755
    return 0o644


def detect_mode_path(path: Path) -> int:
    with open(path, "rb") as fh:
        head = fh.read(20)
    return detect_mode_bytes(head) if len(head) >= 2 else 0o644


def build_dist() -> dict[str, tuple[Path, int]]:
    """Rebuild apps/lanlan/dist from the current clean commit with vite."""
    app_dir = REPO_ROOT / "apps" / "lanlan"
    dist_dir = app_dir / "dist"
    if os.path.lexists(dist_dir):
        st = os.lstat(dist_dir)
        if is_link_like(dist_dir, st):
            fail(f"refusing to remove link-like dist path: {dist_dir}")
        if stat.S_ISDIR(st.st_mode):
            shutil.rmtree(dist_dir)
        else:
            dist_dir.unlink()

    vite_bin = REPO_ROOT / "node_modules" / "vite" / "bin" / "vite.js"
    if not vite_bin.is_file():
        fail(f"vite not found at {vite_bin}; ensure workspace dependencies are installed")
    node = shutil.which("node")
    if not node:
        fail("node executable not found on PATH")
    proc = subprocess.run(
        [node, str(vite_bin), "build"],
        cwd=app_dir,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
    )
    if proc.returncode != 0:
        fail("vite build failed:\n" + proc.stdout[-4000:])

    if not dist_dir.is_dir() or is_link_like(dist_dir):
        fail(f"dist directory missing after build: {dist_dir}")
    files: dict[str, tuple[Path, int]] = {}
    index_html: str | None = None
    for root, dirs, names in os.walk(dist_dir, followlinks=False):
        dirs.sort()
        names.sort()
        for directory_name in dirs:
            dpath = Path(root) / directory_name
            if is_link_like(dpath):
                fail(f"symbolic link in dist output: {dpath}")
            if is_test_or_skipped_dir(directory_name):
                fail(f"unexpected directory in dist output: {dpath}")
        for file_name in names:
            path = Path(root) / file_name
            st = os.lstat(path)
            if not stat.S_ISREG(st.st_mode) or is_link_like(path, st):
                fail(f"non-regular file in dist output: {path}")
            if is_sensitive_file(file_name) or is_test_file(file_name):
                fail(f"unexpected file in dist output: {path}")
            rel = "apps/lanlan/dist/" + path.relative_to(dist_dir).as_posix()
            if banned_reason(rel):
                fail(f"unexpected path in dist output: {rel}")
            files[rel] = (path, detect_mode_path(path))
            if rel == "apps/lanlan/dist/index.html":
                index_html = path.read_text(encoding="utf-8")
    if "apps/lanlan/dist/index.html" not in files:
        fail("dist/index.html missing after build")
    assert index_html is not None
    entry_matches = re.findall(r'<script[^>]*\ssrc="([^"]+)"', index_html)
    if not entry_matches:
        fail("dist/index.html has no entry script")
    for src in entry_matches:
        if src.startswith(("http://", "https://", "//")) or ":" in src.split("/", 1)[0]:
            fail(f"external entry script is not supported: {src}")
        rel_path = src.split("?", 1)[0].split("#", 1)[0].lstrip("/")
        while rel_path.startswith("./"):
            rel_path = rel_path[2:]
        target = f"apps/lanlan/dist/{rel_path}"
        if target not in files:
            fail(f"dist entry script missing: {src}")
    return files


def add_tar_entry(tf: tarfile.TarFile, name: str, size: int, mode: int, mtime: int, is_dir: bool = False) -> None:
    info = tarfile.TarInfo(name)
    info.size = size
    info.mode = mode
    info.mtime = mtime
    info.uid = 0
    info.gid = 0
    info.uname = ""
    info.gname = ""
    info.type = tarfile.DIRTYPE if is_dir else tarfile.REGTYPE
    tf.addfile(info)


def write_archive(
    tmp_path: Path,
    revision: str,
    mtime: int,
    tracked_files: dict[str, bytes],
    tracked_meta: dict[str, int],
    dist_files: dict[str, tuple[Path, int]],
    nm_files: dict[str, Path],
) -> None:
    # rel -> (kind, payload, mode)
    entries: dict[str, tuple[str, object, int]] = {}
    for rel, data in tracked_files.items():
        entries[rel] = ("bytes", data, tracked_meta[rel])
    for rel, (path, mode) in dist_files.items():
        entries[rel] = ("path", path, mode)
    for rel, path in nm_files.items():
        entries[rel] = ("path", path, detect_mode_path(path))
    # esbuild binaries are always executable even if their ELF type varies.
    for rel, (kind, payload, mode) in list(entries.items()):
        if rel.endswith("/@esbuild/linux-x64/bin/esbuild"):
            entries[rel] = (kind, payload, 0o755)

    dirs: set[str] = set()
    for rel in entries:
        parts = path_parts(rel)
        for i in range(1, len(parts)):
            dirs.add("/".join(parts[:i]))

    for rel in entries:
        if not is_allowed_member(rel):
            fail(f"refusing to pack path outside whitelist: {rel}")
        reason = banned_reason(rel)
        if reason:
            fail(f"refusing to pack disallowed path ({reason}): {rel}")
    for rel in dirs:
        if not is_allowed_member(rel):
            fail(f"refusing to pack directory outside whitelist: {rel}")

    with open(tmp_path, "wb") as raw:
        with gzip.GzipFile(filename="", mode="wb", fileobj=raw, mtime=0, compresslevel=9) as gz:
            with tarfile.open(fileobj=gz, mode="w", format=tarfile.GNU_FORMAT) as tf:
                for rel in sorted(dirs):
                    add_tar_entry(tf, rel, 0, 0o755, mtime, is_dir=True)
                for rel in sorted(entries):
                    kind, payload, mode = entries[rel]
                    if kind == "bytes":
                        data = payload
                        assert isinstance(data, bytes)
                        info = tarfile.TarInfo(rel)
                        info.size = len(data)
                        info.mode = mode
                        info.mtime = mtime
                        info.uid = 0
                        info.gid = 0
                        info.uname = ""
                        info.gname = ""
                        info.type = tarfile.REGTYPE
                        tf.addfile(info, io.BytesIO(data))
                    else:
                        path = payload
                        assert isinstance(path, Path)
                        st = os.lstat(path)
                        if not stat.S_ISREG(st.st_mode) or is_link_like(path, st):
                            fail(f"source changed to non-regular file: {path}")
                        info = tarfile.TarInfo(rel)
                        info.size = st.st_size
                        info.mode = mode
                        info.mtime = mtime
                        info.uid = 0
                        info.gid = 0
                        info.uname = ""
                        info.gname = ""
                        info.type = tarfile.REGTYPE
                        with open(path, "rb") as fh:
                            tf.addfile(info, fh)


def verify_archive(path: Path, revision: str) -> int:
    required = [
        ".revision",
        "apps/lanlan/dist/index.html",
        "apps/lanlan/server/start.ts",
        *SHARED_MODULES,
        "apps/lanlan/contract.ts",
        "apps/lanlan/package.json",
        "node_modules/tsx/package.json",
        "node_modules/fastify/package.json",
        "node_modules/sharp/package.json",
    ]
    for pkg in WORKSPACE_PACKAGES:
        required.extend(
            [
                f"packages/{pkg}/package.json",
                f"packages/{pkg}/src/index.ts",
                f"node_modules/@cooking-atlas/{pkg}/package.json",
                f"node_modules/@cooking-atlas/{pkg}/src/index.ts",
            ]
        )
    seen: set[str] = set()
    esbuild_count = 0
    with tarfile.open(path, "r:gz") as tf:
        for member in tf.getmembers():
            name = member.name
            if not is_allowed_member(name):
                fail(f"archive verification failed: disallowed path {name}")
            reason = banned_reason(name)
            if reason:
                fail(f"archive verification failed: {name} ({reason})")
            if member.isdir():
                if member.mode != 0o755:
                    fail(f"archive verification failed: directory mode {oct(member.mode)} for {name}")
            elif member.isreg():
                if member.mode not in (0o644, 0o755):
                    fail(f"archive verification failed: file mode {oct(member.mode)} for {name}")
                if name.endswith("/@esbuild/linux-x64/bin/esbuild"):
                    esbuild_count += 1
                    if member.mode != 0o755:
                        fail(f"archive verification failed: esbuild is not executable: {name}")
                if member.uid != 0 or member.gid != 0 or member.uname != "" or member.gname != "":
                    fail(f"archive verification failed: non-canonical ownership for {name}")
                if member.name == ".revision":
                    data = tf.extractfile(member).read()
                    if data != (revision + "\n").encode("ascii"):
                        fail(".revision content does not match HEAD revision")
            else:
                fail(f"archive verification failed: unsupported member type for {name}")
            seen.add(name)
    missing = [name for name in required if name not in seen]
    if missing:
        fail("archive verification failed: missing " + ", ".join(missing))
    if esbuild_count == 0:
        fail("archive verification failed: no @esbuild/linux-x64/bin/esbuild binary found")
    return len(seen)


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def publish_no_overwrite(tmp_path: Path, output: Path) -> None:
    if os.path.lexists(output):
        fail(f"output already exists, refusing to overwrite: {output}")
    try:
        os.link(tmp_path, output)
        return
    except FileExistsError:
        fail(f"output already exists, refusing to overwrite: {output}")
    except OSError:
        pass
    # Fallback for filesystems without hard links: exclusive create.
    try:
        with open(output, "xb") as dst, open(tmp_path, "rb") as src:
            shutil.copyfileobj(src, dst, length=1024 * 1024)
    except FileExistsError:
        fail(f"output already exists, refusing to overwrite: {output}")
    except Exception:
        try:
            output.unlink()
        except OSError:
            pass
        raise


def install_runtime(deps: Path, revision: str) -> None:
    # Export only committed manifests. Never run npm ci in the working checkout.
    manifests = run_git(["ls-tree", "-r", "--name-only", revision, "--", "apps", "packages"])
    paths = [p for p in manifests.splitlines() if re.fullmatch(r"(apps|packages)/[\w.-]+/package.json", p)]
    for name in ["package.json", "package-lock.json", *paths]:
        target = deps / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(run_git(["show", f"{revision}:{name}"], binary=True))
    cmd = ["npm.cmd" if os.name == "nt" else "npm", "ci", "--os=linux", "--cpu=x64",
           "--libc=glibc", "--omit=dev", "--workspace", "@cooking-atlas/lanlan",
           "--ignore-scripts", "--prefer-offline", "--no-audit", "--no-fund"]
    if subprocess.run(cmd, cwd=deps).returncode:
        fail("Linux runtime dependency installation failed")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Pack a reproducible Ubuntu x64 offline release tarball for Lanlan V1."
    )
    parser.add_argument("--deps", required=False, help="directory produced by npm ci --os=linux --cpu=x64 --libc=glibc --workspace @cooking-atlas/lanlan --omit=dev")
    parser.add_argument("--output", required=True, help="new .tar.gz path; must not already exist")
    args = parser.parse_args(argv)

    tmp_path: Path | None = None
    scratch = None
    try:
        output = Path(args.output).absolute()
        parent = output.parent
        if not parent.is_dir():
            fail(f"output parent directory does not exist: {parent}")
        if os.path.lexists(output):
            fail(f"output already exists, refusing to overwrite: {output}")

        revision = check_clean_sources()
        if args.deps:
            deps = Path(args.deps).resolve()
        else:
            scratch = tempfile.TemporaryDirectory(dir=parent, prefix=".lanlan-deps-")
            deps = Path(scratch.name)
            install_runtime(deps, revision)
        lock_sha = check_deps_manifests(deps)
        for name in ("@ionic/react", "ionicons", "motion", "react", "react-dom", "vite"):
            if (deps / "node_modules" / name).exists():
                fail(f"frontend dependency in production package: {name}")

        tracked_files, tracked_meta = collect_workspace_sources(revision)
        dist_files = build_dist()
        nm_files, nm_dirs = walk_node_modules(deps)
        validate_platform(deps, nm_files, nm_dirs)
        mtime = int(str(run_git(["show", "-s", "--format=%ct", "HEAD"])).strip())

        fd, tmp_name = tempfile.mkstemp(prefix=".lanlan-pack-", suffix=".tmp", dir=parent)
        os.close(fd)
        tmp_path = Path(tmp_name)
        write_archive(tmp_path, revision, mtime, tracked_files, tracked_meta, dist_files, nm_files)
        member_count = verify_archive(tmp_path, revision)
        if check_clean_sources() != revision:
            fail("HEAD changed during packaging")
        publish_no_overwrite(tmp_path, output)
        archive_sha = sha256_file(output)
        size = output.stat().st_size
        print(f"revision: {revision}")
        print(f"lock_sha256: {lock_sha}")
        print(f"members: {member_count}")
        print(f"size: {size}")
        print(f"sha256: {archive_sha}")
        print(f"output: {output}")
        return 0
    except PackError as exc:
        print(f"pack: error: {exc}", file=sys.stderr)
        return 1
    finally:
        if scratch is not None:
            scratch.cleanup()
        if tmp_path is not None:
            try:
                tmp_path.unlink()
            except OSError:
                pass


if __name__ == "__main__":
    sys.exit(main())
