"""Gemini, in Antigravity (app, IDE and CLI) and in Gemini CLI. Three kinds of source:

    ~/.gemini/antigravity*/brain/<chat>/.system_generated/logs/transcript_full.jsonl   recent Antigravity chats
    ~/.gemini/antigravity*/brain/<chat>/                                               older ones, which are encrypted;
                                                                                       only their plans and notes can be read
    ~/.gemini/tmp/<project>/chats/session-*.jsonl                                      Gemini CLI
"""
from __future__ import annotations

import json
import re
import sqlite3
from pathlib import Path
from urllib.parse import unquote, urlparse

from ..room import Room, diff, text_of
from . import when

_VERBS = {"run_command": "run", "run_shell_command": "run", "view_file": "read", "read_file": "read", "read_many_files": "read", "list_dir": "read",
          "list_directory": "read", "grep_search": "search", "search_file_content": "search", "find_by_name": "search", "glob": "search", "write_to_file": "edit",
          "write_file": "edit", "replace_file_content": "edit", "multi_replace_file_content": "edit", "replace": "edit", "search_web": "web",
          "google_web_search": "web", "web_fetch": "web", "read_url_content": "web", "invoke_subagent": "agent", "browser_subagent": "agent"}


def root() -> Path:
    return Path.home() / ".gemini"


def _apps():
    # The app, its command line and its IDE share chats by copying them, so earlier folders win.
    return [folder for name in ("antigravity", "antigravity-cli", "antigravity-ide") if (folder := root() / name).is_dir()]


def sources():
    seen = set()
    for app in _apps():
        for chat in (app / "brain").glob("*"):
            if chat.name in seen or not chat.is_dir():
                continue
            logs = [log for name in ("transcript_full.jsonl", "transcript.jsonl") if (log := chat / ".system_generated" / "logs" / name).exists()]
            if logs or any(chat.glob("*.md")):
                seen.add(chat.name)
                yield logs[0] if logs else chat
    yield from root().glob("tmp/*/chats/session-*.json*")


def whole(path: Path) -> bool:
    """Is this source read in one go, rather than followed line by line?"""
    return path.is_dir() or path.suffix == ".json"


def open_room(db, path: Path, state: dict) -> Room:
    if path.name.startswith("session-"):
        room = Room(db, "gemini", state.get("id") or path.stem, str(path), state)
        folder = path.parent.parent
        marker = folder / ".project_root"
        room.about(cwd=marker.read_text().strip() if marker.exists() else None if re.fullmatch(r"[0-9a-f]{40,}", folder.name) else str(folder))
        return room
    brain = path if path.is_dir() else next(p for p in path.parents if p.parent.name == "brain")
    room = Room(db, "gemini", brain.name, str(path), state)
    known = _summary(brain)
    room.about(title=known.get("title"), cwd=known.get("cwd"))
    return room


def _summary(chat: Path) -> dict:
    """Antigravity keeps a small index of chats: where each one worked, and its title."""
    try:
        db = sqlite3.connect(f"file:{chat.parent.parent / 'conversation_summaries.db'}?mode=ro", uri=True)
        row = db.execute("SELECT title, workspace_uris FROM conversation_summaries WHERE conversation_id=?", (chat.name,)).fetchone()
        db.close()
    except sqlite3.Error:
        return {}
    place = re.search(r"file://[^\"',\]\s]+", row[1] or "") if row else None
    return {"title": row[0] or None, "cwd": unquote(urlparse(place.group(0)).path) if place else None} if row else {}


def read(room: Room, d: dict) -> None:
    (_step if "step_index" in d else _message)(room, d)


# -- Antigravity transcripts --


def _step(room, d) -> None:
    kind, ts, text = d.get("type"), when(d.get("created_at")), d.get("content") or ""
    key, s = f"{d['step_index']}@{d.get('created_at')}", room.state  # rewinding a chat reuses step numbers, so add the time
    waiting = s.setdefault("waiting", [])
    room.about(model=d.get("model"))
    if d.get("output_tokens"):
        s["in"], s["out"] = s.get("in", 0) + (d.get("input_tokens") or 0), s.get("out", 0) + d["output_tokens"]
        room.about(tokens_in=s["in"], tokens_out=s["out"])
    if kind == "USER_INPUT":
        asked = re.search(r"<USER_REQUEST>(.*?)</USER_REQUEST>", text, re.S)
        room.prompt(key, ts, asked.group(1) if asked else re.sub(r"<([A-Z_]+)>.*?</\1>", "", text, flags=re.S))
        approved = re.search(r"artifact URI: file://(\S+)\s+The user has approved", text)
        if approved:
            room.decision(f"{room.id}:{key}", ts, origin="plan", decider="you", question="Approve this plan?",
                          chosen=f"Approved {Path(unquote(approved.group(1))).stem.replace('_', ' ')}")
    elif kind == "PLANNER_RESPONSE":
        waiting.clear()
        room.think(key + ".t", ts, d.get("thinking"))
        room.say(key, ts, text)
        for n, call in enumerate(d.get("tool_calls") or []):
            _tool(room, f"{key}.{n}", ts, call.get("name") or "", call.get("args") or {})
            waiting.append(f"{key}.{n}")
    elif d.get("source") == "MODEL" and waiting:  # results carry no call id; they come back in the order they were asked for
        text = re.sub(r"\A(?:(?:Created|Completed) At: \S+\n)+\s*", "", text)
        room.result(waiting.pop(0), ts, text or d.get("error"), d.get("status") != "ERROR" and not d.get("exit_code"))


