"""Transcripts in, sessions out: what the readers understand, what the rules notice, and that nothing is ever doubled."""
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from labpalace import store
from labpalace.mine import mine
from labpalace.notice import decisions_in, experiment_in
from labpalace.readers import when


class Palace(unittest.TestCase):
    """A throwaway home folder with an empty palace in it."""

    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.user = Path(self.folder.name).resolve()
        self.patch = mock.patch.dict(os.environ, {"HOME": str(self.user), "LABPALACE_HOME": str(self.user / "palace"), "LABPALACE_OUTBOX": str(self.user / "outbox")})
        self.patch.start()
        for name in ("CLAUDE_CONFIG_DIR", "CODEX_HOME", "CLAUDE_CODE_SESSION_ID", "CODEX_THREAD_ID", "CLAUDE_PROJECT_DIR"):
            os.environ.pop(name, None)
        self.project = self.user / "Projects" / "trees"
        (self.project / ".git").mkdir(parents=True)
        self.db = store.connect()

    def tearDown(self):
        self.db.close()
        self.patch.stop()
        self.folder.cleanup()

    def all(self, sql, *args):
        return [dict(r) for r in self.db.execute(sql, args)]

    def one(self, sql, *args):
        return self.all(sql, *args)[0]

    # -- small transcripts, in each agent's own format --

    def claude(self, *lines, session="c1", mode="w"):
        path = self.user / ".claude" / "projects" / "-trees" / f"{session}.jsonl"
        path.parent.mkdir(parents=True, exist_ok=True)
        with open(path, mode) as f:
            for n, line in enumerate(lines):
                f.write(json.dumps({"uuid": f"{session}-{mode}{n}", "timestamp": f"2026-12-01T10:{n:02d}:00.000Z", "cwd": str(self.project), "gitBranch": "main", **line}) + "\n")
        return path


def says(text):
    return {"type": "assistant", "message": {"id": "m" + str(len(text)), "model": "claude-x", "content": [{"type": "text", "text": text}], "usage": {"input_tokens": 10, "output_tokens": 5}}}


def calls(tool, id, **given):
    return {"type": "assistant", "message": {"id": "m" + id, "model": "claude-x", "content": [{"type": "tool_use", "id": id, "name": tool, "input": given}]}}


def returns(id, text, **more):
    return {"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": id, "content": text, **({"is_error": True} if more.pop("error", False) else {})}]}, **more}


def asks(text):
    return {"type": "user", "message": {"content": text}}


