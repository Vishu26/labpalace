"""Notice decisions in what an agent says, and experiments in what it runs.

Agents can log both explicitly (see mcp.py). This catches the rest, with plain rules and no model
calls, so it is free, private and repeatable. Everything found here is stored with origin "noticed"
next to the exact words it came from, so a wrong guess is easy to spot.
"""
from __future__ import annotations

import re
import shlex

# -- decisions ----------------------------------------------------------------------------------

_WHO = r"(?:I(?:['’]ll| will|['’]m going to|['’]m| am|['’]ve| have|['’]d rather)?|we(?:['’]ll|['’]re| will)?|let['’]s)"
_SOFT = r"(?:\s+(?:now|also|then|therefore|instead|just|only|deliberately|intentionally|first|simply|actually|already|going to))*"
_COMMIT = re.compile(rf"(?:^|(?<=[\s(—–])){_WHO}{_SOFT}\s+(?P<verb>not\s+\w+|\w+)", re.I)
# These are a decision on their own: "I chose X", "Going with X", "The safest option is X".
_FIRM = re.compile(
    rf"(?:^|(?<=[\s(—–])){_WHO}{_SOFT}\s+(?:decid(?:ed|ing) (?:to|on|against)|cho(?:se|osing|sen)|choose|opt(?:ed|ing)? (?:for|to)|settl(?:ed|ing) on|"
    r"go(?:ing)? with|went with|stick(?:ing)? (?:with|to)|switch(?:ed|ing)? (?:\S+ ){0,4}?(?:to|from)|prefer(?:red|ring)?|rul(?:ed|ing) out|"
    r"reject(?:ed|ing)?|abandon(?:ed|ing)?|revert(?:ed|ing)? to)\b"
    r"|^(?:So,?\s+)?(?:Decision:|Going with|Sticking with|Switching to|Opting for|Chose|Decided)\b"
    r"|\b(?:right|better|best|safest|safer|simplest|simpler|cleanest|cleaner|more robust|most robust)\s+(?:\w+\s+){0,2}?"
    r"(?:approach|option|choice|fix|call|design|path|route|move|solution|default|way)\b[^.]{0,80}?\b(?:is|was)\b", re.I)
# These only count when the sentence also gives a reason: "I'll keep X because ...".
_MILD = re.compile(
    r"^(?:not \w+|us(?:e|ed|ing)|keep(?:ing)?|kept|avoid|skip|drop|leav|left|replac|treat|limit|stor(?:e|ed|ing)|ma(?:ke|de|king)|mov(?:e|ed|ing)|split|"
    r"buil|pin|set|sav|remov|add|put|train|freez|froze|chang|rely|relied|h[eo]ld|cap|merg|separat|render|follow|stop|lower|rais|reduc|increas|"
    r"decreas|swap|normali|sampl|weigh|mask|cache|defer|delay|scop|exclud|includ|reus|adopt)", re.I)
_NEXT_STEP = re.compile(r"\b(?:check|pass|verification|look|scan|smoke|inventory|build|tests?|status|screenshot|update you|summary)\b(?=[^.]{0,40}$|[^.]{0,30}\b(?:now|so|to|before|since|because)\b)", re.I)

# Looking around, or reporting on progress, is not a decision however it is phrased.
_STATUS = re.compile(r"^(?:check|inspect|look|verif|confirm|hit|f[oi]und|find|see|saw|spot|poll|re-?run|re-?check|giv|read|review|trac|open|wait|pull|gather|"
                     r"got|get|fetch|monitor|do(?:ing)?$|did$|notic|think|expect|suspect|assum|know|underst|finish|finaliz|complet|continu|(?:a|an|the|at|in|on|still|down|about|done|ready|sorry|glad)$)", re.I)
_ANNOUNCE = re.compile(r"^\w+(?: (?:that|it|this|them|these))? now\b|^us(?:e|ing) .{0,70}?\b(?:skills?|guidance|workflow|instructions|documentation|docs)\b"
                       r"|^\w+ (?:it|that|this|them|these|those)(?: \w+){0,2}$", re.I)  # "Monitoring it" says nothing on its own

