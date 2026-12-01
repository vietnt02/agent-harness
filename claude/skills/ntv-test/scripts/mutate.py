"""Bounded fault injection for a Python module on a disposable copy of a repo (ntv-test § 3, § 4, § 5).

Collects AST mutation points in --module (comparison swap, and/or swap, dropped `not`, int + 1,
negated `if`, `return x` -> `return None`; with --tables also a mapping's value replaced by the next one
of the same dict, and a string compared or returned changed), never a mutant that leaves the source as
it was (`return None` -> `return None`: it would always survive), keeps those on lines --diff changed (all lines without
--diff), samples --n of them with a fixed seed, applies one at a time, runs --tests with pytest and
restores the file. Each mutant is killed, survived or invalid (does not compile); with
--confirm-tests, a survivor is rerun on those (the whole suite) and one they kill is
killed_elsewhere: covered, no gap. A run that measured nothing is a result of its own, never
survived: timeout, memory (a test run passed --mem-mb, as a mutant that loops forever does), or
`pytest exit <n>` (a crash); a survivor whose confirm run is one of those is `unconfirmed`.

--archive <repo> <rev> makes the copy itself (`git archive`, a symlink that cannot be made on this
machine becomes a copy of its target). --jobs N (or auto: cores - 1, at most half the free RAM at start
over --mem-mb) runs N mutants at once, each in its own copy of the copy; default 1, since lanes share the
machine and tests that use a fixed port, path or database fail on each other, which reads as killed. A lane
whose tests do not import the module from its own copy (an install that points at the first copy) is dropped.
Every file is read and written as UTF-8. A run stopped mid-mutant (a kill, a restart) leaves the
module's original as <module>.mutate-orig: the next run restores it and goes on.

Refuses a git working tree, a module outside the copy, and tests that do not import the module from
the copy. Runs for minutes: start it in the background.

    python3 -I mutate.py <copy> <out.json> --module pkg/mod.py --tests tests/test_mod.py \
        [--archive <repo> <rev> [--copy-only]] [--diff change.diff] [--confirm-tests tests/] [--python <repo interpreter>]
"""
import argparse, ast, copy, io, json, os, queue, random, re, shutil, signal, subprocess, sys, tarfile, \
    tempfile, threading, time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

SWAP = {ast.Eq: ast.NotEq, ast.NotEq: ast.Eq, ast.Lt: ast.GtE, ast.GtE: ast.Lt, ast.Gt: ast.LtE,
        ast.LtE: ast.Gt, ast.In: ast.NotIn, ast.NotIn: ast.In, ast.Is: ast.IsNot, ast.IsNot: ast.Is}
# Runs that differ from the baseline only by the mutant must not reuse a cached .pyc: CPython trusts
# one whose source has the same size and whole-second mtime, which a same-size mutant often has.
# PYTHONUTF8: the repo's own code under test reads its files as UTF-8 too, whatever the locale.
ENV = {**os.environ, "PYTHONDONTWRITEBYTECODE": "1", "PYTHONUTF8": "1"}
UNMEASURED = ("timeout", "memory")
ACTIVE = set()  # pytest runs in flight, killed when this script stops early


def unquote(path):
    """A git path as printed in a diff header: C-quoted when it holds non-ASCII or specials."""
    path = path.split("\t")[0]
    if path.startswith('"') and path.endswith('"'):
        path = path[1:-1].encode("latin-1", "backslashreplace").decode("unicode_escape").encode("latin-1").decode()
    return path


def changed_lines(diff_text, module):
    """New-side lines of `module` that a `git diff -U0 --src-prefix=a/ --dst-prefix=b/` touched."""
    lines, current, prev = set(), None, ""
    for line in diff_text.splitlines():
        if line.startswith("+++ ") and prev.startswith("--- "):
            current = unquote(line[4:])
            current = current[2:] if current.startswith("b/") else None
        elif line.startswith("@@") and current == module:
            m = re.match(r"@@ -\S+ \+(\d+)(?:,(\d+))? @@", line)
            start, count = int(m.group(1)), int(m.group(2) or 1)
            # A deletion-only hunk (`+c,0`) changed the code around the gap: the lines on both sides.
            lines.update(range(start, start + count) if count else (start, start + 1))
        prev = line
    return lines