class Claude(Palace):
    def test_a_session_becomes_a_room(self):
        self.claude(asks("Which loss should we use?"),
                    says("I'll use Huber loss instead of MSE because the outliers dominate the gradient."),
                    calls("Bash", "t1", command="python train.py --loss huber --lr 0.001", description="Train with Huber"),
                    returns("t1", "epoch 1 loss 0.9 val_rmse 4.2\nepoch 2 loss 0.5 val_rmse 3.1\n"),
                    {"type": "ai-title", "aiTitle": "Pick a loss"})
        self.assertEqual(mine(self.db)["read"], 1)
        room = self.one("SELECT * FROM rooms")
        self.assertEqual((room["title"], room["wing"], room["agent"], room["branch"]), ("Pick a loss", "trees", "claude", "main"))
        self.assertEqual((room["started"], room["ended"]), (when("2026-12-01T10:00:00Z"), when("2026-12-01T10:03:00Z")))
        decision = self.one("SELECT * FROM decisions")
        self.assertEqual((decision["chosen"], json.loads(decision["alternatives"]), decision["origin"]), ("Use Huber loss", ["MSE"], "noticed"))
        self.assertIn("outliers", decision["why"])
        run = self.one("SELECT * FROM runs")
        self.assertEqual((run["name"], run["kind"], json.loads(run["config"])), ("train", "train", {"loss": "huber", "lr": 0.001}))
        self.assertEqual([p["value"] for p in self.all("SELECT value FROM points WHERE key='val_rmse' ORDER BY step")], [4.2, 3.1])

    def test_reading_again_adds_only_what_is_new(self):
        path = self.claude(asks("Start"), says("Going with a random forest rather than a neural net, since we have 400 rows."))
        mine(self.db)
        before = self.one("SELECT COUNT(*) n FROM events")["n"]
        self.assertEqual(mine(self.db)["read"], 0)
        with open(path, "a") as f:
            f.write('{"type": "user", "uuid": "half')  # still being written
        mine(self.db)
        self.assertEqual(self.one("SELECT COUNT(*) n FROM events")["n"], before)
        with open(path, "a") as f:
            f.write('-line", "timestamp": "2026-12-01T11:00:00Z", "message": {"content": "And now the test set"}}\n')
        mine(self.db)
        self.assertEqual(self.one("SELECT COUNT(*) n FROM events")["n"], before + 1)
        self.assertEqual(self.one("SELECT COUNT(*) n FROM decisions")["n"], 1)

    def test_your_own_answers_are_decisions(self):
        question = {"question": "Which metric?", "options": [{"label": "RMSE", "description": "Same units as height"}, {"label": "MAE"}]}
        self.claude(asks("Plan it"), calls("AskUserQuestion", "q1", questions=[question]),
                    returns("q1", "answered", toolUseResult={"questions": [question], "answers": {"Which metric?": "RMSE"}}))
        mine(self.db)
        d = self.one("SELECT * FROM decisions")
        self.assertEqual((d["question"], d["chosen"], json.loads(d["alternatives"]), d["why"], d["decider"], d["origin"]),
                         ("Which metric?", "RMSE", ["MAE"], "Same units as height", "you", "asked"))

    def test_a_helper_belongs_to_the_session_that_sent_it(self):
        self.claude(asks("Look into it"), calls("Agent", "a1", description="Survey losses", prompt="..."))
        helper = self.user / ".claude" / "projects" / "-trees" / "c1" / "subagents" / "agent-h1.jsonl"
        helper.parent.mkdir(parents=True)
        helper.write_text(json.dumps({"uuid": "h", "type": "user", "isSidechain": True, "timestamp": "2026-12-01T10:05:00Z", "cwd": "/tmp", "message": {"content": "Survey"}}) + "\n")
        helper.with_suffix(".meta.json").write_text('{"description": "Survey losses"}')
        mine(self.db)
        mine(self.db)
        room = self.one("SELECT * FROM rooms WHERE id='agent-h1'")
        self.assertEqual((room["parent"], room["title"]), ("c1", "Survey losses"))

    def test_an_inline_script_is_named_after_its_purpose(self):
        code = "python3 - <<'EOF'\nprint('val_acc', 0.81)\nEOF"
        self.claude(asks("Try it"), calls("Bash", "t1", command=code, description="Fit a quick baseline"), returns("t1", "val_acc 0.81"), calls("Bash", "t2", command=code), returns("t2", "val_acc 0.81"))
        mine(self.db)
        self.assertEqual([r["name"] for r in self.all("SELECT name FROM runs ORDER BY ts")], ["Fit a quick baseline", "inline script"])

    def test_secrets_never_reach_the_palace(self):
        key = "sk-ant-" + "a1B2" * 12
        self.claude(asks(f"Use {key}"), calls("Bash", "t1", command=f"API_KEY={key[7:]} python train.py"), returns("t1", "password: hunter2hunter2x"))
        mine(self.db)
        everything = " ".join(str(v) for t in ("rooms", "events", "decisions", "runs", "search") for r in self.all(f"SELECT * FROM {t}") for v in r.values())
        for secret in (key, key[7:], "hunter2hunter2x"):
            self.assertNotIn(secret, everything)

    def test_a_failed_run_is_kept_as_failed(self):
        self.claude(asks("Go"), calls("Bash", "t1", command="python train.py --lr 1"), returns("t1", "step 1 loss 2.0\nstep 2 loss 90.0\nRuntimeError: nan", error=True))
        mine(self.db)
        self.assertEqual(self.one("SELECT status FROM runs")["status"], "failed")


