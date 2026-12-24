"""The site: a small JSON API over the palace, plus the static pages in web/.

It holds transcripts of everything your agents did, so it only listens on this machine, needs the key in the
link the first time, and never loads anything from the internet.
"""
from __future__ import annotations

import json
import mimetypes
import re
import secrets
import threading
import time
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from socketserver import TCPServer
from urllib.parse import parse_qs, unquote, urlparse

from . import store
from .mine import mine

WEB = Path(__file__).with_name("web")
LIVE = 180  # seconds since the last event for a room to count as in use
HEADERS = {
    "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "Cache-Control": "no-cache"}


def _rows(db, sql, *args) -> list:
    out = []
    for row in db.execute(sql, args):
        row = dict(zip(row.keys(), row))  # of two columns with one name, keep the last
        for field in ("alternatives", "evidence", "config", "metrics"):
            if field in row:
                row[field] = json.loads(row[field]) if row[field] else None
        out.append(row)
    return out


# A room is worth showing once someone asked for something in it, or something was logged.
_ROOMS = """
WITH chosen AS (SELECT COALESCE(o.parent, o.id) AS room, COUNT(*) AS n FROM decisions d JOIN rooms o ON o.id = d.room GROUP BY 1),
     tried AS (SELECT COALESCE(o.parent, o.id) AS room, COUNT(*) AS n FROM runs x JOIN rooms o ON o.id = x.room GROUP BY 1)
SELECT r.id, r.wing, r.agent, r.model, r.title, r.started, r.ended, r.branch, COALESCE(chosen.n, 0) AS decisions, COALESCE(tried.n, 0) AS runs,
       (SELECT COUNT(*) FROM events e WHERE e.room = r.id) AS events
FROM rooms r LEFT JOIN chosen ON chosen.room = r.id LEFT JOIN tried ON tried.room = r.id WHERE r.parent IS NULL
"""
# What a helper did belongs to the session that sent it off.
_DECISIONS = "SELECT d.*, r.title AS room_title, r.agent, COALESCE(r.parent, d.room) AS room FROM decisions d LEFT JOIN rooms r ON r.id = d.room"
_RUNS = "SELECT x.*, r.title AS room_title, r.agent, COALESCE(r.parent, x.room) AS room FROM runs x LEFT JOIN rooms r ON r.id = x.room"


def _runs(db, rest, *args) -> list:
    return [{**run, "status": store.state_of(run)} for run in _rows(db, _RUNS + rest, *args)]


def palace(db) -> dict:
    now, wings = time.time(), {}
    for room in _rows(db, _ROOMS + " ORDER BY r.started"):
        if room["events"] > 3 or room["decisions"] or room["runs"]:
            room["live"] = bool(room["ended"] and now - room["ended"] < LIVE)
            wings.setdefault(room["wing"] or "Home", []).append(room)
    return {"wings": [{"name": name, "rooms": rooms} for name, rooms in wings.items()], "sample": (store.home() / "sample").exists(),
            "decisions": _rows(db, _DECISIONS + " ORDER BY d.ts DESC LIMIT 12"), "runs": _with_sparks(db, _runs(db, " ORDER BY x.ts DESC LIMIT 8"))}


# A session can be picked up again days later. Each stretch without a long silence is a sitting, and gets its own place in time.
SILENCE = 2 * 3600
_SEEN = """
SELECT COALESCE(r.parent, r.id), e.ts, e.ts + COALESCE(e.seconds, 0) FROM rooms r JOIN events e ON e.room = r.id WHERE e.ts IS NOT NULL
UNION ALL SELECT COALESCE(r.parent, r.id), d.ts, d.ts FROM decisions d JOIN rooms r ON r.id = d.room WHERE d.ts IS NOT NULL
UNION ALL SELECT COALESCE(r.parent, r.id), x.ts, MAX(x.ts, COALESCE(x.ended, x.ts)) FROM runs x JOIN rooms r ON r.id = x.room WHERE x.ts IS NOT NULL
UNION ALL SELECT id, started, started FROM rooms WHERE parent IS NULL AND started IS NOT NULL
"""


def _sittings(db) -> list:
    """[room, started, ended] of every sitting, oldest first."""
    seen, out = {}, []
    for room, start, end in db.execute(_SEEN):
        seen.setdefault(room, []).append((start, end))
    for room, moments in seen.items():
        moments.sort()
        first = len(out)
        for start, end in moments:
            if len(out) == first or start - out[-1][2] > SILENCE:
                out.append([room, start, end])
            elif end > out[-1][2]:
                out[-1][2] = end
    return sorted(out, key=lambda sitting: sitting[1])


def timeline(db) -> dict:
    """Every sitting with what was decided and tried in it, oldest first."""
    now, rooms, sittings, metrics = time.time(), {}, [], {}
    for room in _rows(db, _ROOMS):
        if room["events"] > 3 or room["decisions"] or room["runs"]:
            rooms[room["id"]] = room, []
    for id, started, ended in _sittings(db):
        if id in rooms:
            room, parts = rooms[id]
            parts.append({"key": f"{id}:{len(parts)}", "id": id, "wing": room["wing"] or "Home", "agent": room["agent"], "title": room["title"],
                          "started": started, "ended": ended, "live": now - ended < LIVE, "decisions": [], "runs": []})
            sittings.append(parts[-1])

    def put(kind, row, fields):
        parts = rooms.get(row["room"], (None, []))[1]
        if parts:
            part = next((p for p in reversed(parts) if p["started"] <= (row["ts"] or 0)), parts[0])
            part[kind].append({k: row[k] for k in fields})

    for d in _rows(db, _DECISIONS + " ORDER BY d.ts"):
        put("decisions", d, ("id", "ts", "question", "chosen", "alternatives", "why", "origin", "outcome", "outcome_note"))
    for run in _runs(db, " ORDER BY x.ts"):
        metrics.setdefault(run["wing"] or "Home", set()).update(run["metrics"] or {})
        run["headline"] = headline(list(run["metrics"] or {}))
        put("runs", run, ("id", "ts", "ended", "name", "kind", "status", "metrics", "headline", "hypothesis", "conclusion"))
    return {"sittings": sittings, "metrics": {wing: headline(sorted(keys)) for wing, keys in metrics.items()}, "sample": (store.home() / "sample").exists()}


def room(db, id) -> dict | None:
    found = _rows(db, "SELECT * FROM rooms WHERE id=?", id)
    if not found:
        return None
    helpers = _rows(db, "SELECT id, title, model, started, ended FROM rooms WHERE parent=? ORDER BY started", id)
    ids = [id, *(h["id"] for h in helpers)]
    marks = ",".join("?" * len(ids))
    wing = _rows(db, "SELECT id, title, agent FROM rooms WHERE wing=? AND parent IS NULL AND started IS NOT NULL ORDER BY started", found[0]["wing"])
    at = next((i for i, r in enumerate(wing) if r["id"] == id), None)
    return {"room": found[0], "helpers": helpers,
            "before": wing[at - 1] if at else None, "after": wing[at + 1] if at is not None and at + 1 < len(wing) else None,
            # Tool input and output load when opened. What was said is short enough to send now.
            "events": _rows(db, "SELECT id, seq, ts, kind, verb, title, ok, seconds, CASE WHEN kind='act' THEN NULL ELSE substr(input, 1, 6000) END AS text FROM events WHERE room=? ORDER BY seq", id),
            "decisions": _rows(db, _DECISIONS + f" WHERE d.room IN ({marks}) ORDER BY d.ts", *ids),
            "runs": _with_sparks(db, _runs(db, f" WHERE x.room IN ({marks}) ORDER BY x.ts", *ids))}


def _drawn(db, run) -> list:
    """The metrics of a run that have enough points to draw."""
    return [r["key"] for r in db.execute("SELECT key FROM points WHERE run=? GROUP BY key HAVING COUNT(*) > 1", (run,))]


def sparks(db, ids) -> dict:
    """One small curve for each run named, of its headline metric."""
    return {id: curve(db, id, headline(keys), 60) for id in ids[:80] for keys in [_drawn(db, id)] if keys}


def _with_sparks(db, runs) -> list:
    """Attach one small curve to each run, for drawing it in a frame: its headline metric."""
    for run in runs:
        keys = _drawn(db, run["id"])
        run["headline"] = headline(keys or list(run["metrics"] or {}))
        run["spark"] = curve(db, run["id"], run["headline"], 60) if keys else None
    return runs


def headline(keys) -> str | None:
    """The metric a person would quote. Held-out beats training, a score beats a loss."""
    def rank(key):
        k = key.lower()
        return ((0 if re.search(r"val|test|eval|dev|holdout", k) else 1 if not k.startswith("train") else 2),
                (1 if re.search(r"loss|err|nll", k) else 0 if re.search(r"map|acc|f1|iou|auc|score|r2|dice|psnr|ndcg|rmse|mae|wape|reward|passed", k) else 2), len(k))
    return min(keys, key=rank) if keys else None


def curve(db, run, key, most=300) -> list:
    points = [(r["step"], r["value"]) for r in db.execute("SELECT step, value FROM points WHERE run=? AND key=? ORDER BY step", (run, key))]
    if len(points) <= most:
        return points
    # Keep the lowest and highest of each bucket, so thinning a curve never hides a spike.
    size, kept = len(points) / (most / 2), []
    for i in range(most // 2):
        bucket = points[int(i * size): int((i + 1) * size)]
        kept += sorted({min(bucket, key=lambda p: p[1]), max(bucket, key=lambda p: p[1])}) if bucket else []
    return kept + ([points[-1]] if kept[-1] != points[-1] else [])


def runs(db, wing=None) -> dict:
    found = _runs(db, (" WHERE x.wing=?" if wing else "") + " ORDER BY x.ts DESC", *([wing] if wing else []))
    keys = {}
    for r in db.execute("SELECT run, key FROM points GROUP BY run, key HAVING COUNT(*) > 1"):
        keys.setdefault(r["run"], []).append(r["key"])
    for run in found:
        run["curves"] = keys.get(run["id"], [])
    if wing:
        _with_sparks(db, found)
    counts = _rows(db, "SELECT wing AS name, COUNT(*) AS runs FROM runs GROUP BY wing ORDER BY runs DESC")
    return {"runs": found, "wings": counts, "headline": headline(sorted({k for r in found for k in (r["curves"] or r["metrics"] or {})}))}


def run(db, id) -> dict | None:
    found = _runs(db, " WHERE x.id=?", id)
    if not found:
        return None
    keys = [r["key"] for r in db.execute("SELECT key FROM points WHERE run=? GROUP BY key HAVING COUNT(*) > 1 ORDER BY key", (id,))]
    return {"run": found[0], "curves": {k: curve(db, id, k) for k in keys},
            "decisions": _rows(db, _DECISIONS + " WHERE d.evidence LIKE ? ORDER BY d.ts", f'%"{id}"%')}


def curves(db, key, ids) -> dict:
    return {id: curve(db, id, key) for id in ids[:60]}


def search(db, query) -> list:
    words = re.findall(r"\w+", query)
    if not words:
        return []
    return _rows(db, "SELECT s.ref, s.kind, COALESCE(r.parent, s.room) AS room, r.title, r.wing, r.agent, "
                     "snippet(search, 3, char(2), char(3), '…', 18) AS text FROM search s LEFT JOIN rooms r ON r.id = s.room "
                     "WHERE search MATCH ? AND s.ref NOT IN (SELECT event FROM runs WHERE event IS NOT NULL UNION SELECT event FROM decisions WHERE event IS NOT NULL) ORDER BY CASE s.kind WHEN 'decision' THEN 0 WHEN 'run' THEN 0 ELSE 1 END, rank LIMIT 40",
                 " ".join(f'"{w}"*' for w in words))


class Watcher(threading.Thread):
    """While someone is looking at the site, keep reading new transcripts and tell the page when anything changes."""

    def __init__(self, follow: bool):
        super().__init__(daemon=True)
        self.follow, self.viewers, self.version = follow, 0, 0

    def _look(self, db) -> tuple:
        return tuple(db.execute("SELECT (SELECT COUNT(*) FROM events), (SELECT MAX(ts) FROM events), (SELECT COUNT(*) FROM decisions), "
                                "(SELECT COUNT(outcome) FROM decisions), (SELECT COUNT(*) FROM runs), (SELECT TOTAL(ended) FROM runs), (SELECT COUNT(*) FROM points)").fetchone())

    def run(self):
        db = store.connect()
        seen = self._look(db)
        while True:
            if self.viewers:
                if self.follow:
                    try:
                        mine(db)
                    except Exception as error:  # one unreadable transcript must not stop the rest
                        print(f"  could not read a transcript: {type(error).__name__}: {error}")
                now = self._look(db)
                if now != seen:
                    self.version, seen = self.version + 1, now
            time.sleep(1.5)


def serve(port: int = 4177, follow: bool = True):
    """Returns (server, link). The caller runs server.serve_forever()."""
    keyfile = store.home() / "key"
    if not keyfile.exists():
        keyfile.write_text(secrets.token_urlsafe(18))
        keyfile.chmod(0o600)
    key, watcher, local = keyfile.read_text().strip(), Watcher(follow), threading.local()
    answers, one_at_a_time = {}, threading.Lock()

    def kept(name, work) -> bytes:
        """Work an answer out once, and give the same one until something is written to the palace (or a minute passes, as what is in use now goes by the clock)."""
        files = [store.home() / "palace.db", store.home() / "palace.db-wal"]
        with one_at_a_time:
            stamp = (time.time() // 60, *((f.stat().st_mtime_ns, f.stat().st_size) for f in files if f.exists()))
            if answers.get(name, (None,))[0] != stamp:
                answers[name] = stamp, json.dumps(work(), ensure_ascii=False).encode()
            return answers[name][1]

    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, *_):
            pass

        def reply(self, body, kind="application/json; charset=utf-8", status=200, **headers):
            body = body if isinstance(body, bytes) else json.dumps(body, ensure_ascii=False).encode()
            self.send_response(status)
            for name, value in {**HEADERS, "Content-Type": kind, "Content-Length": str(len(body)), **headers}.items():
                self.send_header(name.replace("_", "-"), value)
            self.end_headers()
            self.wfile.write(body)

        def let_in(self, url) -> bool:
            # The Host check stops a web page from reaching this server under a name of its own.
            host = (self.headers.get("Host") or "").rsplit(":", 1)[0]
            cookie = SimpleCookie(self.headers.get("Cookie") or "").get(f"palace{self.server.server_port}")
            given = parse_qs(url.query).get("key", [""])[0]
            if host not in ("127.0.0.1", "localhost"):
                self.reply(b"Wrong address.", "text/plain", 403)
            elif cookie and secrets.compare_digest(cookie.value, key):
                return True
            elif secrets.compare_digest(given, key):
                self.reply(b"", "text/plain", 303, Location="/", Set_Cookie=f"palace{self.server.server_port}={key}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Strict")
            else:
                self.reply("Run `labpalace` in a terminal and open the link it prints.".encode(), "text/plain; charset=utf-8", 403)
            return False

        def do_GET(self):
            url = urlparse(self.path)
            if not self.let_in(url):
                return
            if url.path == "/api/live":
                return self.live()
            if not url.path.startswith("/api/"):
                return self.page(url.path)
            if not hasattr(local, "db"):
                local.db = store.connect()
            db, (name, _, id), q = local.db, unquote(url.path[5:]).partition("/"), {k: v[0] for k, v in parse_qs(url.query).items()}
            found = {"palace": lambda: kept("palace", lambda: palace(db)), "timeline": lambda: kept("timeline", lambda: timeline(db)), "sparks": lambda: sparks(db, q.get("ids", "").split(",")), "room": lambda: room(db, id), "run": lambda: run(db, id), "runs": lambda: runs(db, q.get("wing")),
                     "curves": lambda: curves(db, q.get("key", ""), q.get("ids", "").split(",")), "search": lambda: search(db, q.get("q", "")),
                     "decisions": lambda: _rows(db, _DECISIONS + " ORDER BY d.ts DESC"),
                     "event": lambda: next(iter(_rows(db, "SELECT * FROM events WHERE id=?", id)), None)}.get(name, lambda: None)()
            self.reply(found if found is not None else {"error": "Not found"}, status=200 if found is not None else 404)

        def do_POST(self):
            url = urlparse(self.path)
            if not self.let_in(url):
                return
            # A page on another site cannot send JSON here without permission this server never gives.
            if url.path != "/api/outcome" or "application/json" not in (self.headers.get("Content-Type") or ""):
                return self.reply({"error": "Not found"}, status=404)
            given = json.loads(self.rfile.read(min(int(self.headers.get("Content-Length") or 0), 20_000)) or b"{}")
            outcome = given.get("outcome") if given.get("outcome") in ("held", "mixed", "reversed") else None
            changed = store.connect().execute("UPDATE decisions SET outcome=? WHERE id=?", (outcome, given.get("id"))).rowcount
            self.reply({"ok": bool(changed)}, status=200 if changed else 404)

        def page(self, path):
            file = (WEB / path.lstrip("/")).resolve()
            if WEB not in file.parents or not file.is_file():
                file = WEB / "index.html"  # the page itself works out what to show
            kind = {".js": "text/javascript", ".woff2": "font/woff2"}.get(file.suffix) or mimetypes.guess_type(file.name)[0] or "application/octet-stream"
            self.reply(file.read_bytes(), kind + ("; charset=utf-8" if kind.startswith("text/") else ""))

        def live(self):
            """Server-sent events: one short message whenever the palace changes."""
            self.send_response(200)
            for name, value in {**HEADERS, "Content-Type": "text/event-stream"}.items():
                self.send_header(name, value)
            self.end_headers()
            watcher.viewers += 1
            seen, quiet = watcher.version, 0
            try:
                self.wfile.write(b": hello\n\n")  # Safari and Firefox only count the line as open once something has come through it
                while True:
                    if watcher.version != seen:
                        seen, quiet = watcher.version, 0
                        self.wfile.write(b"data: changed\n\n")
                    elif quiet >= 15:
                        quiet = 0
                        self.wfile.write(b": still here\n\n")
                    self.wfile.flush()
                    time.sleep(1)
                    quiet += 1
            except OSError:
                pass
            finally:
                watcher.viewers -= 1
                self.close_connection = True

    class Server(ThreadingHTTPServer):
        daemon_threads = True

        def server_bind(self):
            TCPServer.server_bind(self)  # HTTPServer would also look up this computer's name, which can hang for a minute on a Mac
            self.server_name, self.server_port = self.server_address[:2]

        def handle_error(self, request, address):
            pass  # a browser tab closing mid-reply is not worth a traceback

    for attempt in range(port, port + 20):
        try:
            server = Server(("127.0.0.1", attempt), Handler)
            break
        except OSError:
            if attempt == port + 19:
                raise
    watcher.start()
    return server, f"http://127.0.0.1:{server.server_port}/?key={key}"