def _tool(room, key, ts, name, given) -> None:
    def arg(*names):
        value = next((given[n] for n in names if given.get(n)), None)
        return value.strip('"') if isinstance(value, str) else value

    verb = _VERBS.get(name, "tool")
    path = arg("TargetFile", "AbsolutePath", "DirectoryPath", "file_path", "path")
    title, body = arg("toolSummary", "description") or path, None
    if verb == "run":
        body = arg("CommandLine", "command")
        title = title or body
    elif verb == "edit":
        title = path
        body = arg("CodeContent", "content") or "\n\n".join(
            diff(c.get("TargetContent") or c.get("old_string"), c.get("ReplacementContent") or c.get("new_string"))
            for c in (given.get("ReplacementChunks") if isinstance(given.get("ReplacementChunks"), list) else [given]) if isinstance(c, dict))
    elif verb in ("search", "web"):
        title = arg("Query", "Pattern", "query", "pattern", "Url", "url", "prompt")
    elif verb == "read":
        title = path
    if name == "call_mcp_tool":
        name = title = f"{arg('ServerName')} {arg('ToolName')}"
    room.act(key, ts, name, verb, title or name, body or (json.dumps(given, ensure_ascii=False, indent=1) if verb in ("tool", "agent") else None),
             [path] if verb == "edit" and path else ())


# -- Gemini CLI --


def _message(room, d) -> None:
    s, ts = room.state, when(d.get("timestamp"))
    if d.get("sessionId"):
        room.id = s["id"] = d["sessionId"]
        room.about(title=d.get("summary"), cwd=(d.get("directories") or [None])[0])
    if d.get("type") == "user":
        room.prompt(d["id"], ts, text_of(d.get("displayContent") or d.get("content")))
    elif d.get("type") == "gemini":
        used = s.setdefault("used", {})
        if d.get("tokens"):  # the same message can be written again as it grows
            used[d["id"]] = [d["tokens"].get("input", 0) - d["tokens"].get("cached", 0), d["tokens"].get("output", 0)]
        room.about(model=d.get("model"), tokens_in=sum(u[0] for u in used.values()), tokens_out=sum(u[1] for u in used.values()))
        for n, thought in enumerate(d.get("thoughts") or []):
            room.think(f"{d['id']}.t{n}", when(thought.get("timestamp")) or ts, f"{thought.get('subject', '')}\n{thought.get('description', '')}")
        room.say(d["id"], ts, text_of(d.get("content")))
        for call in d.get("toolCalls") or []:
            began = when(call.get("timestamp")) or ts
            name = call.get("name") or ""
            _tool(room, call["id"], began, re.sub(r"^mcp_", "", name), call.get("args") or {})
            if call.get("status") in ("success", "error", "cancelled"):
                room.result(call["id"], began, text_of(call.get("result")), call["status"] == "success")


# -- sources read whole --


def read_all(db, path: Path) -> None:
    room = open_room(db, path, {})
    if path.is_dir():
        _artifacts(room, path)
    else:
        chat = json.loads(path.read_text())
        _message(room, {k: v for k, v in chat.items() if k != "messages"})
        for message in chat.get("messages") or []:
            _message(room, message)
    room.close()


def _artifacts(room, chat: Path) -> None:
    """The plans, task lists and write-ups Antigravity leaves readable, each with every version it went through."""
    pages = []
    for page in chat.glob("*.md"):
        about = {}
        try:
            about = json.loads(page.with_name(page.name + ".metadata.json").read_text())
        except (OSError, ValueError):
            pass
        for version in chat.glob(page.name + ".resolved.*"):
            if version.suffix[1:].isdigit():
                pages.append((version.stat().st_mtime, page.stem, int(version.suffix[1:]) + 1, version, None))
        pages.append((when(about.get("updatedAt")) or page.stat().st_mtime, page.stem, None, page, about.get("summary")))
    for ts, name, version, file, summary in sorted(pages, key=lambda p: (p[0], p[2] or 9999)):
        text = file.read_text(errors="replace")
        heading = re.search(r"^#+\s*(.+)$", text, re.M)
        label = name.replace("_", " ").capitalize()
        if version:
            room.act(file.name, ts, "artifact", "plan", f"{label}, version {version}", text)
            room.result(file.name, ts, "")
            continue
        room.say(file.name, ts, text)
        if name == "implementation_plan":
            first = next((p.strip() for p in text.split("\n\n") if p.strip() and not p.strip().startswith(("#", ">"))), None)
            room.decision(f"{room.id}:{file.name}", ts, 99, origin="plan", decider="gemini", question="What is the plan?",
                          chosen=heading.group(1) if heading else label, why=(summary or first or "")[:600] or None)
        if not room.facts.get("title") and heading and name != "task":
            room.about(title=re.sub(r"^(?:Implementation Plan|Walkthrough)\s*[-:–—]\s*", "", heading.group(1)))