_END = r"(?=,|;|\)|\s*[—–]|\bbecause\b|\bsince\b|\bso (?:that|it|the|we|I)\b|\bto (?:avoid|keep)\b|\.\s|[.!]?$)"
_OVER = re.compile(rf",?\s*\b(?:instead of|rather than|as opposed to)\s+(.+?)\s*{_END}|,\s*not\s+(?!only|just|yet|necessarily|to mention)(.+?)\s*{_END}", re.I)
_STRONG_WHY = r"\b(?:because|since|given that|so that|due to)\b|(?<!\bis )(?<!\bwas )\bto (?=(?:avoid|prevent|preserve|ensure|reduce|save|match|keep)\b)"
_WHY = re.compile(rf"[,;:]?\s*(?:{_STRONG_WHY}|\bso (?=(?:it|the|we|you|that|they|this|every|each|no|a|movement)\b)|\bwhich (?=(?:avoids|keeps|means|gives|lets|makes|preserves|prevents)\b)|\s[—–-]\s|[—–])\s*(.+)$", re.I)

# "Just before committing, I changed ..." says when, not why.
_WHEN = re.compile(r"^(?:just |right |only |even )?(?:before|after|while|whilst|once|when|until|during|next|first|then|later|meanwhile|finally|separately|along|if|at|in|on|by|from|as an?|for (?:now|the|this|that|a))\b(?!.*(?:\bso|[.;:—–])$)", re.I)

_NOT_ONE = re.compile(r"\?\s*$|\b(?:if you|you can|you could|you should|you['’]ll|would you|do you want|let me know|want me to|I can|I could|I would|we could|"
                      r"happy to|feel free|unless you|once you|when you)\b", re.I)


def _sentences(text: str):
    text = re.sub(r"```.*?(?:```|\Z)", "\n", text, flags=re.S)
    for line in text.split("\n"):
        line = re.sub(r"^\s*(?:[-*•>]|\d+[.)]|#+)\s+", "", line).strip()
        if not line or line.startswith("|"):
            continue
        line = re.sub(r"\*\*|__|(?<!\w)\*(?=\S)|(?<=\S)\*(?!\w)", "", line)
        line = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", line)
        yield from re.split(r"(?<=[.!?])\s+(?=[A-Z\"'`(])", line)


def decisions_in(text: str) -> list:
    """Find sentences that commit to something. Returns [{chosen, why, alternatives, quote}]."""
    found, seen = [], set()
    for sentence in map(str.strip, _sentences(text or "")):
        if not 24 <= len(sentence) <= 420 or _NOT_ONE.search(sentence):
            continue
        # "The loss is flat, so I'll stop early" puts the reason first. Split it off before reading the rest.
        commit, before, rest = _COMMIT.search(sentence), None, sentence
        if commit and commit.start() > 0:
            lead = sentence[: commit.start()].strip()
            if len(lead) > 12 and re.search(r"(?:[,;:—–]|\bso|\.)$", lead) and not _WHEN.search(lead):
                before = re.sub(r"[\s,;:—–]*(?:\b(?:so|and|but|therefore))?[\s,;:—–]*$", "", lead)
            rest = sentence[commit.start():]
        firm, over, why = _FIRM.search(sentence), _OVER.search(rest), _WHY.search(rest)
        if firm and not commit:
            rest = sentence
        if not firm:
            if not commit or _STATUS.match(commit.group("verb")) or _NEXT_STEP.search(rest):
                continue
            strong = why and re.search(_STRONG_WHY, why.group(0), re.I)
            if not over and not (_MILD.match(commit.group("verb")) and (strong or why or before)):
                continue
        chosen = _WHY.sub("", _OVER.sub(" ", rest))
        if commit:  # "I'll use X" reads better in a list as "Use X"
            chosen = re.sub(rf"^{_WHO}{_SOFT}\s+", "", chosen, flags=re.I)
        chosen = re.sub(r"^(?:Decision:|decided to|deciding to)\s*", "", chosen, flags=re.I).strip(" ,;:.—–-")
        if len(chosen) < 8 or chosen.lower() in seen or _ANNOUNCE.search(chosen):
            continue
        seen.add(chosen.lower())
        reason = re.sub(r"^(?:because|since|that)\s+", "", why.group(1), flags=re.I) if why else before
        found.append({
            "chosen": (chosen[0].upper() + chosen[1:])[:240],
            "alternatives": [next(g for g in over.groups() if g).strip(" ,;:.")] if over else [],
            "why": re.sub(r"^[a-z]+(?=[\s'’,])", lambda m: m.group().capitalize(), reason.strip(" ,;:.")) if reason else None,
            "quote": sentence,
        })
    return found


