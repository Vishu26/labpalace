"""Read new material from every agent's transcripts into the palace.

This is the only way sessions get in. Hooks, the site and `labpalace mine` all call mine(), so live capture
and importing years of history are the same code, and running it twice never doubles anything.
"""
from __future__ import annotations

import io
import json
import os
import shutil
import sqlite3
import subprocess
from itertools import islice
from pathlib import Path

from . import store
from .readers import chatgpt, claude, gemini
from .store import writing

READERS = {"claude": claude, "chatgpt": chatgpt, "gemini": gemini}
BATCH = 1500  # lines per transaction, so a long import never blocks a running agent for more than a moment


def mine(db, only=None, path=None, progress=None) -> dict:
    """Returns {"read": transcripts with something new, "locked": transcripts we could not decompress}."""
    counts = {"read": _collect_outboxes(db), "locked": 0}  # first, so that a command in a transcript finds the run it logged
    for name, reader in READERS.items():
        if only and name != only:
            continue
        for source in [Path(path)] if path else _newest_first(reader.sources()):
            try:
                stat = source.stat()
            except OSError:
                continue
            stamp = f"{stat.st_size}:{stat.st_mtime_ns}"
            known = db.execute("SELECT stamp FROM sources WHERE path=?", (str(source),)).fetchone()
            if known and known["stamp"] == stamp:
                continue
            if progress:
                progress(name, source)
            try:
                if hasattr(reader, "whole") and reader.whole(source):
                    with writing(db):
                        reader.read_all(db, source)
                        _remember(db, source, stamp, 0, {})
                else:
                    _follow(db, reader, source, stamp)
                counts["read"] += 1
            except _Locked:
                counts["locked"] += 1
            except OSError:
                continue
    return counts


def _collect_outboxes(db) -> int:
    """Bring in runs from scripts that were not allowed to write to the palace (see store.connect_or_outbox)."""
    found = 0
    for box in store.outboxes():
        try:
            stamp = f"{box.stat().st_size}:{box.stat().st_mtime_ns}"
            known = db.execute("SELECT stamp FROM sources WHERE path=?", (str(box),)).fetchone()
            if not known or known["stamp"] != stamp:
                store.merge(db, box)
                _remember(db, box, stamp, 0, {})
                found += 1
        except (OSError, sqlite3.Error):  # its script is just starting, or was cut off, or the file was tidied away: the rest can still be read
            continue
    return found


def _newest_first(paths):
    def modified(path):
        try:
            return path.stat().st_mtime
        except OSError:
            return 0
    return sorted(paths, key=modified, reverse=True)


def _remember(db, path, stamp, offset, state) -> None:
    db.execute("INSERT OR REPLACE INTO sources (path, stamp, offset, state) VALUES (?,?,?,?)", (str(path), stamp, offset, json.dumps(state)))


def _follow(db, reader, path: Path, stamp: str) -> None:
    """Read a JSONL transcript from where we last stopped."""
    packed = path.suffix == ".zst"
    size = path.stat().st_size
    wants = getattr(reader, "wants", None)
    with (_unpack(path) if packed else open(path, "rb")) as lines:
        state, done = {}, False
        while not done:
            with writing(db):
                if not packed:
                    # Look again inside the transaction: another process may have read further since.
                    row = db.execute("SELECT offset, state FROM sources WHERE path=?", (str(path),)).fetchone()
                    offset, state = (row["offset"], json.loads(row["state"])) if row and row["offset"] <= size else (0, {})
                    lines.seek(offset)
                room = reader.open_room(db, path, state)
                batch = list(islice(lines, BATCH))
                done = len(batch) < BATCH
                if batch and not batch[-1].endswith(b"\n") and not packed:
                    batch.pop()  # still being written; it will be whole next time
                for line in batch:
                    if wants and not wants(line):
                        continue
                    try:
                        record = json.loads(line)
                    except ValueError:
                        continue
                    if isinstance(record, dict):
                        reader.read(room, record)
                room.close()
                if packed:
                    if done:
                        _remember(db, path, stamp, 0, {})
                else:
                    _remember(db, path, stamp if done else "", offset + sum(map(len, batch)), room.state)


class _Locked(Exception):
    """A compressed transcript, and nothing here that can open it."""


def _unpack(path: Path):
    """Codex compresses old sessions with zstd. Python only reads that by itself from 3.14, so try what is around."""
    try:
        from compression import zstd  # Python 3.14+
        return zstd.open(path, "rb")
    except ImportError:
        pass
    try:
        import zstandard
        return io.BufferedReader(zstandard.ZstdDecompressor().stream_reader(open(path, "rb"), closefd=True))
    except ImportError:
        pass
    tool = shutil.which("zstd") or next((p for p in ("/opt/homebrew/bin/zstd", "/usr/local/bin/zstd") if os.access(p, os.X_OK)), None)
    if not tool:
        raise _Locked(path)
    return io.BytesIO(subprocess.run([tool, "-dcq", str(path)], stdout=subprocess.PIPE, check=True).stdout)
