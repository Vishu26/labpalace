"""The palace is one SQLite file. This module owns its shape and every write to it.

    wing       a project
    room       one agent session, or one script run on its own
    event      something that happened in a room: a prompt, a remark, a tool call
    decision   a choice that was made, what was turned down, and why
    run        an experiment: its config, its metrics, the points of its curves
"""
from __future__ import annotations

import hashlib
import json
import math
import os
import re
import sqlite3
import tempfile
import time
import uuid
from collections.abc import Mapping, Sequence
from pathlib import Path

KEEP = 24_000  # characters kept per field; anything longer stays in the agent's own transcript

SCHEMA = """
CREATE TABLE IF NOT EXISTS rooms (
  id TEXT PRIMARY KEY, wing TEXT, agent TEXT, model TEXT, title TEXT, cwd TEXT, branch TEXT,
  started REAL, ended REAL, tokens_in INTEGER, tokens_out INTEGER,
  parent TEXT,    -- the room that sent this one off, for subagents
  source TEXT     -- the transcript it was read from
);
CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY, room TEXT, seq INTEGER, ts REAL,
  kind TEXT,      -- prompt, say, think, act
  verb TEXT,      -- for acts: read, search, edit, run, web, agent, ask, plan, tool
  title TEXT, input TEXT, output TEXT, ok INTEGER, seconds REAL
);
CREATE TABLE IF NOT EXISTS decisions (
  id TEXT PRIMARY KEY, wing TEXT, room TEXT, event TEXT, ts REAL,
  question TEXT, chosen TEXT, alternatives TEXT, why TEXT, confidence REAL,
  origin TEXT,    -- reported: the agent logged it. asked: you picked it. plan: a plan. noticed: read from its words
  decider TEXT,   -- the agent, or you
  evidence TEXT, supersedes TEXT, outcome TEXT, outcome_note TEXT
);
CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY, wing TEXT, room TEXT, event TEXT, ts REAL,
  ended REAL,     -- while it runs: when we last heard from it
  name TEXT, kind TEXT, hypothesis TEXT, conclusion TEXT, command TEXT, config TEXT, metrics TEXT,
  status TEXT,    -- running, finished, failed
  origin TEXT,    -- script: logged from code. reported: the agent logged it. noticed: read from a command's output
  cwd TEXT, git TEXT
);
CREATE TABLE IF NOT EXISTS points (
  run TEXT, key TEXT, step REAL, value REAL, PRIMARY KEY (run, key, step)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS sources (path TEXT PRIMARY KEY, stamp TEXT, offset INTEGER, state TEXT);
CREATE INDEX IF NOT EXISTS events_by_room ON events (room, seq);
CREATE INDEX IF NOT EXISTS decisions_by_room ON decisions (room);
CREATE INDEX IF NOT EXISTS runs_by_room ON runs (room);
CREATE VIRTUAL TABLE IF NOT EXISTS search USING fts5 (ref UNINDEXED, kind UNINDEXED, room UNINDEXED, text);
"""


def home() -> Path:
    return Path(os.environ.get("LABPALACE_HOME") or Path.home() / ".labpalace")


def connect(path=None, journal="WAL") -> sqlite3.Connection:
    """Open the palace, building it on first use. Only the current user can read it."""
    path = Path(path) if path else home() / "palace.db"
    if not path.parent.exists():
        path.parent.mkdir(parents=True, mode=0o700)
    if not path.exists():
        os.close(os.open(path, os.O_CREAT | os.O_RDWR, 0o600))
    # Autocommit: callers that write many rows open their own transaction with writing().
    db = sqlite3.connect(str(path), timeout=20, isolation_level=None, check_same_thread=False)
    db.row_factory = sqlite3.Row
    db.execute(f"PRAGMA journal_mode={journal}")
    db.execute("PRAGMA synchronous=NORMAL")
    if not db.execute("SELECT 1 FROM sqlite_master WHERE name='search'").fetchone():
        db.executescript(SCHEMA)
    return db


