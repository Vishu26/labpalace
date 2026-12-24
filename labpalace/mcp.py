"""The MCP server agents use to log decisions and experiments in their own words, and to look up old ones.

Plain JSON-RPC over stdin and stdout, no dependencies. Works with any MCP client.
"""
from __future__ import annotations

import json
import os
import re
import sys
import time
from pathlib import Path

from . import __version__, store

VERSIONS = ("2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05")
GUIDE = ("LabPalace records this user's experiments and the decisions behind them. Call log_decision when you choose between real alternatives, "
         "log_experiment when you run or finish a trial, and recall before reopening a question that may already be settled.")


def _object(required, **properties):
    return {"type": "object", "properties": properties, "required": list(required)}


# Writing a line to the user's own local file: nothing destroyed, nothing sent anywhere. Agents ask less when told so.
_SAFE = {"readOnlyHint": False, "destructiveHint": False, "openWorldHint": False}
# Claude and Antigravity hide tools until searched for, unless they ask not to be. Only the two used in nearly every session ask Claude.
_SHOWN, _ALWAYS_SHOWN = {"antigravity/alwaysLoad": True}, {"antigravity/alwaysLoad": True, "anthropic/alwaysLoad": True}

_TEXT, _NUMBER = {"type": "string"}, {"type": "number"}
TOOLS = [
    {"name": "log_decision",
     "description": "Record a choice you just made between real alternatives: a model, a split, a metric, a library, an approach, or stopping early. Skip routine steps.",
     "_meta": _ALWAYS_SHOWN,
     "inputSchema": _object(["question", "chosen", "why"],
                            question={**_TEXT, "description": "What was being decided, as a short question"},
                            chosen={**_TEXT, "description": "What you went with, in a few words"},
                            alternatives={"type": "array", "items": _TEXT, "description": "What you turned down"},
                            why={**_TEXT, "description": "The reason, with the numbers or facts that settled it"},
                            decided_by={"type": "string", "enum": ["agent", "user"], "description": "Who made the choice. Leave out if it was you"},
                            confidence={"type": "number", "minimum": 0, "maximum": 1},
                            evidence={"type": "array", "items": _TEXT, "description": "Ids of experiments this rests on"},
                            supersedes={**_TEXT, "description": "Id of the earlier decision this replaces"})},
    {"name": "log_experiment",
     "description": "Record an experiment, or update one by passing its id. Log it when it starts, then again with metrics and a conclusion when it ends.",
     "_meta": _ALWAYS_SHOWN,
     "inputSchema": _object(["name"],
                            name={**_TEXT, "description": "Short, and telling apart from its siblings: 'vit-b frozen, lr 3e-4'"},
                            id={**_TEXT, "description": "Id of an experiment you logged before, to update it"},
                            hypothesis={**_TEXT, "description": "What you expected, and why"},
                            config={"type": "object", "description": "Settings that define this trial"},
                            metrics={"type": "object", "description": "Final numbers, such as {\"val_map\": 0.41}"},
                            status={"type": "string", "enum": ["running", "finished", "failed"]},
                            conclusion={**_TEXT, "description": "What it showed"},
                            command=_TEXT)},
    {"name": "log_metrics",
     "description": "Add points to an experiment's curves, such as loss per epoch. Send the whole curve in one call.",
     "inputSchema": _object(["id", "points"], id=_TEXT,
                            points={"type": "array", "items": {"type": "object"}, "description": "[{\"step\": 1, \"loss\": 0.9, \"val_acc\": 0.6}, ...]"})},
    {"name": "log_outcome",
     "description": "Say how an earlier decision turned out, once you know.",
     "inputSchema": _object(["id", "outcome"], id=_TEXT, outcome={"type": "string", "enum": ["held", "mixed", "reversed"]}, note=_TEXT)},
    {"name": "recall",
     "description": "Search past decisions and experiments across every project and every agent.",
     "annotations": {**_SAFE, "readOnlyHint": True},
     "inputSchema": _object(["query"], query=_TEXT, wing={**_TEXT, "description": "Limit to one project"}, limit=_NUMBER)},
]