# -- experiments --------------------------------------------------------------------------------

_WRAPPERS = {"uv", "poetry", "pipenv", "pdm", "hatch", "conda", "mamba", "time", "nohup", "sudo", "env", "caffeinate", "command", "exec", "stdbuf", "nice", "timeout", "srun"}
_INTERPRETERS = re.compile(r"^(?:python[\d.]*|torchrun|accelerate|deepspeed|julia|Rscript|ipython|jupyter)$")
_CHECKS = re.compile(r"^(?:pytest|vitest|jest|mocha|tox|nox|ctest|rspec|phpunit)$")
_KINDS = [("train", r"train|fine[-_]?tun|pretrain|(?:^|_)fit(?:$|_)|distill"), ("sweep", r"sweep|optuna|grid|hparam|hyperparam|ablat|tune"),
          ("eval", r"eval|valid|score|infer|predict|zero[-_]?shot|linear[-_]?prob|retriev"), ("bench", r"bench|perf|profile|latency|speed"),
          ("test", r"^tests?(?:$|[-_:])|[-_:]tests?$")]

_METRIC = (r"(?:(?:train(?:ing)?|val(?:id(?:ation)?)?|test|eval|dev|best|final|mean|avg|average|overall|macro|micro|weighted|balanced|holdout|cv)[\s_/.-]+)*"
           r"(?:loss|acc(?:uracy)?|f1(?:[-_ ]?score)?|auc|auroc|auprc|roc[-_ ]auc|pr[-_ ]auc|map|miou|iou|dice|psnr|ssim|lpips|fid|rmse|mae|mse|mape|"
           r"r2|r\^2|recall|precision|perplexity|ppl|bleu|rouge[-\w]*|wer|cer|top[-_ ]?\d+(?:[-_ ]acc(?:uracy)?)?|reward|sharpe(?:[ _]ratio)?|"
           r"ndcg|mrr|elbo|nll|bpd|latency|throughput|speedup|brier|ece|spearman|pearson|silhouette|perf(?:ormance)?|score)"
           r"(?:@[\d.:]+)?")
_PAIR = re.compile(rf"(?<![\w./-])({_METRIC})[\"']?(?:\s*\([^)]{{0,24}}\))?\s*(?:[:=]\s*|\s+(?=[-+]?\d*\.\d))([-+]?\d+(?:\.\d+)?(?:e[-+]?\d+)?)(?![\w.]*\.py)", re.I)
_STEP = re.compile(r"\b(epoch|step|iter(?:ation)?|round|fold|trial)\b[\"']?\s*[:=#\[(]*\s*(\d+(?:\.\d+)?)", re.I)
_TALLY = re.compile(r"\b(\d+) (passed|failed|skipped|errors?)\b")
_REWRITES = re.compile(r"\.replace\(.*\.write(?:_text)?\(", re.S)
_ANSI = re.compile(r"\x1b\[[0-9;?]*[A-Za-z]")


def _number(text):
    try:
        value = float(text)
    except (TypeError, ValueError):
        return {"true": True, "false": False}.get(str(text).lower(), text)
    return int(value) if value.is_integer() and "." not in str(text) and "e" not in str(text).lower() else value


def _kind(name: str):
    return next((kind for kind, words in _KINDS if re.search(words, name, re.I)), None)


