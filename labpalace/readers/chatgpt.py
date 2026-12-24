"""ChatGPT's coding agent (Codex, in the ChatGPT app or the CLI): ~/.codex/sessions/**/rollout-*.jsonl[.zst]."""
from __future__ import annotations

import json
import os
import re
from pathlib import Path

from ..room import Room, text_of
from . import when


# Most of a rollout's bytes are snapshots and encrypted state. Knowing a line's type is enough to skip those unparsed.
_WANTED = re.compile(rb'"type":\s*"(?:session_meta|turn_context|event_msg",\s*"payload":\s*\{\s*"type":\s*"(?:token_count|item_completed)'
                     rb'|response_item",\s*"payload":\s*\{\s*"type":\s*"(?:message|reasoning|function_call|custom_tool_call))')


def wants(line: bytes) -> bool:
    return bool(_WANTED.search(line, 0, 400))


def root() -> Path:
    return Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex")


def sources():
    for folder in ("sessions", "archived_sessions"):
        yield from (root() / folder).rglob("rollout-*.jsonl*")


def titles() -> dict:
    """Codex keeps the names of its threads in one index file."""
    names = {}
    try:
        for line in (root() / "session_index.jsonl").read_text().splitlines():
            row = json.loads(line)
            names[row.get("id")] = row.get("thread_name")
    except (OSError, ValueError):
        pass
    return names


def open_room(db, path: Path, state: dict) -> Room:
    thread = re.sub(r"\.jsonl(\.zst)?$", "", path.name)[-36:]
    room = Room(db, "chatgpt", thread, str(path), state, parent=state.get("parent"))
    room.about(title=titles().get(thread))
    return room


def read(room: Room, d: dict) -> None:
    kind, ts, p = d.get("type"), when(d.get("timestamp")), d.get("payload")
    s = room.state
    if s.get("skip") or not isinstance(p, dict):
        return
    if kind == "session_meta" and "structured" not in s:  # a fork repeats its parent's header, so only the first one counts
        source = p.get("source")
        helper = source.get("subagent") if isinstance(source, dict) else None
        if isinstance(helper, dict) and helper.get("other") == "guardian":
            s["skip"] = True  # Codex's own approval checker, not work it did for you
            return
        s["structured"] = p.get("history_mode") == "paginated"
        room.parent = s["parent"] = p.get("parent_thread_id") if helper else None
        room.about(cwd=p.get("cwd"), branch=(p.get("git") or {}).get("branch"))
    elif kind == "turn_context":
        room.about(model=p.get("model"), cwd=p.get("cwd"))
    elif kind == "event_msg" and p.get("type") == "token_count":
        used = (p.get("info") or {}).get("total_token_usage") or {}
        room.about(tokens_in=used.get("input_tokens", 0) - used.get("cached_input_tokens", 0), tokens_out=used.get("output_tokens"))
    elif kind == "event_msg" and p.get("type") == "item_completed":
        _item(room, when(p.get("started_at_ms")) or ts, when(p.get("completed_at_ms")) or ts, p.get("item") or {})
    elif kind == "response_item":
        _response(room, ts, p)


def _item(room, began, ended, item) -> None:
    kind, key = item.get("type"), item.get("id")
    ok = item.get("status") not in ("failed", "declined")
    took = item.get("duration")
    took = took.get("secs", 0) + took.get("nanos", 0) / 1e9 if isinstance(took, dict) else None
    if kind == "UserMessage":
        room.prompt(key, ended, _asked(text_of(item.get("content"))))
    elif kind == "AgentMessage":
        room.say(key, ended, text_of(item.get("content")))
    elif kind == "Reasoning":
        room.think(key, ended, "\n\n".join(item.get("summary_text") or []))
    elif kind == "CommandExecution":
        command = item.get("command") or []
        command = command[-1] if isinstance(command, list) and command else str(command)
        for call in room.state.get("calls", {}).values():
            call["covered"] = True
        room.act(key, began, "exec_command", "run", command, command)
        room.result(key, ended, item.get("aggregated_output") or item.get("formatted_output"), item.get("exit_code") in (0, None) and ok, took)
    elif kind == "FileChange":
        changes = item.get("changes") or {}
        names = list(changes)
        room.act(key, began, "apply_patch", "edit", names[0] + (f" and {len(names) - 1} more" if len(names) > 1 else "") if names else "Edit files",
                 "\n\n".join(f"{name}\n{(c.get('unified_diff') or c.get('content') or '') if isinstance(c, dict) else ''}" for name, c in changes.items()), names)
        room.result(key, ended, item.get("stderr") or "", ok)
    elif kind == "McpToolCall":
        tool = item.get("tool") or ""
        room.act(key, began, f"{item.get('server')} {tool}", "tool", f"{item.get('appName') or item.get('server')}: {item.get('actionName') or tool}",
                 json.dumps(item.get("arguments"), ensure_ascii=False, indent=1))
        room.result(key, ended, text_of(item.get("result")) or text_of(item.get("error")), ok, took)
    elif kind in ("WebSearch", "Extension"):
        room.act(key, began, item.get("kind") or "web.search", "web" if "search" in (item.get("kind") or "search") else "tool",
                 item.get("query") or item.get("revisedPrompt") or item.get("kind"), json.dumps(item.get("action"), ensure_ascii=False))
        room.result(key, ended, "\n".join(f"{r.get('title', '')} {r.get('url', '')}".strip() for r in item.get("results") or [] if isinstance(r, dict)), ok)


