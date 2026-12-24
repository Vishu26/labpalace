"""One reader per agent. Each knows where that agent keeps its sessions and how to read one."""
from __future__ import annotations

import re
from datetime import datetime

_STAMP = re.compile(r"(\d{4}-\d\d-\d\d)[T ](\d\d:\d\d:\d\d)(?:[.,](\d+))?\s*(?:Z|([+-]\d\d):?(\d\d))?$", re.I)


def when(stamp):
    """Epoch seconds from an ISO time, or from a number of seconds or milliseconds. A time without a zone is UTC, as agents write it."""
    if not stamp:
        return None
    if isinstance(stamp, (int, float)):
        return stamp / 1000 if stamp > 1e11 else float(stamp)
    found = _STAMP.match(str(stamp).strip())
    if not found:
        return None
    day, clock, fraction, hours, minutes = found.groups()
    return datetime.fromisoformat(f"{day}T{clock}{hours or '+00'}:{minutes or '00'}").timestamp() + float(f"0.{fraction or 0}")
