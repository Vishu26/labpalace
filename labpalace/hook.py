"""What agents run at the start and end of a turn. It must be quick, and it must never get in the way.

At the start of a session it hands the agent this project's recent decisions. After each turn it starts a
separate process to read the transcript, so the agent waits a tenth of a second rather than for the reading.
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import time
from pathlib import Path

from . import store

_FRESH = {"startup", "clear", "compact", "fork", None}  # a resumed session still has the note from last time


def main(agent: str) -> int:
    answer = {}
    try:
        given = json.loads(sys.stdin.read() or "{}")
        event = given.get("hook_event_name") or given.get("hookEventName") or ""
        if event == "SessionStart":
            if given.get("source") in _FRESH:
                note = wake((given.get("workspacePaths") or [given.get("cwd") or os.getcwd()])[0])
                answer = ({"injectSteps": [{"systemMessage": {"systemMessage": note}}]} if agent == "gemini" else
                          {"hookSpecificOutput": {"hookEventName": event, "additionalContext": note}})
        elif agent == "gemini":
            read_later(agent)  # the path it gives differs between its apps, and finding what changed takes no time
        else:
            for path in {given.get("transcript_path"), given.get("agent_transcript_path")} - {None, ""}:
                read_later(agent, path)
    except Exception as error:  # a broken log must not break the session it is logging
        try:
            with open(store.home() / "hook.log", "a") as log:
                log.write(f"{time.strftime('%F %T')} {agent}: {type(error).__name__}: {error}\n")
        except OSError:
            pass
    if answer or agent == "gemini":  # Antigravity wants an object every time, the others only when there is something to say
        print(json.dumps(answer))
    return 0


def read_later(agent: str, path: str = None) -> None:
    """Transcripts are written a moment after the hook fires, hence the short wait."""
    subprocess.Popen([sys.executable, str(Path(__file__).with_name("__main__.py")), "mine", "--agent", agent, "--after", "1.5", *(["--path", path] if path else [])],
                     stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)


def wake(cwd: str) -> str:
    wing = store.wing_for(cwd)
    lines = [f"LabPalace is recording this session's experiments and decisions for the user{f' (project: {wing})' if wing else ''}.",
             "When you choose between real alternatives, call log_decision with what you turned down and why. When you run or finish an experiment, "
             "call log_experiment with its config, metrics and conclusion. Before reopening a settled question, call recall."]
    if wing:
        # Only decisions someone recorded on purpose. Guesses read from old transcripts stay out of new sessions.
        rows = store.connect().execute("SELECT id, question, chosen, why, outcome FROM decisions WHERE wing=? AND origin IN ('reported', 'asked') "
                                       "AND outcome IS NOT 'reversed' ORDER BY ts DESC LIMIT 6", (wing,)).fetchall()
        if rows:
            lines.append("Earlier decisions in this project, for reference:")
            lines += [_one_line(f"- [{r['id']}] {r['question'] or ''} {r['chosen']}" + (f" ({r['why']})" if r["why"] else "")) for r in rows]
    return "\n".join(lines)


def _one_line(text: str) -> str:
    text = " ".join(text.split())
    return text if len(text) <= 240 else text[:239] + "…"
