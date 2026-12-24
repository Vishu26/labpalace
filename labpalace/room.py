"""Write one agent session into the palace, in the order it happened.

Readers translate a transcript format into calls on a Room. Everything the palace works out for itself
(noticing decisions and experiments, linking logged ones, naming the wing) happens here, once, for every agent.
"""
from __future__ import annotations

import json
import os
import re
from collections import Counter
from pathlib import Path

from . import store
from .notice import decisions_in, experiment_in

_LOOKING = re.compile(r"^\s*(?:cd [^&;|]+(?:&&|;)\s*)?(?:cat|head|tail|ls|find|rg|grep|wc|tree|file|stat|sed -n|git (?:status|log|diff|show|branch)|which|pwd)\b")
_OURS = re.compile(r"labpalace.*?(log_\w+|recall)$")


class Room:
    def __init__(self, db, agent: str, room: str, source: str, state: dict, parent: str = None):
        self.db, self.agent, self.id, self.source, self.parent = db, agent, room, source, parent
        self.state = state  # survives between reads of the same transcript
        self.facts: dict = {}

    # -- what a reader reports --

    def about(self, **facts) -> None:
        """title, model, cwd, branch, tokens_in, tokens_out. Later facts replace earlier ones."""
        self.facts.update({k: v for k, v in facts.items() if v})
        if facts.get("cwd") and not self.state.get("cwd"):
            self.state["cwd"] = facts["cwd"]

    def prompt(self, key, ts, text) -> None:
        text = (text or "").strip()
        if text:
            self._event(key, ts, "prompt", text=text)
            self.state.setdefault("first", re.sub(r"\s+", " ", text)[:90])

    def think(self, key, ts, text) -> None:
        if (text or "").strip():
            self._event(key, ts, "think", text=text.strip())

    def say(self, key, ts, text) -> None:
        text = (text or "").strip()
        if not text:
            return
        event = self._event(key, ts, "say", text=text)
        for n, d in enumerate(decisions_in(text)):
            self.decision(event, ts, n, origin="noticed", decider=self.agent, **{k: d[k] for k in ("chosen", "alternatives", "why")})

    def act(self, key, ts, tool, verb, title, body=None, paths=()) -> None:
        """A tool call. `body` is what was sent; `paths` are the files it changes."""
        ours = _OURS.search(tool or "")
        if ours:
            verb, title = "log", ours.group(1)
        elif verb == "run" and _LOOKING.match(body or "") and not re.search(r"(?<![0-9&])>(?!&)", body):
            verb = "read"
        self._event(key, ts, "act", verb=verb, title=self._short(title or tool), text=body, tool=tool)
        for path in paths:
            wing = store.wing_for(os.path.dirname(path)) if os.path.isabs(str(path)) else None
            if wing:
                edits = self.state.setdefault("edits", {})
                edits[wing] = edits.get(wing, 0) + 1

    def result(self, key, ts, output, ok=True, seconds=None) -> None:
        event = f"{self.id}:{key}"
        row = self.db.execute("SELECT ts, verb, title, input FROM events WHERE id=?", (event,)).fetchone()
        if not row:
            return
        if seconds is None and ts and row["ts"]:
            seconds = max(0, ts - row["ts"])
        keep = 4000 if row["verb"] == "read" else store.KEEP
        store.put(self.db, "events", {"id": event, "output": store.clean(output or "", keep), "ok": int(bool(ok)), "seconds": seconds})
        self._seen(ts)
        if row["verb"] == "log":
            logged = re.match(r"\W*Logged \w+ ([dr][0-9a-f]{10})\b", output or "")
            if logged:  # the MCP server saved it before we knew which session it came from
                table = "decisions" if logged.group(1)[0] == "d" else "runs"
                self.db.execute(f"UPDATE {table} SET room=?, event=COALESCE(event, ?) WHERE id=?", (self.id, event, logged.group(1)))
        elif row["verb"] == "run":
            self._notice_run(event, row["ts"], ts, row["title"], row["input"], output, ok)

    def decision(self, event, ts, n=0, **d) -> None:
        """Record a decision found in the transcript. The same words always make the same decision, even in a forked session."""
        key = store.stable_id("d", event.split(":", 1)[1], n)
        if not self.db.execute("SELECT 1 FROM decisions WHERE id=?", (key,)).fetchone():
            store.put_decision(self.db, id=key, room=self.id, event=event, ts=ts, **d)

    def close(self) -> None:
        """Save what is known about the room itself. Called after every read, so it must be safe to repeat."""
        s = self.state
        if not s.get("seq"):
            return
        wing = store.wing_for(s.get("cwd"))
        if not wing and s.get("edits"):  # started in the home folder: go by where the files are
            wing = Counter(s["edits"]).most_common(1)[0][0]
        if self.parent:  # a helper works wherever it was sent from
            sender = self.db.execute("SELECT wing FROM rooms WHERE id=?", (self.parent,)).fetchone()
            wing = sender["wing"] if sender else wing
        wing = wing or "Home"
        title = self.facts.get("title") or s.get("title") or s.get("first")
        s["title"] = self.facts.get("title") or s.get("title")
        store.put(self.db, "rooms", {
            "id": self.id, "wing": wing, "agent": self.agent, "model": self.facts.get("model"), "title": title,
            "cwd": s.get("cwd"), "branch": self.facts.get("branch"), "started": s.get("started"), "ended": s.get("ended"),
            "tokens_in": self.facts.get("tokens_in"), "tokens_out": self.facts.get("tokens_out"), "parent": self.parent, "source": self.source})
        for table in ("decisions", "runs"):
            self.db.execute(f"UPDATE {table} SET wing=? WHERE wing IS NOT ? AND room IN (SELECT id FROM rooms WHERE id=? OR parent=?)", (wing, wing, self.id, self.id))
        self.db.execute("UPDATE rooms SET wing=? WHERE parent=? AND wing IS NOT ?", (wing, self.id, wing))
        # What was logged before we knew its session waited in a room of its own. Tidy those away once emptied.
        self.db.execute("DELETE FROM rooms WHERE source IS NULL AND " + " AND ".join(f"NOT EXISTS (SELECT 1 FROM {table} WHERE room=rooms.id)" for table in ("events", "decisions", "runs")))

    # -- helpers --

    def _event(self, key, ts, kind, text=None, verb=None, title=None, tool=None) -> str:
        event = f"{self.id}:{key}"
        known = self.db.execute("SELECT seq FROM events WHERE id=?", (event,)).fetchone()
        if not known:
            self.state["seq"] = self.state.get("seq", 0) + 1
        self._seen(ts)
        store.put(self.db, "events", {"id": event, "room": self.id, "seq": known["seq"] if known else self.state["seq"], "ts": ts,
                                      "kind": kind, "verb": verb, "title": title, "input": text})
        if kind in ("prompt", "say"):
            store.index(self.db, event, kind, self.id, text)
        elif kind == "act" and verb != "log":
            store.index(self.db, event, verb, self.id, title, text if verb == "run" else None)
        return event

    def _notice_run(self, event, started, ended, title, command, output, ok) -> None:
        if started and ended:
            # The script may have logged itself through the SDK while this command ran. Then it is already here.
            logged = self.db.execute("SELECT id FROM runs WHERE origin='script' AND ts BETWEEN ? AND ? AND (room=? OR cwd=?)",
                                     (started - 2, ended + 2, self.id, self.state.get("cwd"))).fetchall()
            if logged:
                for run in logged:
                    self.db.execute("UPDATE runs SET room=?, event=? WHERE id=?", (self.id, event, run["id"]))
                    self.db.execute("UPDATE decisions SET room=? WHERE room=?", (self.id, "script:" + run["id"]))  # what it decided comes along
                return
        found = experiment_in(command, output, ok)
        if found:
            points = found.pop("points")
            if found["name"] == "inline script" and re.match(r"[A-Z][^<>|&;=]+$", title or ""):
                found["name"] = title  # what the agent said the command was for
            store.put_run(self.db, points=points, id=store.stable_id("r", event.split(":", 1)[1]), room=self.id, event=event,
                          ts=started, ended=ended, command=command, origin="noticed", cwd=self.state.get("cwd"), **found)

    def _seen(self, ts) -> None:
        if ts:
            self.state["started"] = min(self.state.get("started") or ts, ts)
            self.state["ended"] = max(self.state.get("ended") or ts, ts)

    def _short(self, title: str) -> str:
        """First line only, with paths shown relative to the project."""
        title = str(title).strip().split("\n")[0]
        for base in (self.state.get("cwd"), str(Path.home())):
            if base and base != "/":
                title = title.replace(base + "/", "" if base != str(Path.home()) else "~/")
        return title[:200]


def diff(old: str, new: str) -> str:
    return "\n".join([*("- " + line for line in (old or "").splitlines()), *("+ " + line for line in (new or "").splitlines())])


def text_of(content) -> str:
    """Tool results and messages arrive as a string or as a list of blocks. Flatten either."""
    if content is None or isinstance(content, str):
        return content or ""
    if isinstance(content, dict):
        content = content.get("content") or [content]
        if isinstance(content, str):
            return content
    parts = []
    for block in content:
        if isinstance(block, str):
            parts.append(block)
        elif isinstance(block, dict):
            kind = str(block.get("type", ""))
            parts.append(block["text"] if isinstance(block.get("text"), str) else "[image]" if "image" in kind else json.dumps(block, ensure_ascii=False)[:2000])
    return "\n".join(parts)
