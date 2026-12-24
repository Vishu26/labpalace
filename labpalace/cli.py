"""The `labpalace` command."""
from __future__ import annotations

import argparse
import os
import sys
import time
import webbrowser

from . import __version__, store


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(prog="labpalace", description="MLOps for your AI agents. Every experiment and decision Claude, ChatGPT and Gemini make, logged on a timeline you can explore and present.")
    parser.add_argument("--version", action="version", version=f"labpalace {__version__}")
    commands = parser.add_subparsers(dest="command", metavar="command")

    def command(name, help, *options):
        sub = commands.add_parser(name, help=help, description=help)
        for flags, settings in options:
            sub.add_argument(*flags, **settings)

    site = [(["--port"], {"type": int, "default": 4177}), (["--no-browser"], {"action": "store_true", "help": "print the link instead of opening it"})]
    command("open", "read new sessions and open your timeline (the default)", *site)
    command("demo", "look around a timeline filled with sample data", *site)
    command("mine", "read new sessions without opening anything", (["--agent"], {"choices": ["claude", "chatgpt", "gemini"]}),
            (["--path"], {"help": "read one transcript"}), (["--after"], {"type": float, "default": 0, "help": argparse.SUPPRESS}))
    command("connect", "set up live capture and logging in your agents", (["agent"], {"nargs": "*", "metavar": "agent", "help": "claude, chatgpt or gemini; all that are installed if left out"}),
            (["--dry-run"], {"action": "store_true", "help": "show what would change, and change nothing"}), (["--remove"], {"action": "store_true", "help": "undo it"}))
    command("recall", "search past decisions and experiments", (["query"], {"nargs": "+"}), (["--wing"], {"help": "limit to one project"}))
    command("merge", "bring in what another machine recorded (a copy of its palace.db)", (["file"], {}))
    command("mcp", "run the MCP server (agents start this)")
    command("hook", "handle an agent's hook (agents start this)", (["agent"], {"choices": ["claude", "chatgpt", "gemini"]}))
    argv = sys.argv[1:] if argv is None else list(argv)
    if not argv or argv[0] not in ("-h", "--help", "--version") and argv[0].startswith("-"):
        argv.insert(0, "open")  # plain `labpalace`, with or without options
    args = parser.parse_args(argv)

    if args.command == "hook":
        from .hook import main as hook
        return hook(args.agent)
    if args.command == "mcp":
        from .mcp import Server
        Server().serve()
        return 0
    if args.command == "connect":
        from .connect import connect
        return connect(args.agent, args.dry_run, args.remove)
    if args.command == "demo":
        return _demo(args)
    if args.command == "mine":
        time.sleep(args.after)
        found = _mine(args.agent, args.path)
        print(f"Read {_count(found['read'], 'session')} with something new.")
        return 0
    if args.command == "recall":
        from .mcp import recall
        print("\n\n".join(recall(store.connect(), " ".join(args.query), args.wing)) or "Nothing recorded matches that.")
        return 0
    if args.command == "merge":
        if not os.path.isfile(args.file):
            print(f"There is no file at {args.file}.", file=sys.stderr)
            return 1
        counts = store.merge(store.connect(), args.file)
        print(f"Brought in {_count(counts['rooms'], 'session')}, {_count(counts['decisions'], 'decision')} and {_count(counts['runs'], 'experiment')}.")
        return 0
    return _open(args.port, args.no_browser)


def _count(n: int, word: str) -> str:
    return f"{n:,} {word}{'s' * (n != 1)}"


def _mine(agent=None, path=None, say=False) -> dict:
    from .mine import mine
    seen = [0]

    def progress(name, source):
        seen[0] += 1
        print(f"\r  Reading sessions: {seen[0]}", end="", flush=True)

    found = mine(store.connect(), only=agent, path=path, progress=progress if say and sys.stdout.isatty() else None)
    if seen[0]:
        print("\r" + " " * 40 + "\r", end="")
    if found["locked"] and say:
        print(f"  {found['locked']} older ChatGPT sessions are compressed. To include them: pip install zstandard")
    return found


def _open(port, quiet, follow=True) -> int:
    from .server import serve
    if follow:
        _mine(say=True)
    server, link = serve(port, follow)
    print(f"  Your timeline is open at {link}\n  Press Ctrl+C to close it.", flush=True)
    if not quiet:
        webbrowser.open(link)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print()
    return 0


def _demo(args) -> int:
    from .demo import build
    os.environ["LABPALACE_HOME"] = str(store.home() / "sample-palace")
    fresh = store.home() / "palace.db"
    for old in store.home().glob("palace.db*"):
        old.unlink()
    db = store.connect(fresh)
    with store.writing(db):
        build(db)
    (store.home() / "sample").touch()
    return _open(args.port, args.no_browser, follow=False)