class ChatGPT(Palace):
    def rollout(self, *payloads, paginated=True):
        thread = "0199aaaa-bbbb-7ccc-8ddd-eeeeffff0001"
        path = self.user / ".codex" / "sessions" / "2026" / "12" / "01" / f"rollout-2026-12-01T10-00-00-{thread}.jsonl"
        path.parent.mkdir(parents=True, exist_ok=True)
        head = {"type": "session_meta", "payload": {"id": thread, "cwd": str(self.project), "source": "vscode", "history_mode": "paginated" if paginated else None}}
        path.write_text("".join(json.dumps({"timestamp": f"2026-12-01T10:{n:02d}:00Z", **p}) + "\n" for n, p in enumerate([head, *payloads])))
        return thread

    def test_structured_sessions(self):
        item = lambda **i: {"type": "event_msg", "payload": {"type": "item_completed", "started_at_ms": 1796119200000, "completed_at_ms": 1796119260000, "item": i}}
        thread = self.rollout(item(type="UserMessage", id="u", content=[{"type": "text", "text": "Make it faster"}]),
                              item(type="AgentMessage", id="a", content=[{"type": "text", "text": "I'll switch to int8 rather than pruning because it needs no retraining."}]),
                              item(type="CommandExecution", id="c", command=["bash", "-lc", "python bench.py --bits 8"], aggregated_output="latency: 41.5\naccuracy: 0.91", exit_code=0),
                              item(type="FileChange", id="f", changes={str(self.project / "a.py"): {"unified_diff": "+1"}}, status="completed"))
        mine(self.db)
        self.assertEqual(self.one("SELECT id, wing, agent FROM rooms"), {"id": thread, "wing": "trees", "agent": "chatgpt"})
        self.assertEqual([e["kind"] + ":" + str(e["verb"]) for e in self.all("SELECT kind, verb FROM events ORDER BY seq")], ["prompt:None", "say:None", "act:run", "act:edit"])
        self.assertEqual(json.loads(self.one("SELECT metrics FROM runs")["metrics"]), {"latency": 41.5, "accuracy": 0.91})
        self.assertEqual(self.one("SELECT chosen FROM decisions")["chosen"], "Switch to int8")

    def test_older_sessions(self):
        say = lambda role, text, id: {"type": "response_item", "payload": {"type": "message", "role": role, "id": id, "content": [{"type": "text", "text": text}]}}
        self.rollout(say("user", "<environment_context>x</environment_context>", "1"), say("user", "Train it", "2"),
                     {"type": "response_item", "payload": {"type": "function_call", "name": "shell", "call_id": "k", "arguments": json.dumps({"command": ["bash", "-lc", "python train.py"]})}},
                     {"type": "response_item", "payload": {"type": "function_call_output", "call_id": "k", "output": "loss: 0.25"}}, paginated=False)
        mine(self.db)
        self.assertEqual([e["input"] for e in self.all("SELECT input FROM events ORDER BY seq")], ["Train it", "python train.py"])
        self.assertEqual(json.loads(self.one("SELECT metrics FROM runs")["metrics"]), {"loss": 0.25})


class Gemini(Palace):
    def test_antigravity_transcript(self):
        logs = self.user / ".gemini" / "antigravity" / "brain" / "chat-1" / ".system_generated" / "logs"
        logs.mkdir(parents=True)
        step = lambda n, **d: json.dumps({"step_index": n, "created_at": f"2026-12-01T10:0{n}:00Z", **d})
        (logs / "transcript.jsonl").write_text("cut short\n")
        (logs / "transcript_full.jsonl").write_text("\n".join([
            step(0, type="USER_INPUT", source="USER", content="<USER_REQUEST>Compare encoders</USER_REQUEST>"),
            step(1, type="PLANNER_RESPONSE", source="MODEL", content="I'll go with ViT-B over ResNet since it scores higher.", tool_calls=[{"name": "run_command", "args": {"CommandLine": "python eval.py"}}]),
            step(2, type="RUN_COMMAND", source="MODEL", status="DONE", content="val_acc: 0.88")]) + "\n")
        mine(self.db, only="gemini")
        self.assertEqual(self.one("SELECT id, agent FROM rooms"), {"id": "chat-1", "agent": "gemini"})
        self.assertEqual(json.loads(self.one("SELECT metrics FROM runs")["metrics"]), {"val_acc": 0.88})
        self.assertEqual(len(self.all("SELECT 1 FROM decisions")), 1)

    def test_an_encrypted_chat_still_gives_its_plan(self):
        chat = self.user / ".gemini" / "antigravity" / "brain" / "chat-2"
        chat.mkdir(parents=True)
        (chat / "implementation_plan.md").write_text("# Implementation Plan - Late fusion\n\nKeep radar in its own encoder.\n")
        mine(self.db, only="gemini")
        self.assertEqual(self.one("SELECT title FROM rooms")["title"], "Late fusion")
        self.assertEqual(self.one("SELECT origin, why FROM decisions"), {"origin": "plan", "why": "Keep radar in its own encoder."})