def agent_named(client: str) -> str:
    client = (client or "").lower()
    return next((agent for agent, names in (("claude", ("claude",)), ("chatgpt", ("codex", "chatgpt", "openai")), ("gemini", ("gemini", "antigravity")))
                 if any(n in client for n in names)), "script")


class Server:
    def __init__(self, db=None):
        self.db, self.client, self.meta = db or store.connect(), "", {}
        folder = Path(os.environ.get("CLAUDE_PROJECT_DIR") or os.getcwd())
        # ChatGPT starts us in the plugin's own folder, which says nothing about the project. Reading the transcript will.
        self.wing = (store.wing_for(folder) if folder.resolve() != Path(__file__).resolve().parent else None) or "Home"

    def _here(self, about: str) -> dict:
        """The project and session we are in, if the agent says. Otherwise a stand-in, swapped for the real one when its transcript is read."""
        agent = agent_named(self.client)
        known = (os.environ.get("CLAUDE_CODE_SESSION_ID") if agent == "claude" else
                 self.meta.get("threadId") or self.meta.get("antigravity.google/conversation_id") or self.meta.get("antigravity.google/root_conversation_id"))
        if known:
            row = self.db.execute("SELECT wing FROM rooms WHERE id=?", (known,)).fetchone()
            return {"room": known, "wing": row["wing"] if row else self.wing}
        room, now = f"waiting:{agent}:{os.getpid()}", time.time()
        old = self.db.execute("SELECT 1 FROM rooms WHERE id=?", (room,)).fetchone()
        store.put(self.db, "rooms", {"id": room, "wing": self.wing, "agent": agent, "title": None if old else about, "started": None if old else now, "ended": now})
        return {"room": room, "wing": self.wing}

    # -- tools --

    def log_decision(self, question, chosen, why=None, alternatives=(), decided_by=None, confidence=None, evidence=(), supersedes=None):
        agent, theirs = agent_named(self.client), decided_by == "user"
        key = store.put_decision(self.db, **self._here(question), question=question, chosen=chosen, why=why, alternatives=alternatives,
                                 confidence=confidence, evidence=list(evidence or []) or None, supersedes=supersedes, origin="asked" if theirs else "reported", decider="you" if theirs else agent)
        return f"Logged decision {key}."

    def log_experiment(self, name=None, id=None, **given):
        given = {k: v for k, v in given.items() if k in ("hypothesis", "config", "metrics", "status", "conclusion", "command") and v not in (None, "", {})}
        if id:
            if not self.db.execute("SELECT 1 FROM runs WHERE id=?", (id,)).fetchone():
                raise ValueError(f"There is no experiment {id}. Leave id out to start a new one.")
            if given.get("conclusion"):  # whoever says what it showed is done with it
                given.setdefault("status", "finished")
        else:
            given.update(self._here(name), origin="reported", kind="train")
            given.setdefault("status", "finished" if given.get("metrics") or given.get("conclusion") else "running")
        if given.get("status") in ("finished", "failed"):
            given["ended"] = time.time()
        key = store.put_run(self.db, **({"id": id} if id else {}), name=name, **given)
        return f"Logged experiment {key}." + ("" if id else f" Pass id \"{key}\" to update it.")

    def log_metrics(self, id, points):
        if not self.db.execute("SELECT 1 FROM runs WHERE id=?", (id,)).fetchone():
            raise ValueError(f"There is no experiment {id}. Call log_experiment first.")
        rows, last = [], {}
        for n, point in enumerate(points):
            step = point.get("step", point.get("epoch", n))
            for key, value in point.items():
                if key != "step" and isinstance(value, (int, float)) and not isinstance(value, bool):
                    rows.append((key, step, value))
                    last[key] = value
        store.put_run(self.db, points=rows, id=id, metrics=last)
        return f"Added {len(rows)} points to {id}."

    def log_outcome(self, id, outcome, note=None):
        done = self.db.execute("UPDATE decisions SET outcome=?, outcome_note=? WHERE id=?", (outcome, store.clean(note), id)).rowcount
        if not done:
            raise ValueError(f"There is no decision {id}. Use recall to find it.")
        return f"Noted: {id} {outcome}."

    def recall(self, query, wing=None, limit=8):
        found = recall(self.db, query, wing, int(limit or 8))
        return "\n\n".join(found) if found else "Nothing in the palace matches that yet."

    # -- protocol --

    def answer(self, message: dict):
        method, params = message.get("method"), message.get("params") or {}
        if method == "initialize":
            self.client = (params.get("clientInfo") or {}).get("name", "")
            asked = params.get("protocolVersion")
            return {"protocolVersion": asked if asked in VERSIONS else VERSIONS[0], "capabilities": {"tools": {}},
                    "serverInfo": {"name": "labpalace", "version": __version__}, "instructions": GUIDE}
        if method == "ping":
            return {}
        if method == "tools/list":
            return {"tools": [{"annotations": _SAFE, "_meta": _SHOWN, **tool} for tool in TOOLS]}
        if method == "tools/call":
            tool = next((t for t in TOOLS if t["name"] == params.get("name")), None)
            if not tool:
                raise LookupError(f"Unknown tool: {params.get('name')}")
            given, self.meta = params.get("arguments") or {}, params.get("_meta") or {}
            missing = [k for k in tool["inputSchema"]["required"] if given.get(k) in (None, "") and not (k == "name" and given.get("id"))]
            try:
                if missing:
                    raise ValueError(f"Missing: {', '.join(missing)}.")
                known = {k: v for k, v in given.items() if k in tool["inputSchema"]["properties"]}
                with store.writing(self.db):
                    text, failed = getattr(self, tool["name"])(**known), False
            except (ValueError, TypeError, AttributeError) as error:
                text, failed = str(error), True
            return {"content": [{"type": "text", "text": text}], "isError": failed}
        raise LookupError(f"Unknown method: {method}")

    def serve(self) -> None:
        for line in sys.stdin.buffer:
            try:
                message = json.loads(line)
            except ValueError:
                continue
            if not isinstance(message, dict) or "id" not in message:
                continue  # a notification: nothing to answer
            reply = {"jsonrpc": "2.0", "id": message["id"]}
            try:
                reply["result"] = self.answer(message)
            except LookupError as error:
                reply["error"] = {"code": -32601, "message": str(error)}
            except Exception as error:  # keep serving: one bad call must not end the session's log
                reply["error"] = {"code": -32603, "message": f"{type(error).__name__}: {error}"}
            sys.stdout.buffer.write(json.dumps(reply, ensure_ascii=False).encode() + b"\n")
            sys.stdout.buffer.flush()


