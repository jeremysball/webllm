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


def direct_children():
    # Pids of this process's unreaped direct children, from the kernel's
    # own listing for our main thread -- no scan of other processes'
    # /proc entries. A listed pid remains our child until we reap it,
    # so it cannot be reused between identification and kill as long as
    # nothing reaps in between. None means identification failed.
    try:
        text = Path(f'/proc/self/task/{os.getpid()}/children').read_text()
    except OSError:
        return None
    try:
        return [int(pid) for pid in text.split()]
    except ValueError:
        return None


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


def terminate_tree(worker, streams, failed, limits, state):
    # Bounded rounds over the CURRENT direct children only: the worker
    # first, then whatever it orphans onto this subreaper -- including
    # detached descendants spawned while a dying parent handles
    # SIGTERM, which appear here as soon as their parent exits. Each
    # round identifies direct children and signals them before any
    # reaping; reaping happens only in the wait tick after the kills,
    # and the next round re-identifies from scratch. SIGTERM runs for
    # the term budget, then SIGKILL for two kill budgets (a second
    # supervisor signal jumps straight to SIGKILL). Returns True only
    # when the worker is reaped and ECHILD proves no child remains;
    # anything still unproven at budget expiry fails closed.
    term_deadline = time.monotonic() + limits['term']
    kill_deadline = None
    kill_rounds = 0
    while True:
        children = direct_children()
        if children is None:
            return False
        if not children and worker.poll() is not None:
            _reaped, echild = reap_any()
            if echild:
                return True
            continue
        now = time.monotonic()
        if kill_deadline is None and (state.force_kill or now >= term_deadline):
            kill_deadline = now + limits['kill']
            kill_rounds = 0
        elif kill_deadline is not None and now >= kill_deadline:
            if kill_rounds:
                return False
            kill_rounds = 1
            kill_deadline = now + limits['kill']
        signum = signal.SIGTERM if kill_deadline is None else signal.SIGKILL
        for pid in children:
            try:
                os.kill(pid, signum)
            except ProcessLookupError:
                pass
            except PermissionError:
                pass
        # Reap only now, after this round's kills: the next round
        # re-identifies direct children before signalling again.
        if worker.poll() is not None:
            reap_any()
        pump(streams, 0.02, failed, kill_deadline or term_deadline)


def drain_pipes(streams, failed, seconds):
    # Chromium can inherit the worker's outputs. It never holds the
    # caller's pipes: on a timeout we close these private pipes without
    # waiting for EOF, but the command has failed closed.
    deadline = time.monotonic() + seconds
    while streams.get_map():
        if time.monotonic() >= deadline:
            return False
        pump(streams, 0.05, failed, deadline)
    return True


def wait_for_tree(worker, streams, failed, limits, state, overall_deadline):
    while worker.poll() is None:
        if state.signum:
            proven = terminate_tree(worker, streams, failed, limits, state)
            return 'signal', proven
        if time.monotonic() >= overall_deadline:
            proven = terminate_tree(worker, streams, failed, limits, state)
            return 'deadline', proven
        # The worker may be waiting for an orphan's PID to disappear.
        # Leave its own exit status exclusively to Popen.poll().
        for pid in direct_children() or ():
            if pid != worker.pid:
                os.waitpid(pid, os.WNOHANG)
        pump(streams, 0.05, failed, overall_deadline)

    # poll() reaped the direct worker. Give adopted descendants a brief
    # grace to exit on their own; terminate whatever is still here.
    # Only ECHILD proves there are neither living nor unreaped adopted
    # children, hence no surviving descendant anywhere below them.
    grace = time.monotonic() + limits['reap']
    while True:
        _reaped, echild = reap_any()
        children = direct_children()
        if children is not None and not children and echild:
            break
        if state.signum:
            proven = terminate_tree(worker, streams, failed, limits, state)
            return 'signal', proven
        if children is None or time.monotonic() >= grace:
            proven = terminate_tree(worker, streams, failed, limits, state)
            return ('exit' if proven else 'survivors'), proven
        pump(streams, 0.02, failed, grace)

    if not drain_pipes(streams, failed, limits['reap']):
        raise RuntimeError('worker output did not close')
    return 'exit', True


def remove_scratch(scratch, scratch_fd):
    # Some filesystems reuse inode numbers even with the deleted directory
    # open. Check the live descriptor's link count as well as dev/ino.
    original = os.fstat(scratch_fd)
    current = os.lstat(scratch)
    if (not original.st_nlink or not stat.S_ISDIR(current.st_mode)
            or not os.path.samestat(original, current)):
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
    scratch_fd = None
    failed = set()
    try:
        scratch_fd = os.open(scratch, os.O_DIRECTORY | os.O_NOFOLLOW)
        if state.signum:
            remove_scratch(scratch, scratch_fd)
            return 128 + state.signum
        probe = Path(__file__).with_name('probe-browser-omp-worker.mjs')
        # Never accept scratch from the caller. Pass our own private path down
        # for use by the worker; deletion does not read it back from the worker.
        started = time.monotonic()
        worker = subprocess.Popen([sys.argv[1], str(probe), *sys.argv[2:]],
                                  env=dict(os.environ, PROBE_SCRATCH=scratch),
                                  stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        with worker.stdout, worker.stderr, selectors.DefaultSelector() as streams:
            streams.register(worker.stdout, selectors.EVENT_READ, 1)
            streams.register(worker.stderr, selectors.EVENT_READ, 2)
            outcome, proven = wait_for_tree(
                worker, streams, failed, limits, state,
                started + limits['overall'])
            if proven and outcome in ('deadline', 'signal'):
                proven = drain_pipes(streams, failed, limits['reap'])

        if not proven:
            raise RuntimeError('worker descendants still present after exit')
        # Scratch is removed only now: the worker is reaped, ECHILD has
        # proven no descendant survives, and its identity is unchanged.
        remove_scratch(scratch, scratch_fd)
    except (OSError, RuntimeError, subprocess.SubprocessError) as error:
        message = f'Browser OMP probe: retained scratch at {scratch}: {error}' + chr(10)
        forward(2, message.encode(), time.monotonic() + 0.1)
        return 128 + state.signum if state.signum else 1
    finally:
        if scratch_fd is not None:
            os.close(scratch_fd)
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
