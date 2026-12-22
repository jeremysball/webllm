"""Own probe scratch until Linux proves the worker's entire tree has exited."""

import ctypes
import os
from pathlib import Path
import select
import selectors
import signal
import stat
import subprocess
import sys
import tempfile
import time

PR_SET_CHILD_SUBREAPER = 36
REMOVE_SECONDS = 15
MAX_BUDGET_MS = 86_400_000


class Interrupt:
    def __init__(self):
        self.signum = 0
        self.force_kill = False


def handler(state, signum, _frame):
    # First signal starts graceful shutdown; a second one during it
    # escalates straight to SIGKILL. The handler only records the
    # request: every wait loop below pumps children and checks it.
    if state.signum == 0:
        state.signum = signum
    else:
        state.force_kill = True


def env_budget_ms(name, default_ms):
    raw = os.environ.get(name)
    if raw is None:
        return default_ms
    if not raw.isdigit():
        raise ValueError(f'{name} must be a positive integer number of milliseconds')
    value = int(raw)
    if value <= 0 or value > MAX_BUDGET_MS:
        raise ValueError(f'{name} must be a positive integer number of milliseconds')
    return value


def budgets():
    # The worker bounds each of its operations by
    # WEBLLM_BROWSER_OMP_TIMEOUT_MS (CI sets it to 600000), but several
    # operations run in sequence and its own teardown adds more. The
    # supervisor's overall cap therefore derives from the same knob:
    # two full operation windows plus a teardown reserve. An explicit
    # WEBLLM_BROWSER_OMP_SUPERVISOR_TIMEOUT_MS overrides the derivation.
    worker_ms = env_budget_ms('WEBLLM_BROWSER_OMP_TIMEOUT_MS', 180_000)
    overall_ms = env_budget_ms(
        'WEBLLM_BROWSER_OMP_SUPERVISOR_TIMEOUT_MS', 2 * worker_ms + 300_000)
    return {
        'overall': overall_ms / 1000,
        'overall_ms': overall_ms,
        'term': env_budget_ms('WEBLLM_BROWSER_OMP_SUPERVISOR_TERM_MS', 5_000) / 1000,
        'kill': env_budget_ms('WEBLLM_BROWSER_OMP_SUPERVISOR_KILL_MS', 10_000) / 1000,
        'reap': env_budget_ms('WEBLLM_BROWSER_OMP_SUPERVISOR_REAP_MS', 2_000) / 1000,
    }


def forward(fd, data, deadline):
    # A caller can stop draining either pipe. Never let its backpressure
    # prevent child collection, and restore the inherited file status.
    try:
        blocking = os.get_blocking(fd)
        os.set_blocking(fd, False)
        try:
            pending = memoryview(data)
            while pending:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    return False
                try:
                    sent = os.write(fd, pending)
                except BlockingIOError:
                    select.select([], [fd], [], remaining)
                    continue
                if not sent:
                    return False
                pending = pending[sent:]
            return True
        finally:
            os.set_blocking(fd, blocking)
    except (OSError, ValueError):
        return False


def pump(streams, timeout, failed, deadline=float('inf')):
    if not streams.get_map():
        time.sleep(timeout)
        return
    for key, _ in streams.select(timeout):
        data = os.read(key.fd, 65536)
        if not data:
            streams.unregister(key.fileobj)
            continue
        # Keep draining the worker after a sink fails. A partial report
        # must fail the command even if teardown succeeds.
        limit = min(deadline, time.monotonic() + 0.5)
        if key.data not in failed and not forward(key.data, data, limit):
            failed.add(key.data)


# --- Owned-pid identity ---------------------------------------------------
# Records are {pid, starttime, ppid} with starttime from /proc/<pid>/stat
# field 22, captured while the process is known to be ours. A record is
# signalled only when its current stat still carries the recorded
# starttime (not a reused pid) and a ppid that is either the recorded
# parent or this supervisor (reparenting onto the subreaper after an
# ancestor died). The check fails closed: an unreadable or mismatched
# identity is never signalled and counts as not owned.

def read_proc(pid):
    try:
        text = Path(f'/proc/{pid}/stat').read_text()
    except OSError:
        return None
    close = text.rfind(')')
    if close < 0:
        return None
    rest = text[close + 2:].split(' ')
    try:
        return {'state': rest[0], 'ppid': int(rest[1]),
                'starttime': rest[19]}
    except (IndexError, ValueError):
        return None


def record_status(record):
    row = read_proc(record['pid'])
    if row is None or row['starttime'] != record['starttime']:
        return 'gone'
    return 'zombie' if row['state'] == 'Z' else 'alive'


def signal_record(record, signum):
    row = read_proc(record['pid'])
    if row is None or row['starttime'] != record['starttime'] or row['state'] == 'Z':
        return False
    if row['ppid'] not in (record['ppid'], os.getpid()):
        return False
    try:
        os.kill(record['pid'], signum)
    except (ProcessLookupError, PermissionError):
        return False
    return True