class Times(unittest.TestCase):
    def test_every_way_agents_write_a_time(self):
        for stamp, extra in {"2026-12-24T03:14:16Z": 0, "2026-12-24T03:14:16.644Z": 0.644, "2026-12-24T03:14:16.644123456Z": 0.644123456, "2026-12-24T03:14:16+00:00": 0,
                             "2026-12-23T21:14:16.5-06:00": 0.5, "2026-12-24 03:14:16": 0, 1798082056: 0, 1798082056644: 0.644}.items():
            with self.subTest(stamp):
                self.assertAlmostEqual(when(stamp), 1798082056 + extra, places=5)
        self.assertEqual([when(x) for x in (None, "", "soon", "2026-12-24")], [None] * 4)


class Rules(unittest.TestCase):
    def test_choices_are_noticed(self):
        for said, chosen in {
            "I'll use AdamW instead of SGD because the batches are small.": "Use AdamW",
            "Going with 10 km blocks rather than random tiles.": "Going with 10 km blocks",
            "The loss is flat, so I'm going to stop early to avoid overfitting.": "Stop early",
            "We decided to drop the NIR band because it is noisy at dawn.": "Drop the NIR band",
        }.items():
            with self.subTest(said):
                self.assertEqual([d["chosen"] for d in decisions_in(said)], [chosen])

    def test_progress_reports_are_not(self):
        for said in ("I'll check the logs now to see what happened.", "I'm using the website-building guidance so that it stays consistent.",
                     "Let me read the config first because it matters.", "Do you want me to use AdamW instead of SGD?", "If you prefer, I can use SGD instead of AdamW.",
                     "Two gaps remain: the schema (I fetched the walkthrough page, not the reference) and the hooks.", "I'm monitoring it rather than starting a duplicate run."):
            with self.subTest(said):
                self.assertEqual(decisions_in(said), [])

    def test_experiments_are_noticed(self):
        found = experiment_in("cd x && CUDA_VISIBLE_DEVICES=0 uv run python -m src.train model=vit --lr=3e-4 --amp", "Epoch 1: val/mAP=0.31\nEpoch 2: val/mAP=0.44")
        self.assertEqual((found["name"], found["kind"], found["config"]), ("src.train", "train", {"model": "vit", "lr": 0.0003, "amp": True}))
        self.assertEqual(found["points"], [("val_map", 1.0, 0.31), ("val_map", 2.0, 0.44)])
        self.assertEqual(experiment_in("pytest -q", "12 passed, 1 failed in 3s", False)["metrics"], {"passed": 12, "failed": 1})

    def test_ordinary_commands_are_not(self):
        for command in ("ls -la", "git status", "python -m http.server", "npm run dev", "python setup.py", "cat results.txt"):
            with self.subTest(command):
                self.assertIsNone(experiment_in(command, "ok"))
        for command in ("python3 -m labpalace recall huber", "python3 - <<'EOF'\nimport labpalace as lab\nEOF",
                        "python3 - <<'EOF'\ns = open('a.py').read().replace('lr=1', 'lr=2')\nopen('a.py', 'w').write(s)\nEOF"):
            with self.subTest(command):
                self.assertIsNone(experiment_in(command, "val_acc: 0.81"))
        self.assertIsNotNone(experiment_in("python3 - <<'EOF'\nmodel.fit(X, y); json.dump(r, open('r.json', 'w'))\nEOF", "val_acc: 0.81"))


if __name__ == "__main__":
    unittest.main()