def is_guard(node):
    """`if __name__ == "__main__":` and `if TYPE_CHECKING:`: mutating them only breaks collection."""
    t = node.test
    if isinstance(t, ast.Name) and t.id == "TYPE_CHECKING":
        return True
    if isinstance(t, ast.Attribute) and t.attr == "TYPE_CHECKING":
        return True
    return isinstance(t, ast.Compare) and isinstance(t.left, ast.Name) and t.left.id == "__name__"


def points(tree, tables=False):
    # A guard and all under it: tests never run a `__main__` block, so its mutants always survive.
    skip = {id(n) for g in ast.walk(tree) if isinstance(g, ast.If) and is_guard(g) for n in ast.walk(g)}
    pts = []
    strs = set()  # a string under both a `return` and a comparison is one point
    for node in ast.walk(tree):
        if id(node) in skip:
            continue
        if isinstance(node, ast.Compare):
            pts += [("compare", node, i) for i, op in enumerate(node.ops) if type(op) in SWAP]
        elif isinstance(node, ast.BoolOp):
            pts.append(("boolop", node, None))
        elif isinstance(node, ast.UnaryOp) and isinstance(node.op, ast.Not):
            pts.append(("drop_not", node, None))
        elif isinstance(node, ast.Constant) and type(node.value) is int:
            pts.append(("int_plus1", node, None))
        elif isinstance(node, ast.If):
            pts.append(("if_negate", node, None))
        elif isinstance(node, ast.Return) and node.value is not None \
                and not (isinstance(node.value, ast.Constant) and node.value.value is None):
            # `return None` -> `return None` equals the original: it could never fail a test.
            pts.append(("return_none", node, None))
        if tables and isinstance(node, ast.Dict) and len(node.values) >= 2:
            # A value equal to the next one's would give back the original.
            dumps = [ast.dump(v) for v in node.values]
            pts += [("dict_value", node, i) for i, k in enumerate(node.keys)
                    if k is not None and dumps[i] != dumps[(i + 1) % len(dumps)]]
        if tables and isinstance(node, (ast.Compare, ast.Return)):
            for c in ast.walk(node):
                if isinstance(c, ast.Constant) and type(c.value) is str and c.value and id(c) not in strs:
                    strs.add(id(c))
                    pts.append(("str_change", c, None))
    return [p for p in pts if hasattr(p[1], "lineno")]


def mutate(tree, walk, point):
    """The source of `tree` with one mutation point applied, on a copy."""
    kind, node, idx = point
    tree2 = copy.deepcopy(tree)
    target = list(ast.walk(tree2))[walk.index(node)]
    return ast.unparse(ast.fix_missing_locations(Apply(target, kind, idx).visit(tree2)))


class Apply(ast.NodeTransformer):
    def __init__(self, target, kind, idx):
        self.target, self.kind, self.idx = target, kind, idx

    def generic_visit(self, node):
        node = super().generic_visit(node)
        if node is not self.target:
            return node
        if self.kind == "compare":
            node.ops[self.idx] = SWAP[type(node.ops[self.idx])]()
        elif self.kind == "boolop":
            node.op = ast.Or() if isinstance(node.op, ast.And) else ast.And()
        elif self.kind == "drop_not":
            return node.operand
        elif self.kind == "int_plus1":
            node.value += 1
        elif self.kind == "if_negate":
            node.test = ast.UnaryOp(op=ast.Not(), operand=node.test)
        elif self.kind == "return_none":
            node.value = ast.Constant(None)
        elif self.kind == "dict_value":
            # The value at idx takes the next one's: a row of the mapping points at another row's result.
            j = (self.idx + 1) % len(node.values)
            node.values[self.idx] = copy.deepcopy(node.values[j])
        elif self.kind == "str_change":
            node.value = node.value + "_mutated"
        return node