def snapshot_tree(worker_record):
    # The worker (validated against its spawn-time record) plus every
    # direct child of this supervisor -- adopted orphans reparent here
    # as the nearest subreaper, detached session or not -- and their
    # descendants. A child whose starttime predates its parent is a
    # reused pid under a dead parent's number, never a descendant.
    try:
        names = os.listdir('/proc')
    except OSError:
        return []
    table = {}
    for name in names:
        if not name.isdigit():
            continue
        row = read_proc(int(name))
        if row is not None:
            table[int(name)] = row
    me = os.getpid()
    roots = []
    if worker_record is not None:
        row = table.get(worker_record['pid'])
        if row is not None and row['starttime'] == worker_record['starttime'] \
                and row['state'] != 'Z':
            roots.append(worker_record)
    for pid, row in table.items():
        if row['ppid'] == me and not any(r['pid'] == pid for r in roots):
            roots.append({'pid': pid, 'starttime': row['starttime'],
                          'ppid': row['ppid']})
    children = {}
    for pid, row in table.items():
        children.setdefault(row['ppid'], []).append(pid)
    targets = {}

    def walk(record):
        targets[record['pid']] = record
        for pid in children.get(record['pid'], []):
            if pid in targets:
                continue
            row = table[pid]
            if int(row['starttime']) < int(record['starttime']):
                continue
            walk({'pid': pid, 'starttime': row['starttime'],
                  'ppid': row['ppid']})

    for root in roots:
        if root['pid'] not in targets:
            walk(root)
    return list(targets.values())


def reap_any():
    # Only call once the direct worker has been reaped by poll();
    # otherwise waitpid(-1) could reap it and hide its exit status.
    reaped = []
    while True:
        try:
            pid, _ = os.waitpid(-1, os.WNOHANG)
        except ChildProcessError:
            return reaped, True
        if pid == 0:
            return reaped, False
        reaped.append(pid)


def wait_stage(worker, worker_record, streams, failed, targets, seconds,
               state, escalate_on_force):
    deadline = time.monotonic() + seconds
    known = {(r['pid'], r['starttime']): r for r in targets}
    refreshed = time.monotonic()
    while True:
        if worker.poll() is not None:
            reap_any()
        targets = list(known.values())
        if all(record_status(r) != 'alive' for r in targets):
            return targets, True
        if escalate_on_force and state.force_kill:
            return targets, False
        now = time.monotonic()
        if now >= deadline:
            return targets, False
        if now - refreshed >= 0.2:
            # Catch descendants born while their ancestors are dying.
            for record in snapshot_tree(worker_record):
                known[(record['pid'], record['starttime'])] = record
            refreshed = now
        pump(streams, 0.02, failed, deadline)


def terminate_tree(worker, worker_record, streams, failed, limits, state):
    # Bounded SIGTERM, then bounded SIGKILL (twice), of exactly the
    # validated tree. Returns True only when the worker is reaped, no
    # adopted children remain (ECHILD), and every recorded pid is gone.
    def merge(records):
        known = {}
        for record in records:
            known[(record['pid'], record['starttime'])] = record
        return list(known.values())

    targets = merge(snapshot_tree(worker_record))
    if worker.poll() is None and worker_record is not None \
            and record_status(worker_record) == 'alive':
        targets = merge([*targets, worker_record])
    for record in targets:
        signal_record(record, signal.SIGTERM)
    targets, dead = wait_stage(worker, worker_record, streams, failed,
                               targets, limits['term'], state, True)
    if not dead:
        targets = merge([*targets, *snapshot_tree(worker_record)])
        for record in targets:
            if record_status(record) == 'alive':
                signal_record(record, signal.SIGKILL)
        targets, dead = wait_stage(worker, worker_record, streams, failed,
                                   targets, limits['kill'], state, False)
    if not dead:
        targets = merge([*targets, *snapshot_tree(worker_record)])
        for record in targets:
            if record_status(record) == 'alive':
                signal_record(record, signal.SIGKILL)
        targets, dead = wait_stage(worker, worker_record, streams, failed,
                                   targets, limits['kill'], state, False)
    # A zombie is visible in /proc before waitpid can reap it, so keep
    # polling until the worker is actually reaped. Only then is
    # waitpid(-1) safe, and only ECHILD proves that we have neither
    # living nor unreaped children -- which in turn proves no
    # descendant survives anywhere below a child of ours.
    deadline = time.monotonic() + max(limits['reap'], limits['kill'], 1)
    while True:
        if worker.poll() is not None:
            _reaped, echild = reap_any()
            if echild:
                break
        if time.monotonic() >= deadline:
            return False
        pump(streams, 0.02, failed, deadline)
    return all(record_status(r) == 'gone' for r in targets)


def drain_pipes(streams, failed, seconds, state):
    # Chromium can inherit the worker's outputs. It never holds the
    # caller's pipes: on a timeout we close these private pipes without
    # waiting for EOF, but the command has failed closed.
    deadline = time.monotonic() + seconds
    while streams.get_map():
        if time.monotonic() >= deadline:
            return False
        pump(streams, 0.05, failed, deadline)
    return True