def _outbox_folder() -> Path:
    own = os.environ.get("LABPALACE_OUTBOX")  # so that a test never touches the real one
    return Path(own) if own else Path(tempfile.gettempdir() if os.name == "nt" else "/tmp") / f"labpalace-{getattr(os, 'getuid', lambda: 0)()}"


def connect_or_outbox() -> sqlite3.Connection:
    """For scripts. Agents often run code in a sandbox that cannot write to your home folder, and a logger must never
    crash the training it logs. So fall back to a small palace in /tmp, which the real one collects later."""
    try:
        db = connect()
        db.execute("BEGIN IMMEDIATE")
        db.execute("ROLLBACK")
        return db
    except (OSError, sqlite3.OperationalError):
        folder = _outbox_folder()
        if folder.is_symlink() or (folder.exists() and not _mine(folder)):
            return connect(Path(tempfile.mkdtemp()) / "lost.db")  # someone else made that folder: keep the script running, but out of there
        return connect(folder / f"{uuid.uuid4().hex[:10]}.db", journal="DELETE")  # one plain file, so its size and date show when it changes


def _mine(folder: Path) -> bool:
    try:
        return not hasattr(os, "getuid") or folder.lstat().st_uid == os.getuid()
    except OSError:
        return False


def outboxes() -> list:
    folder = _outbox_folder()
    return sorted(folder.glob("*.db")) if _mine(folder) and not folder.is_symlink() else []


def merge(db, path) -> dict:
    """Bring another palace into this one: from a training machine, or an outbox. Safe to repeat, and nothing learned here since is lost."""
    counts = {}
    db.execute("ATTACH DATABASE ? AS other", (str(path),))
    try:
        with writing(db):
            for table in ("rooms", "events", "decisions", "runs", "points"):
                cols = [row["name"] for row in db.execute(f"PRAGMA other.table_info({table})")]
                # A room that was only opened never replaces one that was read from a transcript.
                which = "source IS NOT NULL OR id NOT IN (SELECT id FROM main.rooms WHERE source IS NOT NULL)" if table == "rooms" else "true"
                counts[table] = db.execute(f"INSERT INTO main.{table} ({', '.join(cols)}) SELECT {', '.join(cols)} FROM other.{table} WHERE {which} "
                                           + ("ON CONFLICT (run, key, step) DO UPDATE SET value=excluded.value" if table == "points" else _fill(table, cols))).rowcount
            db.execute("INSERT OR REPLACE INTO main.search (rowid, ref, kind, room, text) SELECT rowid, ref, kind, room, text FROM other.search")
    finally:
        db.execute("DETACH DATABASE other")
    return counts


class writing:
    """`with writing(db):` takes the write lock up front, so hooks, scripts and the site can share one file."""

    def __init__(self, db):
        self.db, self.outer = db, db.in_transaction

    def __enter__(self):
        if not self.outer:
            self.db.execute("BEGIN IMMEDIATE")
        return self.db

    def __exit__(self, kind, *_):
        if not self.outer:
            self.db.execute("ROLLBACK" if kind else "COMMIT")


def new_id(prefix: str) -> str:
    return prefix + uuid.uuid4().hex[:10]


def stable_id(prefix: str, *parts) -> str:
    """The same input always gives the same id, so reading a transcript twice never doubles anything."""
    return prefix + hashlib.sha1("\x1f".join(map(str, parts)).encode()).hexdigest()[:10]


# -- keeping secrets out ------------------------------------------------------------------------

