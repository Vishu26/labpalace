"""`labpalace connect`: add the plugin to the agents on this machine, using each agent's own installer.

The plugin is a copy of this package kept in ~/.labpalace/plugin, so it goes on working if the environment
labpalace was installed in goes away. Run connect again after an upgrade.
"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

from . import store

SOURCE = Path(__file__).resolve().parent
NAMES = {"claude": "Claude", "chatgpt": "ChatGPT", "gemini": "Gemini"}
NEXT = {"claude": "Start a new session and it is on.",
        "chatgpt": "One step left: ChatGPT runs a plugin's hooks only once you trust them. Open Settings > Hooks, or type /hooks in Codex, and allow LabPalace.",
        "gemini": "Restart Antigravity. If it asks you to review the plugin, approve it."}
_NOT_GEMINIS = {".claude-plugin", ".codex-plugin", "hooks", ".mcp.json"}  # the other agents' versions of the same files


def connect(agents=(), dry_run=False, remove=False) -> int:
    unknown = [a for a in agents if a not in NAMES]
    if unknown:
        print(f"I do not know {', '.join(unknown)}. Choose from: {', '.join(NAMES)}.", file=sys.stderr)
        return 1
    found, failed = _installed(), 0
    chosen = [a for a in NAMES if a in (agents or found)]
    if not any(found.get(a) for a in chosen):
        print("I could not find " + (" or ".join(NAMES[a] for a in chosen) or "Claude, ChatGPT or Gemini") + " on this machine.", file=sys.stderr)
        return 1
    folder = store.home() / "plugin"
    if not remove:
        _say(dry_run, f"copy the plugin to {folder}")
        if not dry_run:
            _pack(folder)
    for agent in chosen:
        if not found.get(agent):
            print(f"  {NAMES[agent]}: not found on this machine.")
            continue
        try:
            _gemini(folder, dry_run, remove) if agent == "gemini" else _run(agent, found[agent], folder, dry_run, remove)
        except (OSError, RuntimeError) as error:
            print(f"  {NAMES[agent]}: that did not work. {error}", file=sys.stderr)
            failed = 1
            continue
        if not dry_run:
            print(f"  {NAMES[agent]}: {'disconnected.' if remove else 'connected. ' + NEXT[agent]}")
    if remove and not agents and not dry_run and not failed and _ours(folder / "labpalace"):
        shutil.rmtree(folder)
    return failed


def _installed() -> dict:
    """Where each agent's installer is. Desktop apps do not put theirs on the PATH."""
    def tool(*places):
        return next((hit for place in places if (hit := shutil.which(os.path.expanduser(place)))), None)

    apps = [folder for name in ("antigravity", "antigravity-cli", "antigravity-ide") if (folder := Path.home() / ".gemini" / name).is_dir()]
    found = {"claude": tool("claude", "~/.local/bin/claude", "~/.claude/local/claude"),
             "chatgpt": tool("codex", "/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex", "/Applications/Codex.app/Contents/Resources/codex"),
             "gemini": str(apps[0]) if apps else None}
    return {agent: place for agent, place in found.items() if place}


def _say(dry_run, text) -> None:
    if dry_run:
        print(f"  Would {text}")


def _ours(folder: Path) -> bool:
    try:
        return json.loads((folder / "plugin.json").read_text())["name"] == "labpalace"
    except (OSError, ValueError, KeyError):
        return False


def _copy(target: Path, without=frozenset()) -> None:
    """Swap in a fresh copy of the package. Never replaces a folder that is not ours."""
    if target.exists() and not _ours(target):
        raise RuntimeError(f"{target} exists and is not LabPalace, so I left it alone.")
    fresh = target.with_name(f".{target.name}-{os.getpid()}")
    shutil.copytree(SOURCE, fresh, ignore=lambda at, names: {n for n in names if n == "__pycache__" or (Path(at) == SOURCE and n in without)})
    if not _python_is_ready():
        for path in (p for p in fresh.rglob("*.json") if "python3" in p.read_text(encoding="utf-8")):
            path.write_text(_with_python(path.read_text(encoding="utf-8"), sys.executable), encoding="utf-8")
    if target.exists():
        shutil.rmtree(target)
    fresh.rename(target)


def _python_is_ready() -> bool:
    """Agents started from the dock see a short PATH. If python3 is not on it, name this Python in full instead."""
    return os.name != "nt" and shutil.which("python3", path="/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin") is not None


def _with_python(text: str, python: str) -> str:
    def swap(value):
        if isinstance(value, dict):
            return {k: swap(v) for k, v in value.items()}
        if isinstance(value, list):
            return [swap(v) for v in value]
        if value == "python3":
            return python
        return f'"{python}"{value[7:]}' if isinstance(value, str) and value.startswith("python3 ") else value
    return json.dumps(swap(json.loads(text)), indent=2, ensure_ascii=False) + "\n"


def _pack(folder: Path) -> None:
    """A tiny marketplace holding one plugin, laid out the way both Claude and ChatGPT look for it."""
    folder.mkdir(parents=True, exist_ok=True)
    _copy(folder / "labpalace")
    entry = {"name": "labpalace", "source": "./labpalace"}
    listing = {".claude-plugin/marketplace.json": {"name": "labpalace", "description": "LabPalace, installed from this computer.", "owner": {"name": "LabPalace"}, "plugins": [entry]},
               ".agents/plugins/marketplace.json": {"name": "labpalace", "interface": {"displayName": "LabPalace"}, "plugins": [{
                   "name": "labpalace", "source": {"source": "local", "path": "./labpalace"}, "policy": {"installation": "AVAILABLE", "authentication": "ON_INSTALL"},
                   "category": "Productivity"}]}}
    for name, content in listing.items():
        (folder / name).parent.mkdir(parents=True, exist_ok=True)
        (folder / name).write_text(json.dumps(content, indent=2) + "\n", encoding="utf-8")


def _run(agent, tool, folder, dry_run, remove) -> None:
    add, drop = ("install", "uninstall") if agent == "claude" else ("add", "remove")
    steps = [["plugin", drop, "labpalace@labpalace"], ["plugin", "marketplace", "remove", "labpalace"]] if remove else \
            [["plugin", "marketplace", "add", str(folder)], ["plugin", add, "labpalace@labpalace"]]
    for step in steps:
        _say(dry_run, "run " + " ".join([Path(tool).name, *step]))
        if dry_run:
            continue
        done = subprocess.run([tool, *step], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=120)
        said = done.stdout.decode(errors="replace").strip()
        if done.returncode and "already" not in said.lower() and not (remove and "not " in said.lower()):
            raise RuntimeError(said[-400:] or f"{Path(tool).name} {' '.join(step)} failed.")


def _gemini(folder, dry_run, remove) -> None:
    """Antigravity has no installer to call: a plugin is a folder in the right place."""
    target = Path.home() / ".gemini" / "config" / "plugins" / "labpalace"
    if remove:
        _say(dry_run, f"delete {target}")
        if not dry_run and _ours(target):
            shutil.rmtree(target)
        return
    _say(dry_run, f"copy the plugin to {target}")
    if not dry_run:
        target.parent.mkdir(parents=True, exist_ok=True)
        _copy(target, without=_NOT_GEMINIS)