def _program(command: str):
    """The part of a shell line that does the work: (program, its arguments), with cd, VAR=x and wrappers removed."""
    best = None
    for part in re.split(r"&&|\|\||;|\n|(?<!\|)\|(?!\|)", re.sub(r"<<-?\s*['\"]?(\w+)['\"]?.*?^\1$", " -", command, flags=re.S | re.M)):
        try:
            words = shlex.split(part, comments=True)
        except ValueError:
            words = part.split()
        while words and (re.match(r"^\w+=", words[0]) or words[0] in _WRAPPERS):
            head = words.pop(0)
            if head in ("conda", "mamba", "uv", "poetry", "pipenv", "pdm", "hatch", "timeout"):
                while words and (words[0] in ("run", "-n", "-p", "--with", "--name", "--no-capture-output") or words[0].startswith("--") or re.match(r"^\d+[smh]?$", words[0])):
                    if words.pop(0) in ("-n", "-p", "--with", "--name") and words:
                        words.pop(0)
        if not words:
            continue
        program = words[0].rsplit("/", 1)[-1]
        if _INTERPRETERS.match(program) or _CHECKS.match(program) or program in ("make", "npm", "pnpm", "yarn", "bun", "cargo", "go", "just", "sbatch"):
            best = (program, words[1:])  # the last one wins: `make data && python train.py`
    return best


def _flags(words) -> dict:
    """--lr 3e-4, --lr=3e-4, -b 64 and lr=3e-4 all become config."""
    config, i = {}, 0
    while i < len(words):
        word = words[i]
        plain = re.match(r"^[+~]?([A-Za-z_][\w.\-]*)=(.+)$", word)
        if word.startswith("-") and len(word) > 1 and not re.match(r"^-\d", word):
            key, eq, value = word.lstrip("-").partition("=")
            following = words[i + 1] if i + 1 < len(words) else "-"
            if not eq and (not following.startswith("-") or re.match(r"^-\d", following)) and not re.match(r"^[A-Za-z_][\w.]*=", following):
                i += 1
                value = words[i]
            elif not eq:
                value = "true"
            if key:
                config[key.replace("-", "_")] = _number(value)
        elif plain:
            config[plain.group(1)] = _number(plain.group(2))
        i += 1
    return config


def experiment_in(command: str, output: str, ok: bool = True):
    """Decide whether a command was an experiment. Returns {name, kind, config, metrics, points, status} or None."""
    found = _program(command or "")
    if not found or "labpalace" in command.lower():  # looking at this log is not an experiment, and code that uses it logs itself
        return None
    program, words = found
    output = _ANSI.sub("", output or "")
    script = None
    if _CHECKS.match(program):
        name, kind = program, "test"
    elif _INTERPRETERS.match(program):
        i = 0
        while i < len(words):  # find the script or module, past the interpreter's own flags
            if words[i] == "-m" and i + 1 < len(words):
                script, words = words[i + 1], words[i + 2:]
                break
            if words[i] in ("-c", "-"):
                break
            if not words[i].startswith("-") and words[i] not in ("launch", "nbconvert") and not re.match(r"^\d+$", words[i]):
                script, words = words[i], words[i + 1:]
                break
            i += 1
        if not script and _REWRITES.search(command):
            return None  # an agent editing files with a few lines of Python
        if script in ("pip", "venv", "http.server", "json.tool", "py_compile", "build", "twine"):
            return None
        if script in ("pytest", "unittest"):
            name, kind = script, "test"
        else:
            name = re.sub(r"\.(?:py|jl|R|ipynb)$", "", (script or "inline script").rsplit("/", 1)[-1])
            kind = _kind(name)
    else:
        target = next((w for w in words if not w.startswith("-") and w not in ("run", "exec")), "")
        name, kind = f"{program} {target}".strip(), _kind(target)
        if program in ("make", "just", "npm", "pnpm", "yarn", "bun", "sbatch") and not kind:
            return None
        if program in ("cargo", "go") and kind not in ("test", "bench"):
            return None

    metrics, points = {}, []
    if kind == "test":
        for count, word in _TALLY.findall(output):
            metrics[word.rstrip("s") + "s" if word.startswith("error") else word] = int(count)
    else:
        for line in output.splitlines()[-4000:]:
            step = _STEP.search(line)
            for key, value in _PAIR.findall(line[:600]):
                key = re.sub(r"[\s/.-]+", "_", key.strip().lower()).strip("_")
                metrics[key] = float(value)
                if step:
                    points.append((key, float(step.group(2)), float(value)))
    if not metrics and (kind is None or kind == "test"):
        return None  # an ordinary command
    return {"name": name, "kind": kind or "script", "config": {} if kind == "test" else _flags(words),
            "metrics": metrics, "points": points if len(points) > 1 else [], "status": "finished" if ok else "failed"}