def kill_tree(p):
    if os.name == "nt":
        subprocess.run(["taskkill", "/T", "/F", "/PID", str(p.pid)], capture_output=True)
        return
    try:
        os.killpg(p.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass


# Memory: on Windows a job object caps each process of the run (its children inherit it); the job posts
# a memory-limit message to its completion port when an allocation passes the cap (the allocation fails
# with MemoryError, so the peak never reaches it). Elsewhere a watcher sums the resident memory of the
# run's process group and kills it past the cap.
class WinJob:
    def __init__(self, cap):
        import ctypes
        from ctypes import wintypes
        c = ctypes

        class Basic(c.Structure):
            _fields_ = [("a", c.c_int64), ("b", c.c_int64), ("LimitFlags", wintypes.DWORD), ("c", c.c_size_t),
                        ("d", c.c_size_t), ("e", wintypes.DWORD), ("f", c.c_size_t), ("g", wintypes.DWORD),
                        ("h", wintypes.DWORD)]

        class Extended(c.Structure):
            _fields_ = [("Basic", Basic), ("Io", c.c_ulonglong * 6), ("ProcessMemoryLimit", c.c_size_t),
                        ("JobMemoryLimit", c.c_size_t), ("PeakProcessMemoryUsed", c.c_size_t),
                        ("PeakJobMemoryUsed", c.c_size_t)]

        self.c, self.Extended, self.cap = c, Extended, cap
        self.k = k = c.WinDLL("kernel32", use_last_error=True)
        k.CreateJobObjectW.restype = wintypes.HANDLE
        k.CreateJobObjectW.argtypes = [c.c_void_p, c.c_wchar_p]
        k.SetInformationJobObject.argtypes = [wintypes.HANDLE, c.c_int, c.c_void_p, wintypes.DWORD]
        k.QueryInformationJobObject.argtypes = [wintypes.HANDLE, c.c_int, c.c_void_p, wintypes.DWORD, c.c_void_p]
        k.AssignProcessToJobObject.argtypes = [wintypes.HANDLE, wintypes.HANDLE]
        k.CloseHandle.argtypes = [wintypes.HANDLE]
        k.CreateIoCompletionPort.restype = wintypes.HANDLE
        k.CreateIoCompletionPort.argtypes = [wintypes.HANDLE, wintypes.HANDLE, c.c_size_t, wintypes.DWORD]
        k.GetQueuedCompletionStatus.argtypes = [wintypes.HANDLE, c.POINTER(wintypes.DWORD), c.POINTER(c.c_size_t),
                                                c.POINTER(c.c_void_p), wintypes.DWORD]
        self.job = k.CreateJobObjectW(None, None)

        class Port(c.Structure):
            _fields_ = [("CompletionKey", c.c_void_p), ("CompletionPort", wintypes.HANDLE)]

        self.port = k.CreateIoCompletionPort(c.c_void_p(-1), None, 0, 1)
        port = Port(None, self.port)
        k.SetInformationJobObject(self.job, 7, c.byref(port), c.sizeof(port))  # associate completion port
        info = Extended()
        info.Basic.LimitFlags = 0x100  # JOB_OBJECT_LIMIT_PROCESS_MEMORY
        info.ProcessMemoryLimit = cap
        k.SetInformationJobObject(self.job, 9, c.byref(info), c.sizeof(info))  # extended limit information

    def watch(self, p):
        self.k.AssignProcessToJobObject(self.job, int(p._handle))

    def hit(self):
        from ctypes import wintypes
        c, k = self.c, self.k
        info = self.Extended()
        k.QueryInformationJobObject(self.job, 9, c.byref(info), c.sizeof(info), None)
        over = info.PeakProcessMemoryUsed >= self.cap * 0.95
        msg, key, ov = wintypes.DWORD(), c.c_size_t(), c.c_void_p()
        while k.GetQueuedCompletionStatus(self.port, c.byref(msg), c.byref(key), c.byref(ov), 0):
            over = over or msg.value == 9  # JOB_OBJECT_MSG_PROCESS_MEMORY_LIMIT
        k.CloseHandle(self.port)
        k.CloseHandle(self.job)
        return over


class RssWatch:
    def __init__(self, cap):
        self.cap, self.over, self.stop = cap, False, threading.Event()

    def watch(self, p):
        def loop():
            while not self.stop.wait(0.5) and p.poll() is None:
                try:
                    out = subprocess.run(["ps", "-A", "-o", "pgid=,rss="], capture_output=True, text=True,
                                         timeout=5).stdout
                except (OSError, subprocess.SubprocessError):
                    continue
                kb = sum(int(r) for g, r in (l.split() for l in out.splitlines() if len(l.split()) == 2)
                         if g == str(p.pid) and r.isdigit())
                if kb * 1024 > self.cap:
                    self.over = True
                    kill_tree(p)
                    return
        threading.Thread(target=loop, daemon=True).start()

    def hit(self):
        self.stop.set()
        return self.over


def run_tests(root, python, tests, timeout, module_path, mem):
    """(result, seconds, output tail) of one pytest run of `tests` in `root`."""
    for pyc in (module_path.parent / "__pycache__").glob(f"{module_path.stem}.*.pyc"):
        pyc.unlink()
    t0 = time.time()
    # Its own process group (Windows) or session (POSIX), so the whole tree can be killed below.
    group = ({"creationflags": subprocess.CREATE_NEW_PROCESS_GROUP} if os.name == "nt"
             else {"start_new_session": True})
    cap = (WinJob if os.name == "nt" else RssWatch)(mem) if mem else None
    with tempfile.TemporaryFile() as log:
        p = subprocess.Popen([python, "-m", "pytest", "-x", "-q", "-p", "no:cacheprovider", *tests], cwd=root,
                             env=ENV, stdout=log, stderr=subprocess.STDOUT, **group)
        ACTIVE.add(p)
        if cap:
            cap.watch(p)
        try:
            rc = p.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            rc = None
        finally:
            # Its own session: a signal or Ctrl-C here would otherwise leave pytest, and the servers
            # and workers its tests started, running after this script exits.
            if p.poll() is None:
                kill_tree(p)
                p.wait()
            ACTIVE.discard(p)
        log.seek(0)
        tail = "\n".join(log.read().decode("utf-8", "replace").splitlines()[-25:])
    secs = round(time.time() - t0, 1)
    if cap and cap.hit():
        return "memory", secs, tail
    if rc is None:
        return "timeout", timeout, tail
    # 1: a test failed; 2: collection failed, which the clean baseline rules out as a cause.
    return {0: "survived", 1: "killed", 2: "killed"}.get(rc, f"pytest exit {rc}"), secs, tail


def make_copy(root, repo, rev):
    """`git archive <rev>` of `repo` into `root`; a symlink this machine cannot make becomes a copy."""
    if root.exists() and any(root.iterdir()):
        sys.exit(f"--archive: {root} is not empty: to run again on this copy, drop --archive")
    root.mkdir(parents=True, exist_ok=True)
    p = subprocess.Popen(["git", "-C", str(repo), "archive", rev], stdout=subprocess.PIPE)
    links = []
    with tarfile.open(fileobj=p.stdout, mode="r|") as tar:
        for m in tar:
            if m.issym():
                links.append((m.name, m.linkname))
                continue
            kw = {"filter": "data"} if hasattr(tarfile, "data_filter") else {}
            tar.extract(m, root, **kw)
    if p.wait() != 0:
        sys.exit(f"--archive: git archive {rev} failed in {repo}")
    for name, target in links:
        dest = root / name
        try:
            os.symlink(target, dest)
        except OSError:
            src = (dest.parent / target).resolve()
            if src.is_relative_to(root.resolve()) and src.is_file():
                shutil.copyfile(src, dest)
            else:
                print(f"--archive: skipped symlink {name} -> {target}", file=sys.stderr)


def available_bytes():
    """RAM free for new work now (Linux MemAvailable, macOS free + inactive pages, Windows avail), or None."""
    try:
        if sys.platform.startswith("linux"):
            for line in Path("/proc/meminfo").read_text(encoding="utf-8").splitlines():
                if line.startswith("MemAvailable:"):
                    return int(line.split()[1]) * 1024
        elif sys.platform == "darwin":
            out = subprocess.run(["vm_stat"], capture_output=True, text=True, timeout=5).stdout
            page = int(re.search(r"page size of (\d+)", out).group(1))
            pages = sum(int(re.search(rf"{k}:\s+(\d+)", out).group(1)) for k in ("Pages free", "Pages inactive", "Pages speculative"))
            return pages * page
        elif os.name == "nt":
            import ctypes

            class Status(ctypes.Structure):
                _fields_ = [("dwLength", ctypes.c_ulong), ("dwMemoryLoad", ctypes.c_ulong),
                            ("ullTotalPhys", ctypes.c_ulonglong), ("ullAvailPhys", ctypes.c_ulonglong)] + \
                           [(f"x{i}", ctypes.c_ulonglong) for i in range(5)]
            st = Status()
            st.dwLength = ctypes.sizeof(st)
            ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(st))
            return st.ullAvailPhys
    except (OSError, ValueError, AttributeError, subprocess.SubprocessError):
        pass
    return None


