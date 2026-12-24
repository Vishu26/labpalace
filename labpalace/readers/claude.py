"""Claude Code: ~/.claude/projects/<folder>/<session>.jsonl, with subagents in <session>/subagents/."""
from __future__ import annotations

import json
import os
import re
from pathlib import Path

from ..room import Room, diff, text_of
from . import when

_VERBS = {"Read": "read", "NotebookRead": "read", "LS": "read", "Glob": "search", "Grep": "search", "Edit": "edit", "MultiEdit": "edit",
          "Write": "edit", "NotebookEdit": "edit", "Bash": "run", "PowerShell": "run", "WebSearch": "web", "WebFetch": "web",
          "Agent": "agent", "Task": "agent", "AskUserQuestion": "ask", "ExitPlanMode": "plan"}
# Typed at the prompt but handled by Claude Code itself, so not part of the work.
_LOCAL = {"/model", "/effort", "/clear", "/config", "/login", "/logout", "/compact", "/resume", "/help", "/cost", "/usage", "/exit", "/mcp",
          "/plugin", "/plugins", "/hooks", "/permissions", "/status", "/context", "/theme", "/doctor", "/fast", "/reload-plugins"}


def sources():
    root = Path(os.environ.get("CLAUDE_CONFIG_DIR") or Path.home() / ".claude") / "projects"
    yield from root.glob("*/*.jsonl")
    yield from root.glob("*/*/subagents/agent-*.jsonl")


def open_room(db, path: Path, state: dict) -> Room:
    helper = path.parent.name == "subagents"
    room = Room(db, "claude", path.stem, str(path), state, parent=path.parent.parent.name if helper else None)
    if helper and "title" not in state:
        try:
            about = json.loads(path.with_suffix(".meta.json").read_text())
            room.about(title=about.get("description") or about.get("agentType"))
        except (OSError, ValueError):
            pass
    return room


def read(room: Room, d: dict) -> None:
    kind, ts = d.get("type"), when(d.get("timestamp"))
    if kind in ("custom-title", "ai-title"):
        if kind == "custom-title" or not room.state.get("named"):
            room.about(title=d.get("customTitle") or d.get("aiTitle"))
        room.state["named"] = room.state.get("named") or kind == "custom-title"
    elif kind == "attachment":  # messages you send while Claude is still working
        note = d.get("attachment") or {}
        if note.get("type") == "queued_command" and note.get("commandMode", "prompt") == "prompt" and (note.get("origin") or {}).get("kind", "human") == "human":
            room.prompt(d["uuid"], ts, text_of(note.get("prompt")))
    elif kind in ("user", "assistant"):
        if d.get("isSidechain") and not room.parent:
            return
        room.about(cwd=d.get("cwd"), branch=d.get("gitBranch") if d.get("gitBranch") != "HEAD" else None)
        (_user if kind == "user" else _assistant)(room, d, ts, d.get("message") or {})


def _user(room, d, ts, message) -> None:
    content = message.get("content")
    if isinstance(content, list):
        for block in content:
            if block.get("type") == "tool_result":
                _result(room, d, ts, block)
        content = "\n".join(b.get("text", "") if b.get("type") == "text" else "[image]" for b in content if b.get("type") in ("text", "image"))
    if d.get("isMeta") or d.get("isCompactSummary") or (d.get("origin") or {}).get("kind", "human") != "human":
        return
    text = str(content or "")
    command = re.search(r"<command-name>(.*?)</command-name>", text)
    if command:
        args = re.search(r"<command-args>(.*?)</command-args>", text, re.S)
        text = "" if command.group(1) in _LOCAL else f"{command.group(1)} {args.group(1) if args else ''}".strip()
    text = re.sub(r"<(system-reminder|local-command-\w+|bash-\w+|task-notification|ide_\w+)[^>]*>.*?</\1>", "", text, flags=re.S)
    room.prompt(d["uuid"], ts, text)


def _assistant(room, d, ts, message) -> None:
    if message.get("model") != "<synthetic>":
        room.about(model=message.get("model"))
    # One reply is written as several lines that repeat its usage, so count each reply once.
    usage, tally = message.get("usage") or {}, room.state.setdefault("tokens", {"in": 0, "out": 0, "id": None, "last": [0, 0]})
    now = [usage.get("input_tokens", 0) + usage.get("cache_creation_input_tokens", 0), usage.get("output_tokens", 0)]
    before = tally["last"] if tally["id"] == message.get("id") else [0, 0]
    tally.update({"in": tally["in"] + now[0] - before[0], "out": tally["out"] + now[1] - before[1], "id": message.get("id"), "last": now})
    room.about(tokens_in=tally["in"], tokens_out=tally["out"])
    for n, block in enumerate(message.get("content") or []):
        key = f"{d['uuid']}.{n}" if n else d["uuid"]
        if block.get("type") == "text":
            room.say(key, ts, block.get("text"))
        elif block.get("type") == "thinking":
            room.think(key, ts, block.get("thinking"))
        elif block.get("type") == "tool_use":
            _tool(room, ts, block["id"], block.get("name", ""), block.get("input") or {})


def _tool(room, ts, key, name, given) -> None:
    verb, path = _VERBS.get(name, "tool"), given.get("file_path") or given.get("notebook_path") or given.get("path")
    title, body = path, None
    if verb == "run":
        title, body = given.get("description") or given.get("command"), given.get("command")
    elif verb == "search":
        title = given.get("pattern")
    elif verb == "web":
        title = given.get("query") or given.get("url")
    elif verb == "agent":
        title, body = given.get("description"), given.get("prompt")
    elif verb == "edit":
        edits = given.get("edits") or [given]
        body = given.get("content") or given.get("new_source") or "\n\n".join(diff(e.get("old_string"), e.get("new_string")) for e in edits)
    elif verb == "plan":
        title, body = "Plan", given.get("plan")
    elif verb == "ask":
        title = " / ".join(q.get("question", "") for q in given.get("questions") or [])
    if verb in ("tool", "ask") or body is None:
        body = json.dumps(given, ensure_ascii=False, indent=1) if verb != "read" else None
    room.act(key, ts, name, verb, title or name.replace("mcp__", "").replace("__", ": "), body, [path] if verb == "edit" and path else ())


def _result(room, d, ts, block) -> None:
    key, output, ok = block["tool_use_id"], text_of(block.get("content")), not block.get("is_error")
    room.result(key, ts, output, ok)
    details = d.get("toolUseResult")
    event = f"{room.id}:{key}"
    if isinstance(details, dict) and isinstance(details.get("answers"), dict):
        questions = {q.get("question"): q for q in details.get("questions") or []}
        for n, (question, answer) in enumerate(details["answers"].items()):
            answer = answer if isinstance(answer, str) else ", ".join(map(str, answer))
            options = [o.get("label", "") for o in (questions.get(question) or {}).get("options") or []]
            why = next((o.get("description") for o in (questions.get(question) or {}).get("options") or [] if o.get("label") == answer), None)
            room.decision(event, ts, n, origin="asked", decider="you", question=question, chosen=answer, why=why,
                          alternatives=[o for o in options if o not in answer])
    elif isinstance(details, dict) and isinstance(details.get("plan"), str) and ok:
        heading = re.search(r"^#+\s*(.+)$", details["plan"], re.M)
        first = next((p.strip() for p in details["plan"].split("\n\n") if p.strip() and not p.strip().startswith("#")), None)
        room.decision(event, ts, origin="plan", decider="you", question="Approve this plan?", chosen=heading.group(1) if heading else "Plan approved", why=first and first[:600])