_SECRETS = [
    (re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----.*?(?:-----END [A-Z ]*PRIVATE KEY-----|\Z)", re.S), "[private key hidden]"),
    (re.compile(r"\b(?:sk-(?:ant-|proj-|svcacct-)?[\w-]{20,}|gh[pousr]_\w{30,}|github_pat_\w{40,}|glpat-[\w-]{18,}"
                r"|hf_[A-Za-z0-9]{30,}|AKIA[0-9A-Z]{16}|AIza[\w-]{35}|xox[abprs]-[\w-]{10,}|ya29\.[\w-]{20,}"
                r"|eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,})"), "[secret hidden]"),
    (re.compile(r"(://[^\s:/@]+:)[^\s@/]+(?=@)"), r"\1[hidden]"),
    # NAME_TOKEN=value, "password": "value" ... but only when the value looks random, not `max_tokens=4096`
    # Starts at the keyword, never at a run of letters before it: that would be quadratic on base64.
    (re.compile(r"(?i)((?:api[_-]?key|secret|token|passw(?:or)?d|credential)[\w-]{0,40}[\"']?\s{0,4}[=:]\s{0,4}[\"']?)"
                r"(?=[\w\-+/=.]{0,200}\d)(?=[\w\-+/=.]{0,200}[A-Za-z])[\w\-+/=.]{12,}"), r"\1[hidden]"),
    (re.compile(r"(?i)(\bbearer\s+)[\w\-+/=.]{16,}"), r"\1[hidden]"),
]


def clean(text, keep: int = KEEP):
    """Hide credentials, then trim to length and say how much was trimmed."""
    if text is None:
        return None
    text = str(text).replace("\x00", "")
    cut = len(text) - keep
    if cut > 200:
        text = text[: keep * 3 // 4] + f"\n\n[{cut:,} characters trimmed]\n\n" + text[-keep // 4 :]
    for pattern, hidden in _SECRETS:
        text = pattern.sub(hidden, text)
    return text


# -- writing ------------------------------------------------------------------------------------


def _simple(v, depth: int = 6):
    """Settings and results can hold anything. Keep what JSON and a page can show, so that no odd value ever stops either."""
    if hasattr(v, "item") and getattr(v, "ndim", 1) == 0:  # a number from numpy or torch
        v = v.item()
    if isinstance(v, Mapping) and depth:
        return {str(k): _simple(x, depth - 1) for k, x in v.items()}
    if isinstance(v, Sequence) and not isinstance(v, (str, bytes)) and depth:
        return [_simple(x, depth - 1) for x in list(v)[:100]] + ([f"and {len(v) - 100:,} more"] if len(v) > 100 else [])
    if v is None or isinstance(v, (bool, int)) or isinstance(v, float) and math.isfinite(v):
        return v
    return clean(v, 4000)  # also "nan" and "inf", which JSON has no number for


def _value(v):
    if isinstance(v, (dict, list, tuple)):
        text = json.dumps(_simple(v), ensure_ascii=False)
        return clean(text, len(text))  # again, now that a value stands next to its name
    return clean(v) if isinstance(v, str) else v


def _fill(table: str, cols) -> str:
    return "ON CONFLICT (id) DO UPDATE SET " + ", ".join(f"{c}=COALESCE(excluded.{c}, {table}.{c})" for c in cols if c != "id")


def put(db, table: str, row: dict) -> None:
    """Insert, or fill in an existing row. A None never erases something already known."""
    row = {k: _value(v) for k, v in row.items()}
    db.execute(f"INSERT INTO {table} ({', '.join(row)}) VALUES ({', '.join('?' * len(row))}) {_fill(table, row)}", list(row.values()))


def open_room(db, id: str, **about) -> None:
    """Give a session its place before its transcript is read, or when it never will be. The transcript replaces all of this."""
    now, old = time.time(), db.execute("SELECT source FROM rooms WHERE id=?", (id,)).fetchone()
    if not old:
        put(db, "rooms", {"id": id, "started": now, "ended": now, **about})
    elif not old["source"]:  # it lasts until we last heard from it
        put(db, "rooms", {"id": id, "ended": now})


def index(db, ref: str, kind: str, room, *text) -> None:
    body = "\n".join(clean(t, 4000) for t in text if t)
    if body.strip():
        rowid = int(hashlib.sha1(ref.encode()).hexdigest()[:15], 16)
        db.execute("INSERT OR REPLACE INTO search (rowid, ref, kind, room, text) VALUES (?,?,?,?,?)",
                   (rowid, ref, kind, room, body))


def put_decision(db, **d) -> str:
    d.setdefault("id", new_id("d"))
    d.setdefault("ts", time.time())
    alternatives = [str(a) for a in d.get("alternatives") or [] if str(a).strip()]
    d["alternatives"] = alternatives or None
    put(db, "decisions", d)
    if d.get("supersedes"):
        db.execute("UPDATE decisions SET outcome='reversed', outcome_note=COALESCE(outcome_note, ?) WHERE id=?",
                   (clean(f"Replaced by: {d.get('chosen')}"), d["supersedes"]))
    index(db, d["id"], "decision", d.get("room"), d.get("question"), d.get("chosen"), d.get("why"), " / ".join(alternatives))
    return d["id"]


def put_run(db, points=None, **r) -> str:
    """Create or update a run. New config and metrics are merged into what is already there."""
    r.setdefault("id", new_id("r"))
    old = db.execute("SELECT config, metrics, name, hypothesis, conclusion, command, room FROM runs WHERE id=?", (r["id"],)).fetchone()
    for field in ("config", "metrics"):
        if r.get(field) and old and old[field]:
            r[field] = {**json.loads(old[field]), **r[field]}
    if not old:
        r.setdefault("ts", time.time())
    put(db, "runs", r)
    put_points(db, r["id"], points or [])
    said = {**(dict(old) if old else {}), **{k: v for k, v in r.items() if v}}
    index(db, r["id"], "run", said.get("room"), said.get("name"), said.get("hypothesis"), said.get("conclusion"), said.get("command"))
    return r["id"]


def state_of(run) -> str:
    """A script that was killed never says so. After three silent hours, stop calling it running."""
    silent = run["status"] == "running" and time.time() - (run["ended"] or run["ts"] or 0) > 3 * 3600
    return "unfinished" if silent else run["status"]


def put_points(db, run: str, points) -> None:
    """points: iterable of (key, step, value). A curve leaves out what cannot be drawn, such as a loss of nan."""
    db.executemany("INSERT OR REPLACE INTO points (run, key, step, value) VALUES (?,?,?,?)",
                   [(run, k, float(s), float(v)) for k, s, v in points if math.isfinite(v)])


# -- which project is this? ---------------------------------------------------------------------


# Folders people keep projects in. Never projects themselves, even when someone ran `git init` there.
_SHELVES = {"documents", "desktop", "downloads", "projects", "developer", "dev", "code", "src", "repos", "github", "git", "work", "chatgpt", "codex", "claude"}


def wing_for(path) -> str | None:
    """Name the project a folder belongs to: its git repository, else the folder itself. None if it is not in a project."""
    if not path:
        return None
    path, user = Path(str(path)), Path.home()
    below = path.relative_to(user).parts if user in path.parents else ()
    if path in (user, *user.parents) or (below and below[0].startswith(".")):
        return None
    if re.search(r"/Codex/\d{4}-\d\d-\d\d", str(path)):
        return "Codex chats"  # Codex makes a dated folder for each chat that has no project
    worktree = re.search(r"/([^/]+)/\.(?:claude|codex)/worktrees/", f"{path}/")
    if worktree:
        return worktree.group(1)
    for folder in (path, *path.parents):
        if folder in (user, folder.parent) or (folder.name.lower() in _SHELVES and user in folder.parents):
            break
        git = folder / ".git"
        try:
            if git.is_dir():
                return folder.name
            if git.is_file():  # a worktree kept elsewhere points back at its repository
                found = re.search(r"gitdir: (.+?)/\.git/worktrees/", git.read_text())
                return Path(found.group(1)).name if found else folder.name
        except OSError:
            break
    return None if path.name.lower() in _SHELVES else path.name or None