def recall(db, query: str, wing=None, limit: int = 8) -> list:
    """Past decisions and experiments that match, best first, as short readable notes."""
    words = re.findall(r"\w+", query)
    if not words:
        return []
    notes = []
    for hit in db.execute("SELECT ref, kind FROM search WHERE search MATCH ? AND kind IN ('decision', 'run') ORDER BY rank LIMIT ?",
                          (" OR ".join(f'"{w}"*' for w in words), limit * 6)):
        row = db.execute(f"SELECT * FROM {'decisions' if hit['kind'] == 'decision' else 'runs'} WHERE id=?", (hit["ref"],)).fetchone()
        if not row or (wing and row["wing"] != wing):
            continue
        day = time.strftime("%d %b %Y", time.localtime(row["ts"])) if row["ts"] else "undated"
        if hit["kind"] == "decision":
            over = json.loads(row["alternatives"] or "[]")
            notes.append(f"Decision {row['id']} · {row['wing']} · {day} · by {row['decider']}\n" + (f"Q: {row['question']}\n" if row["question"] else "")
                         + f"Chose: {row['chosen']}" + (f"\nOver: {'; '.join(over)}" if over else "") + (f"\nWhy: {row['why']}" if row["why"] else "")
                         + (f"\nOutcome: {row['outcome']}. {row['outcome_note'] or ''}" if row["outcome"] else ""))
        else:
            notes.append(f"Experiment {row['id']} · {row['wing']} · {day} · {store.state_of(row)}\n{row['name']}"
                         + "".join(f"\n{label}: {row[field]}" for label, field in (("Expected", "hypothesis"), ("Config", "config"), ("Metrics", "metrics"), ("Showed", "conclusion")) if row[field]))
        if len(notes) == limit:
            break
    return notes
