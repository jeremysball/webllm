"""Own probe scratch until Linux proves the worker's entire tree has exited."""

import ctypes
import os
from pathlib import Path
import select
import selectors
import stat
import subprocess
import sys
import tempfile
import time

PR_SET_CHILD_SUBREAPER = 36
REAP_SECONDS = 2
REMOVE_SECONDS = 15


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


def wait_for_tree(worker, streams, failed):
    deadline = float('inf')
    while worker.poll() is None:
        pump(streams, 0.05, failed, deadline)

    # poll() reaped the direct worker. Any living orphan (including a new
    # session) is now ours or below another child of ours. Only ECHILD proves
    # that we have neither living nor unreaped children.
    deadline = time.monotonic() + REAP_SECONDS
    while time.monotonic() < deadline:
        try:
            pid, _ = os.waitpid(-1, os.WNOHANG)
        except ChildProcessError:
            break
        if pid == 0:
            pump(streams, 0.05, failed, deadline)
    else:
        raise RuntimeError('worker descendants still present after exit')

    # Chromium can inherit the worker's outputs. It never holds the caller's
    # pipes: on a timeout we close these private pipes without waiting for EOF.
    deadline = time.monotonic() + REAP_SECONDS
    while streams.get_map():
        if time.monotonic() >= deadline:
            raise RuntimeError('worker output did not close')
        pump(streams, 0.05, failed, deadline)


def main():
    prctl = ctypes.CDLL(None, use_errno=True).prctl
    prctl.argtypes = [ctypes.c_int] + [ctypes.c_ulong] * 4
    if prctl(PR_SET_CHILD_SUBREAPER, 1, 0, 0, 0) != 0:
        raise OSError(ctypes.get_errno(), 'cannot become a child subreaper')

    scratch = tempfile.mkdtemp(prefix='webllm-omp-probe-', dir=os.path.realpath(tempfile.gettempdir()))
    try:
        original = os.lstat(scratch)
        probe = Path(__file__).with_name('probe-browser-omp-worker.mjs')
        # Never accept scratch from the caller. Pass our own private path down
        # for use by the worker; deletion does not read it back from the worker.
        worker = subprocess.Popen([sys.argv[1], str(probe), *sys.argv[2:]],
                                  env=dict(os.environ, PROBE_SCRATCH=scratch),
                                  stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        with worker.stdout, worker.stderr, selectors.DefaultSelector() as streams:
            streams.register(worker.stdout, selectors.EVENT_READ, 1)
            streams.register(worker.stderr, selectors.EVENT_READ, 2)
            failed = set()
            wait_for_tree(worker, streams, failed)

        current = os.lstat(scratch)
        if not stat.S_ISDIR(current.st_mode) or not os.path.samestat(original, current):
            raise RuntimeError('scratch directory identity changed')
        subprocess.run(['/bin/rm', '-rf', '--one-file-system', '--', scratch],
                       check=True, timeout=REMOVE_SECONDS)
    except (OSError, RuntimeError, subprocess.SubprocessError) as error:
        message = f'Browser OMP probe: retained scratch at {scratch}: {error}' + chr(10)
        forward(2, message.encode(), time.monotonic() + 0.1)
        return 1
    if failed:
        forward(2, b"Browser OMP probe: incomplete output" + bytes([10]), time.monotonic() + 0.1)
        return 1
    return worker.returncode if worker.returncode >= 0 else 128 - worker.returncode


if __name__ == '__main__':
    sys.exit(main())