def default_jobs(mem):
    cores = max(1, (os.cpu_count() or 2) - 1)
    free = available_bytes()
    if not mem or free is None:
        return 1 if free is None else cores
    return max(1, min(cores, int(free / 2 // mem)))


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("root", type=Path, help="disposable copy of the repo (made with --archive)")
    ap.add_argument("out", type=Path, help="JSON results")
    ap.add_argument("--module", help="module path relative to root")
    ap.add_argument("--tests", nargs="+", help="test files relative to root")
    ap.add_argument("--confirm-tests", nargs="+", help="wider tests (the suite) each survivor is rerun on")
    ap.add_argument("--archive", nargs=2, metavar=("REPO", "REV"), help="make the copy: git archive REV of REPO")
    ap.add_argument("--copy-only", action="store_true", help="with --archive: make the copy and stop (install into it, then run)")
    ap.add_argument("--diff", type=Path, help="`git diff -U0` output: mutate only the lines it changed")
    ap.add_argument("--tables", action="store_true", help="also mutate mappings and compared/returned strings")
    ap.add_argument("--n", type=int, default=40)
    ap.add_argument("--seed", type=int, default=42)
    ap.add_argument("--timeout", type=int, default=90, help="seconds per test run")
    ap.add_argument("--confirm-timeout", type=int, default=1800,
                    help="seconds for the unmutated --confirm-tests run; each rerun then gets its time x 2 x lanes + 30 s, at least --timeout")
    ap.add_argument("--mem-mb", type=int, default=2048, help="memory cap per test-run process, MB (0: none)")
    ap.add_argument("--jobs", default="1", help="mutants run at once: a number, or auto (fits the machine); default 1")
    ap.add_argument("--python", default=sys.executable, help="interpreter with the repo's dependencies")
    a = ap.parse_args()
    a.root = Path(str(a.root).strip())
    a.archive = [x.strip() for x in a.archive] if a.archive else None
    if a.copy_only:
        if not a.archive:
            ap.error("--copy-only needs --archive")
        make_copy(a.root.resolve(), Path(a.archive[0]).resolve(), a.archive[1])
        return
    if not a.module or not a.tests:
        ap.error("--module and --tests are required")
    # A list written on Windows (CRLF) hands each value a trailing `\r`, which pytest reads as part of the path.
    a.module = a.module.strip()
    a.tests = [t.strip() for t in a.tests if t.strip()]
    a.confirm_tests = [t.strip() for t in a.confirm_tests if t.strip()] if a.confirm_tests else None
    a.out, a.python = Path(str(a.out).strip()), a.python.strip()
    a.diff = Path(str(a.diff).strip()) if a.diff else None
    jobs_arg = str(a.jobs).strip().lower()
    if jobs_arg != "auto" and not jobs_arg.isdigit():
        ap.error("--jobs takes a number or auto")
    mem = max(0, a.mem_mb) * 1024 * 1024

    root = a.root.resolve()
    if a.archive:
        make_copy(root, Path(a.archive[0]).resolve(), a.archive[1])
    inside = subprocess.run(["git", "-C", str(root), "rev-parse", "--is-inside-work-tree"],
                            capture_output=True, text=True, encoding="utf-8", errors="replace").stdout.strip()
    if inside == "true":
        sys.exit(f"{root} is inside a git working tree: run on a copy (--archive <repo> <rev>)")
    path = (root / a.module).resolve()
    if not path.is_relative_to(root) or not path.is_file():
        sys.exit(f"--module {a.module} is not a file inside {root}")
    rel = path.relative_to(root)
    sentinel = path.with_name(path.name + ".mutate-orig")
    if sentinel.exists():
        path.write_bytes(sentinel.read_bytes())
        sentinel.unlink()
        print(f"restored {a.module} from {sentinel.name}, left by a run that was stopped", file=sys.stderr)
    original_bytes = path.read_bytes()
    original = original_bytes.decode("utf-8-sig")  # a BOM is no source; the restore writes the bytes back
    tree = ast.parse(original)
    pts = points(tree, a.tables)
    if a.diff:
        keep = changed_lines(a.diff.read_text(encoding="utf-8", errors="replace"), a.module)
        if not keep:
            sys.exit(f"--diff touches no line of {a.module}: check the path and the diff's a/ b/ prefixes")
        pts = [p for p in pts if p[1].lineno in keep]
    run = lambda lane, tests, cap=a.timeout: run_tests(lane, a.python, tests, cap, lane / rel, mem)
    random.Random(a.seed).shuffle(pts)
    chosen = pts[: a.n]
    jobs = max(1, min(default_jobs(mem) if jobs_arg == "auto" else int(jobs_arg), max(1, len(chosen))))
    # The extra lanes are copies of the copy, made before anything is mutated; a stopped run's are redone.
    lanes = [root]
    for i in range(1, jobs):
        lane = root.with_name(f"{root.name}.mutate-lane{i}")
        shutil.rmtree(lane, ignore_errors=True)
        shutil.copytree(root, lane, symlinks=True, ignore=shutil.ignore_patterns("__pycache__", "*.mutate-orig"))
        lanes.append(lane)

    sentinel.write_bytes(original_bytes)
    for sig in (getattr(signal, n) for n in ("SIGTERM", "SIGHUP", "SIGBREAK") if hasattr(signal, n)):
        signal.signal(sig, lambda *_: sys.exit(1))  # through finally: the module is restored
    results = {"module": a.module, "tests": a.tests, "mutants": []}
    try:
        # The module is rewritten through ast.unparse: it must still pass as rewritten, else the
        # rewrite alone changes behaviour and no result means anything.
        path.write_text(ast.unparse(tree), encoding="utf-8")
        base, secs, tail = run(root, a.tests)
        if base != "survived":
            why = (f"timed out after {a.timeout}s: raise --timeout" if base == "timeout" else
                   f"a test run passed --mem-mb {a.mem_mb}" if base == "memory" else base.replace("killed", "failed"))
            sys.exit(f"baseline: the tests do not pass on the unmutated module ({why}). Last output:\n{tail}")
        # A wider suite that already fails would turn every survivor into killed_elsewhere.
        # The confirming set is often the whole suite, far slower than --tests: its own cap, measured once.
        confirm_secs = 0
        if a.confirm_tests:
            base, secs, tail = run(root, a.confirm_tests, a.confirm_timeout)
            confirm_secs = secs
            if base != "survived":
                why = (f"timed out after {a.confirm_timeout}s: raise --confirm-timeout" if base == "timeout" else
                       f"a test run passed --mem-mb {a.mem_mb}" if base == "memory" else base.replace("killed", "failed"))
                sys.exit(f"baseline: --confirm-tests do not pass on the unmutated module ({why}); narrow them to a "
                         f"passing set or install the missing dependencies into the copy. Last output:\n{tail}")
        # Tests that import the module from elsewhere (an installed copy, PYTHONPATH) pass whatever
        # the copy holds: every mutant would "survive".
        path.write_text('raise RuntimeError("mutate canary")\n', encoding="utf-8")
        if run(root, a.tests)[0] == "survived":
            sys.exit(f"the tests do not import {a.module} from {root}")
        # Each extra lane must import its own copy (an editable install points every lane at the first one):
        # the first copy back to passing code, the lane's to the canary, its tests must fail.
        path.write_text(ast.unparse(tree), encoding="utf-8")
        for lane in lanes[1:]:
            (lane / rel).write_text('raise RuntimeError("mutate canary")\n', encoding="utf-8")
            own = run(lane, a.tests)[0] != "survived"
            (lane / rel).write_bytes(original_bytes)
            if not own:
                print(f"lanes import {a.module} from {root}, not their own copy: running one at a time", file=sys.stderr)
                for extra in lanes[1:]:
                    shutil.rmtree(extra, ignore_errors=True)
                lanes, jobs = [root], 1
                break
        walk = list(ast.walk(tree))
        src_lines = original.splitlines()
        free = queue.Queue()
        for lane in lanes:
            free.put(lane)

        def one(point):
            kind, node, idx = point
            entry = {"line": node.lineno, "kind": kind, "code": src_lines[node.lineno - 1].strip()[:160]}
            src = mutate(tree, walk, point)
            try:
                compile(src, a.module, "exec")
            except (SyntaxError, ValueError):
                return {**entry, "result": "invalid"}
            lane = free.get()
            try:
                (lane / rel).write_text(src, encoding="utf-8")
                entry["result"], entry["secs"], _ = run(lane, a.tests)
                if entry["result"] == "survived" and a.confirm_tests:
                    # Lanes rerun the suite side by side, each slower than the lone baseline run.
                    confirmed = run(lane, a.confirm_tests, max(a.timeout, int(confirm_secs * 2 * jobs) + 30))[0]
                    if confirmed == "killed":
                        entry["result"] = "killed_elsewhere"
                    elif confirmed != "survived":
                        entry["result"], entry["confirm"] = "unconfirmed", confirmed
            finally:
                free.put(lane)
            return entry

        with ThreadPoolExecutor(max_workers=jobs) as pool:
            results["mutants"] = list(pool.map(one, chosen))
    finally:
        for p in list(ACTIVE):
            kill_tree(p)
        path.write_bytes(original_bytes)
        sentinel.unlink()
        for lane in lanes[1:]:
            shutil.rmtree(lane, ignore_errors=True)
    a.out.write_text(json.dumps(results, ensure_ascii=False, indent=1), encoding="utf-8")
    counts = {}
    for m in results["mutants"]:
        counts[m["result"]] = counts.get(m["result"], 0) + 1
    print(f"{a.module}: {len(results['mutants'])} mutants ({jobs} at once): "
          + ", ".join(f"{v} {k}" for k, v in sorted(counts.items())))
    for m in results["mutants"]:
        if m["result"] == "survived":
            print(f"  survived line {m['line']} {m['kind']}: {m['code']}")
        elif m["result"] in UNMEASURED or m["result"].startswith("pytest exit") or m["result"] == "unconfirmed":
            print(f"  not measured ({m.get('confirm') or m['result']}) line {m['line']} {m['kind']}: {m['code']}")


if __name__ == "__main__":
    main()
