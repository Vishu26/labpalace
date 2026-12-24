"""LabPalace: MLOps for your AI agents. Every experiment and decision they make, on a timeline.

    import labpalace as lab

    run = lab.init("vit-b frozen", config={"lr": 3e-4}, hypothesis="Freezing the encoder costs under 1 point of mAP")
    for step in range(100):
        run.log({"loss": loss, "val_map": val_map}, step=step)
    run.decide("Unfreeze the encoder?", "Keep it frozen", over=["Unfreeze last 2 blocks"], why="+0.3 mAP for 3x the time")
    run.finish("Held: 0.6 points lower, a third of the cost")
"""
from __future__ import annotations

import atexit
import os
import sqlite3
import subprocess
import sys
import threading
import time
import traceback
from collections.abc import Mapping

from . import store

__version__ = "0.2.0"
__all__ = ["init", "decide", "Run"]


def _calling_room() -> tuple:
    """If an agent launched this script, its session id is in the environment: (agent, room)."""
    env = os.environ
    for agent, name in (("claude", "CLAUDE_CODE_SESSION_ID"), ("chatgpt", "CODEX_THREAD_ID"), ("gemini", "GEMINI_SESSION_ID"), ("gemini", "ANTIGRAVITY_CONVERSATION_ID")):
        if env.get(name):
            return agent, env[name]
    return "script", None


def _git() -> str | None:
    try:
        found = subprocess.run(["git", "describe", "--always", "--dirty"], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=3, text=True)
        return found.stdout.strip() or None
    except (OSError, subprocess.SubprocessError):
        return None


class Run:
    """One experiment. Made by init(); also works as `with lab.init(...) as run:`."""

    def __init__(self, name=None, wing=None, config=None, hypothesis=None, kind="train"):
        self._db, self.id, self._waiting, self._saved, self._step, self._done = store.connect_or_outbox(), store.new_id("r"), {}, 0.0, -1, False
        self._lock, self._later, self._troubled, self._process = threading.RLock(), None, False, os.getpid()
        script = os.path.basename(sys.argv[0] or "") or "notebook"
        self.name, self.wing = name or os.path.splitext(script)[0], wing or store.wing_for(os.getcwd()) or "Home"
        self.agent, self.room = _calling_room()
        self.metrics: dict = {}
        self.room = self.room or "script:" + self.id  # started by hand: the run gets a room of its own
        with store.writing(self._db):
            store.open_room(self._db, self.room, wing=self.wing, agent=self.agent, title=self.name, cwd=os.getcwd())
            store.put_run(self._db, id=self.id, room=self.room, wing=self.wing, ts=time.time(), name=self.name, kind=kind, hypothesis=hypothesis, config=_plain(config),
                          command=" ".join(sys.argv), status="running", origin="script", cwd=os.getcwd(), git=_git())
        atexit.register(self._exit)

    def log(self, metrics: dict, step=None) -> None:
        """Record numbers at a step. Steps count up by themselves if you leave them out."""
        with self._lock:
            self._step = self._step + 1 if step is None else step
            for key, value in metrics.items():
                value = float(value)  # also accepts a tensor or numpy scalar
                self._waiting[(key, float(self._step))] = value
                self.metrics[key] = value
            if time.time() - self._saved > 0.5:  # write at most twice a second, so logging never slows training
                self._save()
            elif not self._later:  # what comes in between is written soon after, even if nothing else is logged for an hour
                self._later = threading.Timer(0.5, self._catch_up)
                self._later.daemon = True
                self._later.start()

    def decide(self, question: str, chosen: str, over=(), why: str = None, confidence: float = None) -> str:
        """Record a choice, what it beat, and why."""
        with self._lock:
            return store.put_decision(self._db, wing=self.wing, room=self.room, question=question, chosen=chosen, alternatives=[over] if isinstance(over, str) else list(over),
                                      why=why, confidence=confidence, evidence=[self.id], origin="reported", decider=self.agent if self.agent != "script" else "you")

    def finish(self, conclusion: str = None, status: str = "finished") -> None:
        if not self._done:
            self._done = True
            self._save(status=status, conclusion=conclusion)

    def _save(self, **more) -> None:
        with self._lock:
            try:
                with store.writing(self._db):
                    store.put_run(self._db, points=[(k, s, v) for (k, s), v in self._waiting.items()], id=self.id, metrics=self.metrics or None, ended=time.time(), **more)
                    self._db.execute("UPDATE rooms SET ended=? WHERE id=? AND source IS NULL", (time.time(), self.room))
                self._waiting = {}
            except sqlite3.Error as why:  # a full disk, for example: the training goes on, and the numbers wait for the next time
                if not self._troubled:
                    self._troubled = True
                    print(f"labpalace: {self.name!r} cannot be saved right now: {why}", file=sys.stderr)
            self._saved = time.time()

    def _catch_up(self) -> None:
        with self._lock:
            self._later = None
            if self._waiting:
                self._save()

    def _exit(self) -> None:
        """The script ended without calling finish(): work out whether it crashed."""
        if os.getpid() != self._process:
            return  # a copy of the script (a fork) ended, not the script
        crash = getattr(sys, "last_value", None)
        self.finish("".join(traceback.format_exception_only(type(crash), crash)).strip() if crash else None, "failed" if crash else "finished")

    def __enter__(self):
        return self

    def __exit__(self, kind, error, _):
        self.finish("".join(traceback.format_exception_only(kind, error)).strip() if kind else None, "failed" if kind else "finished")


def _plain(config):
    """Accept a dict, a Hydra config, an argparse Namespace, a dataclass, or anything else with attributes."""
    if config is None or isinstance(config, Mapping):
        return config and dict(config)
    return {k: v for k, v in (vars(config) if hasattr(config, "__dict__") else dict(config)).items() if not k.startswith("_")}


def init(name: str = None, *, wing: str = None, config=None, hypothesis: str = None, kind: str = "train") -> Run:
    """Start an experiment. The wing (project) defaults to the git repository you are in."""
    return Run(name, wing, config, hypothesis, kind)


def decide(question: str, chosen: str, over=(), why: str = None, wing: str = None, confidence: float = None) -> str:
    """Record a choice that is not part of any run."""
    (agent, room), db, key = _calling_room(), store.connect_or_outbox(), store.new_id("d")
    room, wing = room or "script:" + key, wing or store.wing_for(os.getcwd()) or "Home"
    with store.writing(db):
        store.open_room(db, room, wing=wing, agent=agent, title=question, cwd=os.getcwd())
        return store.put_decision(db, id=key, wing=wing, room=room, question=question, chosen=chosen, alternatives=[over] if isinstance(over, str) else list(over),
                                  why=why, confidence=confidence, origin="reported", decider=agent if agent != "script" else "you")
