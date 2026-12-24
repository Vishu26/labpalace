"""Runs as `python -m labpalace`, and also as a plain file, which is how plugins start it without installing anything."""
import sys

if not __package__:
    import importlib.util
    from pathlib import Path

    folder = Path(__file__).resolve().parent
    spec = importlib.util.spec_from_file_location("labpalace", folder / "__init__.py", submodule_search_locations=[str(folder)])
    module = sys.modules["labpalace"] = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    sys.path[:] = [p for p in sys.path if Path(p or ".").resolve() != folder]  # our mcp.py must not shadow anyone's

from labpalace.cli import main

sys.exit(main())