def _response(room, ts, p) -> None:
    """The raw model conversation. Newer rollouts also describe each step as an item (above), so here we only
    take what the items leave out: shell commands wrapped in Codex's `exec` scripts, and whole sessions from older versions."""
    kind, s = p.get("type"), room.state
    calls = s.setdefault("calls", {})
    if kind in ("custom_tool_call", "function_call"):
        name, sent = p.get("name") or "", p.get("input") or p.get("arguments") or ""
        if name == "exec":
            commands = [_unquote(c) for c in re.findall(r"\bcmd\s*:\s*(\"(?:\\.|[^\"\\])*\"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)", sent)]
            if commands:
                calls[p["call_id"]] = {"ts": ts, "command": "\n".join(commands)}
        elif not s.get("structured"):
            command = _command(sent)
            verb = "edit" if name == "apply_patch" else "run" if command else "tool"
            files = re.findall(r"^\*\*\* (?:Add|Update|Delete) File: (.+)$", sent, re.M)
            room.act(p["call_id"], ts, name, verb, command or (files[0] if files else name), command or sent,
                     [os.path.join(s.get("cwd") or "", f) for f in files])
    elif kind in ("custom_tool_call_output", "function_call_output"):
        output = text_of(p.get("output"))
        call = calls.pop(p.get("call_id"), None)
        if call and not call.get("covered"):
            room.act(p["call_id"], call["ts"], "exec_command", "run", call["command"], call["command"])
        if not call or not call.get("covered"):
            failed = re.search(r"\"?exit_code\"?\s*[:=]\s*([1-9]\d*)|exited with code ([1-9]\d*)", output)
            room.result(p["call_id"], ts, output, not failed)
    elif kind == "message" and not s.get("structured"):
        key, text = p.get("id") or f"m{s.get('seq', 0)}", text_of(p.get("content"))
        if p.get("role") == "assistant":
            room.say(key, ts, text)
        elif p.get("role") == "user":
            room.prompt(key, ts, _asked(text))
    elif kind == "reasoning" and not s.get("structured"):
        room.think(p.get("id") or f"t{s.get('seq', 0)}", ts, text_of(p.get("summary")))


def _asked(text: str) -> str:
    """Just the words you typed, without the context the app wraps around them."""
    text = re.split(r"^## My request(?: for Codex)?:?\s*$", text, flags=re.M)[-1]
    text = re.sub(r"<([a-zA-Z][\w-]*)[^>]*>.*?</\1>", "", text, flags=re.S)
    return "" if text.lstrip().startswith(("# AGENTS.md instructions", "<environment_context")) else text.strip()


def _command(arguments: str) -> str:
    try:
        given = json.loads(arguments)
    except ValueError:
        return ""
    command = given.get("cmd") or given.get("command") if isinstance(given, dict) else None
    if isinstance(command, list):
        command = command[-1] if len(command) > 2 and command[1] in ("-lc", "-c") else " ".join(map(str, command))
    return command or ""


def _unquote(literal: str) -> str:
    if literal[0] == '"':
        try:
            return json.loads(literal)
        except ValueError:
            pass
    return re.sub(r"\\(.)", lambda m: {"n": "\n", "t": "\t"}.get(m.group(1), m.group(1)), literal[1:-1])