def wait_for_tree(worker, worker_record, streams, failed, limits, state,
                  overall_deadline):
    while worker.poll() is None:
        if state.signum:
            proven = terminate_tree(worker, worker_record, streams, failed,
                                    limits, state)
            return 'signal', proven
        if time.monotonic() >= overall_deadline:
            proven = terminate_tree(worker, worker_record, streams, failed,
                                    limits, state)
            return 'deadline', proven
        pump(streams, 0.05, failed, overall_deadline)

    # poll() reaped the direct worker. Give adopted descendants a brief
    # grace to exit on their own; terminate whatever is still here.
    grace = time.monotonic() + limits['reap']
    while True:
        _reaped, echild = reap_any()
        if echild:
            break
        if state.signum:
            proven = terminate_tree(worker, worker_record, streams, failed,
                                    limits, state)
            return 'signal', proven
        if time.monotonic() >= grace:
            proven = terminate_tree(worker, worker_record, streams, failed,
                                    limits, state)
            return ('exit' if proven else 'survivors'), proven
        pump(streams, 0.02, failed, grace)

    if not drain_pipes(streams, failed, limits['reap'], state):
        raise RuntimeError('worker output did not close')
    return 'exit', True


def remove_scratch(scratch, original):
    current = os.lstat(scratch)
    if not stat.S_ISDIR(current.st_mode) or not os.path.samestat(original, current):
        raise RuntimeError('scratch directory identity changed')
    subprocess.run(['/bin/rm', '-rf', '--one-file-system', '--', scratch],
                   check=True, timeout=REMOVE_SECONDS)


def main():
    state = Interrupt()
    try:
        limits = budgets()
    except ValueError as error:
        forward(2, f'Browser OMP probe: {error}'.encode() + bytes([10]),
                time.monotonic() + 0.1)
        return 1
    signal.signal(signal.SIGINT,
                  lambda signum, frame: handler(state, signum, frame))
    signal.signal(signal.SIGTERM,
                  lambda signum, frame: handler(state, signum, frame))

    prctl = ctypes.CDLL(None, use_errno=True).prctl
    prctl.argtypes = [ctypes.c_int] + [ctypes.c_ulong] * 4
    if prctl(PR_SET_CHILD_SUBREAPER, 1, 0, 0, 0) != 0:
        raise OSError(ctypes.get_errno(), 'cannot become a child subreaper')

    scratch = tempfile.mkdtemp(prefix='webllm-omp-probe-', dir=os.path.realpath(tempfile.gettempdir()))
    worker = None
    failed = set()
    try:
        original = os.lstat(scratch)
        if state.signum:
            remove_scratch(scratch, original)
            return 128 + state.signum
        probe = Path(__file__).with_name('probe-browser-omp-worker.mjs')
        # Never accept scratch from the caller. Pass our own private path down
        # for use by the worker; deletion does not read it back from the worker.
        started = time.monotonic()
        worker = subprocess.Popen([sys.argv[1], str(probe), *sys.argv[2:]],
                                  env=dict(os.environ, PROBE_SCRATCH=scratch),
                                  stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        row = read_proc(worker.pid)
        worker_record = None
        if row is not None:
            worker_record = {'pid': worker.pid, 'starttime': row['starttime'],
                             'ppid': row['ppid']}
        with worker.stdout, worker.stderr, selectors.DefaultSelector() as streams:
            streams.register(worker.stdout, selectors.EVENT_READ, 1)
            streams.register(worker.stderr, selectors.EVENT_READ, 2)
            outcome, proven = wait_for_tree(
                worker, worker_record, streams, failed, limits, state,
                started + limits['overall'])
            if proven and outcome in ('deadline', 'signal'):
                proven = drain_pipes(streams, failed, limits['reap'], state)

        if not proven:
            raise RuntimeError('worker descendants still present after exit')
        # Scratch is removed only now: the worker is reaped, ECHILD has
        # proven no descendant survives, and its identity is unchanged.
        remove_scratch(scratch, original)
    except (OSError, RuntimeError, subprocess.SubprocessError) as error:
        message = f'Browser OMP probe: retained scratch at {scratch}: {error}' + chr(10)
        forward(2, message.encode(), time.monotonic() + 0.1)
        return 128 + state.signum if state.signum else 1
    if state.signum:
        forward(2, (f'Browser OMP probe: interrupted by signal {state.signum}; '
                    'worker tree terminated and reaped\n').encode(),
                time.monotonic() + 0.1)
        return 128 + state.signum
    if outcome == 'deadline':
        forward(2, f"Browser OMP probe: worker deadline exceeded after "
                   f"{limits['overall_ms']}ms; scratch removed\n".encode(),
                time.monotonic() + 0.1)
        return 1
    if failed:
        forward(2, b"Browser OMP probe: incomplete output" + bytes([10]), time.monotonic() + 0.1)
        return 1
    return worker.returncode if worker.returncode >= 0 else 128 - worker.returncode


if __name__ == '__main__':
    sys.exit(main())
