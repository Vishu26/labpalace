"""The parts agents, scripts and browsers talk to, run as the real processes they are."""
import http.client
import io
import json
import os
import re
import subprocess
import sys
import textwrap
import threading
import time
import unittest
from pathlib import Path
from unittest import mock

from labpalace import hook, store
from labpalace.mine import mine
from tests.test_reading import Palace, asks, calls, returns, says

PACKAGE = Path(store.__file__).parent
MAIN = str(PACKAGE / "__main__.py")


def wait_for(check, seconds=8):
    end = time.time() + seconds
    while time.time() < end:
        found = check()
        if found:
            return found
        time.sleep(0.05)
    raise AssertionError("timed out")


class Mcp(Palace):
    def talk(self, *messages, client="claude-code", env=None, cwd=None):
        """Start the server the way an agent does, send it lines, and return its replies."""
        sent = [{"jsonrpc": "2.0", "id": 0, "method": "initialize", "params": {"protocolVersion": "2025-06-18", "clientInfo": {"name": client}}},
                {"jsonrpc": "2.0", "method": "notifications/initialized"}, *({"jsonrpc": "2.0", "id": n + 1, **m} for n, m in enumerate(messages))]
        done = subprocess.run([sys.executable, MAIN, "mcp"], input="\n".join(map(json.dumps, sent)) + "\n", stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
                              cwd=cwd or self.project, env={**os.environ, **(env or {})}, timeout=20)
        self.assertEqual(done.stderr, "")
        return [json.loads(line) for line in done.stdout.splitlines()]

    def call(self, tool, meta=None, /, **given):
        return {"method": "tools/call", "params": {"name": tool, "arguments": given, **({"_meta": meta} if meta else {})}}

    def text(self, reply):
        return reply["result"]["content"][0]["text"]

    def test_handshake_and_tools(self):
        hello, tools = self.talk({"method": "tools/list"})
        self.assertEqual((hello["result"]["protocolVersion"], hello["result"]["serverInfo"]["name"]), ("2025-06-18", "labpalace"))
        self.assertEqual([t["name"] for t in tools["result"]["tools"]], ["log_decision", "log_experiment", "log_metrics", "log_outcome", "recall"])
        self.assertEqual([t["name"] for t in tools["result"]["tools"] if "anthropic/alwaysLoad" in t["_meta"]], ["log_decision", "log_experiment"])

    def test_an_experiment_from_start_to_outcome(self):
        _, begun = self.talk(self.call("log_experiment", name="vit, frozen", config={"lr": 0.001}, hypothesis="Beats ResNet"))
        run = re.search(r"r[0-9a-f]{10}", self.text(begun)).group()
        self.assertEqual(self.one("SELECT status, wing FROM runs"), {"status": "running", "wing": "trees"})
        _, *replies = self.talk(self.call("log_metrics", id=run, points=[{"step": 1, "loss": 0.9}, {"step": 2, "loss": 0.4}]),
                                self.call("log_experiment", id=run, metrics={"val_rmse": 3.7}, conclusion="It does"),
                                self.call("log_decision", question="Which encoder?", chosen="ViT, frozen", alternatives=["ResNet"], why="3.7 against 4.1", evidence=[run], confidence=0.8))
        self.assertFalse(any(r["result"]["isError"] for r in replies))
        row = self.one("SELECT status, config, metrics, conclusion FROM runs")
        self.assertEqual((row["status"], json.loads(row["metrics"]), json.loads(row["config"])), ("finished", {"loss": 0.4, "val_rmse": 3.7}, {"lr": 0.001}))
        old = re.search(r"d[0-9a-f]{10}", self.text(replies[-1])).group()
        _, found, changed, noted = self.talk(self.call("recall", query="encoder"), self.call("log_decision", question="Which encoder?", chosen="DINOv2", why="3.4", supersedes=old, decided_by="user"),
                                             self.call("log_outcome", id=run.replace("r", "d", 1), outcome="held"))
        self.assertIn("Over: ResNet", self.text(found))
        self.assertEqual(self.one("SELECT outcome FROM decisions WHERE id=?", old)["outcome"], "reversed")
        self.assertEqual(self.one("SELECT decider, origin FROM decisions WHERE chosen='DINOv2'"), {"decider": "you", "origin": "asked"})
        self.assertTrue(noted["result"]["isError"])  # no such decision: the agent is told, and nothing breaks

    def test_mistakes_get_an_answer(self):
        _, missing, unknown, method, broken = self.talk(self.call("log_decision", question="x"), self.call("nonsense"), {"method": "nonsense"}, self.call("log_metrics", id="r0", points=[]))
        self.assertIn("Missing: chosen, why", self.text(missing))
        self.assertEqual((unknown["error"]["code"], method["error"]["code"], broken["result"]["isError"]), (-32601, -32601, True))

    def test_logged_decisions_find_their_session(self):
        """Claude names its session in the environment. ChatGPT names it with each call. Others are matched when the transcript is read."""
        self.talk(self.call("log_decision", question="a?", chosen="one", why="x"), env={"CLAUDE_CODE_SESSION_ID": "c1"})
        self.talk(self.call("log_decision", {"threadId": "t1"}, question="b?", chosen="two", why="x"), client="codex-mcp-client", cwd="/")
        self.assertEqual(self.all("SELECT room, decider FROM decisions ORDER BY question"), [{"room": "c1", "decider": "claude"}, {"room": "t1", "decider": "chatgpt"}])
        _, reply = self.talk(self.call("log_decision", question="c?", chosen="three", why="x"), cwd="/")
        self.assertTrue(self.one("SELECT room FROM decisions WHERE question='c?'")["room"].startswith("waiting:claude"))
        self.claude(asks("Go"), calls("mcp__plugin_labpalace_labpalace__log_decision", "t9", question="c?"), returns("t9", self.text(reply)), session="c2")
        mine(self.db)
        self.assertEqual(self.one("SELECT room, wing, event FROM decisions WHERE question='c?'"), {"room": "c2", "wing": "trees", "event": "c2:t9"})
        self.assertEqual(self.all("SELECT id FROM rooms WHERE id LIKE 'waiting:%'"), [])

    def test_nothing_logged_waits_for_a_transcript(self):
        """Transcripts get deleted, compressed, or left on a training machine. What was logged has its place in time anyway."""
        from labpalace.server import timeline
        self.talk(self.call("log_decision", question="Which loss?", chosen="Huber", why="x"), self.call("log_experiment", name="huber", metrics={"rmse": 3}), env={"CLAUDE_CODE_SESSION_ID": "c1"})
        self.talk(self.call("log_experiment", {"threadId": "t1"}, name="vit"), client="codex-mcp-client")
        script = "import sys; sys.path.insert(0, %r); import labpalace as lab; " % str(PACKAGE.parent)
        for code, env in (("lab.init('by claude').finish()", {"CLAUDE_CODE_SESSION_ID": "c3"}), ("lab.init('by hand').finish()", {}), ("lab.decide('Which split?', 'By site')", {})):
            subprocess.run([sys.executable, "-c", script + code], cwd=self.project, env={**os.environ, **env}, check=True, timeout=20)
        seen = [(s["agent"], s["wing"], s["title"], len(s["decisions"]), len(s["runs"])) for s in timeline(self.db)["sittings"]]
        self.assertEqual(seen, [("claude", "trees", "Which loss?", 1, 1), ("chatgpt", "trees", "vit", 0, 1), ("claude", "trees", "by claude", 0, 1), ("script", "trees", "by hand", 0, 1), ("script", "trees", "Which split?", 1, 0)])
        self.claude(asks("Compare two losses"), says("Sure"), session="c1")  # and once there is a transcript, it knows better
        mine(self.db)
        self.assertEqual(self.one("SELECT title, model, datetime(started, 'unixepoch') AS started FROM rooms WHERE id='c1'"), {"title": "Compare two losses", "model": "claude-x", "started": "2026-12-01 10:00:00"})

    def test_the_plugin_folder_is_not_a_project(self):
        store.put(self.db, "rooms", {"id": "t2", "wing": "trees", "agent": "chatgpt"})
        self.talk(self.call("log_decision", {"threadId": "t2"}, question="a?", chosen="one", why="x"), self.call("log_experiment", {"threadId": "new"}, name="b"), client="codex-mcp-client", cwd=PACKAGE)
        self.assertEqual((self.one("SELECT wing FROM decisions"), self.one("SELECT wing FROM runs")), ({"wing": "trees"}, {"wing": "Home"}))


class Hook(Palace):
    def hook(self, agent, **given):
        done = subprocess.run([sys.executable, MAIN, "hook", agent], input=json.dumps(given), stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, cwd="/", timeout=20)
        self.assertEqual((done.returncode, done.stderr), (0, ""))
        return json.loads(done.stdout) if done.stdout.strip() else None

    def test_a_new_session_is_told_what_was_settled(self):
        store.put_decision(self.db, wing="trees", question="Which split?", chosen="10 km blocks", why="Random tiles leak", origin="reported")
        store.put_decision(self.db, wing="trees", chosen="A guess from an old chat", origin="noticed")
        store.put_decision(self.db, wing="other", chosen="Something else entirely", origin="reported")
        for agent, given, dig in (("claude", {"hook_event_name": "SessionStart", "source": "startup", "cwd": str(self.project)}, lambda a: a["hookSpecificOutput"]["additionalContext"]),
                                  ("chatgpt", {"hook_event_name": "SessionStart", "source": "startup", "cwd": str(self.project)}, lambda a: a["hookSpecificOutput"]["additionalContext"]),
                                  ("gemini", {"hookEventName": "SessionStart", "workspacePaths": [str(self.project)]}, lambda a: a["injectSteps"][0]["systemMessage"]["systemMessage"])):
            with self.subTest(agent):
                note = dig(self.hook(agent, **given))
                self.assertIn("10 km blocks (Random tiles leak)", note)
                self.assertNotIn("guess", note)
                self.assertNotIn("Something else", note)

    def test_a_resumed_session_is_left_alone(self):
        self.assertIsNone(self.hook("claude", hook_event_name="SessionStart", source="resume", cwd=str(self.project)))

    def test_the_end_of_a_turn_is_read_in_the_background(self):
        path = self.claude(asks("Go"), says("I'll use Huber loss instead of MSE because of the outliers."))
        with store.writing(self.db):  # nothing can be saved meanwhile, so a hook that waited for the reading would never return
            self.assertIsNone(self.hook("claude", hook_event_name="Stop", transcript_path=str(path)))
        wait_for(lambda: self.all("SELECT chosen FROM decisions"))

    def test_antigravity_always_gets_an_object(self):
        given = json.dumps({"hookEventName": "Stop", "conversationId": "x", "transcriptPath": "/nowhere"})
        with mock.patch("sys.stdin", io.StringIO(given)), mock.patch("sys.stdout", io.StringIO()) as out, mock.patch.object(hook, "read_later") as reading:
            hook.main("gemini")
        self.assertEqual(json.loads(out.getvalue()), {})
        reading.assert_called_once_with("gemini")

    def test_a_broken_call_never_reaches_the_agent(self):
        done = subprocess.run([sys.executable, MAIN, "hook", "claude"], input="not json", stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, timeout=20)
        self.assertEqual((done.returncode, done.stdout, done.stderr), (0, "", ""))
        self.assertIn("JSONDecodeError", (store.home() / "hook.log").read_text())


def stamp() -> str:
    """The time, the way a transcript writes it: a command is dated when it starts, and its result when it is done."""
    return time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime())


class Script(Palace):
    def script(self, body, **env):
        file = self.project / "train.py"
        file.write_text("import sys; sys.path.insert(0, %r)\nimport labpalace as lab\n" % str(PACKAGE.parent) + textwrap.dedent(body))
        return subprocess.run([sys.executable, str(file)], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, cwd=self.project, env={**os.environ, **env}, timeout=30)

    def test_a_script_run_by_hand(self):
        done = self.script("""
            run = lab.init("vit", config={"lr": 0.1}, hypothesis="fast")
            for i in range(50): run.log({"loss": 1 / (i + 1)})
            run.decide("Stop?", "Stop at 50", over="Go on", why="flat")
            run.finish("It was fast")""")
        self.assertEqual((done.returncode, done.stderr), (0, ""))
        run = self.one("SELECT * FROM runs")
        self.assertEqual((run["name"], run["wing"], run["status"], run["conclusion"], run["origin"]), ("vit", "trees", "finished", "It was fast", "script"))
        self.assertEqual(self.one("SELECT COUNT(*) n FROM points")["n"], 50)
        self.assertEqual(self.one("SELECT agent FROM rooms")["agent"], "script")
        self.assertEqual((self.one("SELECT evidence FROM decisions")["evidence"]), json.dumps([run["id"]]))

    def test_settings_come_in_many_shapes(self):
        done = self.script("""
            import argparse, collections, dataclasses
            like_hydra = collections.UserDict(lr=0.1, model=collections.UserDict(depth=12, dims=(64, 128)))
            Settings = dataclasses.make_dataclass("Settings", [("lr", float)])
            for config in (like_hydra, argparse.Namespace(lr=0.1), Settings(0.1), None): lab.init("x", config=config).finish()""")
        self.assertEqual(done.stderr, "")
        self.assertEqual([json.loads(r["config"] or "null") for r in self.all("SELECT config FROM runs ORDER BY ts")], [{"lr": 0.1, "model": {"depth": 12, "dims": [64, 128]}}, {"lr": 0.1}, {"lr": 0.1}, None])

    def test_a_broken_outbox_does_not_stop_the_rest(self):
        folder = self.user / "outbox"
        folder.mkdir()
        (folder / "0.db").write_bytes(b"cut off")
        (folder / "1.db").touch()
        self.claude(asks("Hi"), says("Hello"))
        self.assertEqual(mine(self.db)["read"], 1)

    def test_a_crash_is_recorded_and_still_raised(self):
        done = self.script('run = lab.init("bad"); run.log({"loss": float("nan")}); raise ValueError("shapes differ")')
        self.assertNotEqual(done.returncode, 0)
        self.assertEqual(self.one("SELECT status, conclusion FROM runs"), {"status": "failed", "conclusion": "ValueError: shapes differ"})

    def test_a_killed_script_does_not_run_forever(self):
        self.script('run = lab.init("slow"); run.log({"loss": 0.5}); import os, signal; os.kill(os.getpid(), signal.SIGTERM)')
        run = self.one("SELECT * FROM runs")
        self.assertEqual((run["status"], store.state_of(run)), ("running", "running"))
        self.assertEqual(store.state_of({**run, "ended": run["ended"] - 4 * 3600}), "unfinished")
        self.assertEqual(store.state_of({**run, "status": "finished", "ended": 1}), "finished")

    def test_the_last_numbers_do_not_wait_for_the_next(self):
        done = self.script("""
            import time
            from labpalace import store
            run = lab.init("vit")
            run.log({"loss": 0.5}, step=1)
            run.log({"val_map": 0.3}, step=1)  # at once after the other, and then nothing for a long time
            time.sleep(1.5)
            print(*[r["key"] for r in store.connect().execute("SELECT key FROM points ORDER BY key")])""")
        self.assertEqual((done.stdout.strip(), done.stderr), ("loss val_map", ""))

    def test_a_full_disk_does_not_stop_the_training(self):
        done = self.script("""
            import sqlite3, time
            from labpalace import store
            run, real = lab.init("vit"), store.writing
            run.log({"loss": 0.5})
            def full(db): raise sqlite3.OperationalError("database or disk is full")
            store.writing = full
            for i in range(3): time.sleep(0.6); run.log({"loss": 0.4 - i / 10})
            store.writing = real
            run.finish("Made it")""")
        self.assertEqual((done.returncode, done.stderr.count("disk is full")), (0, 1))
        self.assertEqual((self.one("SELECT COUNT(*) n FROM points")["n"], self.one("SELECT conclusion FROM runs")["conclusion"]), (4, "Made it"))

    @unittest.skipIf(not hasattr(os, "fork"), "needs fork")
    def test_a_copy_that_ends_does_not_end_the_run(self):
        done = self.script("""
            import os
            from labpalace import store
            run = lab.init("vit"); run.log({"loss": 0.5}); run.log({"loss": 0.4})
            if not os.fork(): sys.exit()
            os.wait()
            print(store.connect().execute("SELECT status FROM runs").fetchone()[0])""")
        self.assertEqual(done.stdout.strip(), "running")
        self.assertEqual(self.one("SELECT status FROM runs")["status"], "finished")

    def test_a_script_run_by_an_agent_joins_its_session(self):
        start = stamp()
        done = self.script('lab.init("vit").log({"loss": 0.5})', CLAUDE_CODE_SESSION_ID="c1")
        self.assertEqual(done.stderr, "")
        self.claude({**asks("Train"), "timestamp": start}, {**calls("Bash", "t1", command="python train.py"), "timestamp": start}, {**returns("t1", "loss 0.5\nacc 0.9"), "timestamp": stamp()})
        mine(self.db)
        self.assertEqual(self.all("SELECT name, room, event, origin FROM runs"), [{"name": "vit", "room": "c1", "event": "c1:t1", "origin": "script"}])  # not counted twice

    @unittest.skipIf(not hasattr(os, "getuid") or os.getuid() == 0, "needs an ordinary user")
    def test_a_sandboxed_script_leaves_its_results_where_they_are_found(self):
        locked = self.user / "locked"
        locked.mkdir(mode=0o500)
        done = self.script('lab.init("in a sandbox").log({"loss": 0.5})', LABPALACE_HOME=str(locked / "palace"))
        self.assertEqual((done.returncode, done.stderr), (0, ""))
        self.assertEqual([mine(self.db)["read"], mine(self.db)["read"]], [1, 0])  # found, and not taken for something new the next time
        store.merge(self.db, *store.outboxes())  # safe to repeat
        self.assertEqual(self.all("SELECT name, status FROM runs"), [{"name": "in a sandbox", "status": "finished"}])

    @unittest.skipIf(not hasattr(os, "getuid") or os.getuid() == 0, "needs an ordinary user")
    def test_an_agents_sandboxed_script_joins_its_session(self):
        locked = self.user / "locked"
        locked.mkdir(mode=0o500)
        start = stamp()
        self.script('run = lab.init("vit"); run.log({"loss": 0.5}); run.decide("Stop?", "Yes")', CLAUDE_CODE_SESSION_ID="c1", LABPALACE_HOME=str(locked / "palace"))
        path = self.claude({**asks("Train the first model"), "timestamp": start}, {**calls("Bash", "t1", command="python train.py --lr 0.1"), "timestamp": start}, {**returns("t1", "loss 0.5\nacc 0.9"), "timestamp": stamp()})
        mine(self.db, "claude", path)  # as the hook does after each turn
        self.assertEqual(self.all("SELECT name, room, event, origin FROM runs"), [{"name": "vit", "room": "c1", "event": "c1:t1", "origin": "script"}])  # not counted twice
        self.db.execute("UPDATE decisions SET outcome='held'")
        store.merge(self.db, *store.outboxes())
        self.assertEqual(self.one("SELECT r.title, x.event, d.outcome FROM rooms r JOIN runs x ON x.room = r.id JOIN decisions d ON d.room = r.id"),
                         {"title": "Train the first model", "event": "c1:t1", "outcome": "held"})  # what was learned since is still there


class Site(Palace):
    def setUp(self):
        super().setUp()
        from labpalace.server import serve
        store.put(self.db, "rooms", {"id": "c1", "wing": "trees", "agent": "claude", "title": "Pick a loss", "started": 1, "ended": 2})
        self.decision = store.put_decision(self.db, wing="trees", room="c1", question="Which loss?", chosen="Huber", alternatives=["MSE"], why="outliers", origin="reported")
        self.run_id = store.put_run(self.db, points=[("val_rmse", 1, 4.0), ("val_rmse", 2, 3.0)], room="c1", wing="trees", name="huber", config={"lr": 1}, metrics={"val_rmse": 3.0}, status="finished")
        with mock.patch("socket.getfqdn", side_effect=AssertionError("looks up a name, which can hang")):
            self.server, link = serve(4391, follow=False)
        self.port, self.key = self.server.server_port, link.split("key=")[1]
        threading.Thread(target=self.server.serve_forever, args=(0.05,), daemon=True).start()
        self.cookie = {"Cookie": self.ask("/?key=" + self.key)[1]["Set-Cookie"].split(";")[0]}

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        super().tearDown()

    def ask(self, path, method="GET", body=None, **headers):
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        connection.request(method, path, body=body, headers={k.replace("_", "-"): v for k, v in headers.items()})
        answer = connection.getresponse()
        found = answer.status, dict(answer.getheaders()), answer.read()
        connection.close()
        return found

    def get(self, path):
        status, _, body = self.ask(path, **self.cookie)
        self.assertEqual(status, 200, path)
        return json.loads(body)

    def test_nobody_gets_in_without_the_key(self):
        for path in ("/", "/api/palace", "/app.js", "/?key=wrong"):
            self.assertEqual(self.ask(path)[0], 403, path)
        self.assertEqual(self.ask("/api/palace", **self.cookie, Host="evil.example")[0], 403)
        self.assertEqual(self.ask("/", Cookie=f"palace{self.port}=wrong")[0], 403)
        status, headers, _ = self.ask("/?key=" + self.key)
        self.assertEqual((status, headers["Location"]), (303, "/"))
        self.assertIn("HttpOnly; SameSite=Strict", headers["Set-Cookie"])

    def test_pages_and_files(self):
        for path, kind in (("/", "text/html"), ("/room/c1", "text/html"), ("/present", "text/html"), ("/app.js", "text/javascript"), ("/style.css", "text/css"), ("/fonts/geist.woff2", "font/woff2")):
            status, headers, body = self.ask(path, **self.cookie)
            self.assertEqual((status, headers["Content-Type"].split(";")[0], bool(body)), (200, kind, True), path)
            self.assertIn("default-src 'none'", headers["Content-Security-Policy"])
        for path in ("/../store.py", "/%2e%2e/store.py", "/..%2f..%2fetc/passwd", "//etc/passwd"):
            self.assertIn(b"<!doctype html>", self.ask(path, **self.cookie)[2], path)  # never a file from outside web/

    def test_everything_the_pages_ask_for(self):
        palace = self.get("/api/palace")
        self.assertEqual([(w["name"], w["rooms"][0]["decisions"], w["rooms"][0]["runs"]) for w in palace["wings"]], [("trees", 1, 1)])
        self.assertEqual(self.get("/api/room/c1")["runs"][0]["spark"], [[1, 4.0], [2, 3.0]])
        self.assertEqual(self.get("/api/runs?wing=trees")["headline"], "val_rmse")
        self.assertEqual(self.get(f"/api/curves?key=val_rmse&ids={self.run_id}"), {self.run_id: [[1, 4.0], [2, 3.0]]})
        self.assertEqual(self.get(f"/api/run/{self.run_id}")["run"]["config"], {"lr": 1})
        self.assertEqual(self.get("/api/search?q=hub")[0]["wing"], "trees")
        self.assertEqual(self.get("/api/search?q=%22%20OR%20*"), [])  # search syntax is just words here
        self.assertEqual(self.ask("/api/room/nope", **self.cookie)[0], 404)

    def test_a_session_picked_up_again_later_gets_a_second_place_in_time(self):
        hour, at = 3600, 1_700_000_000
        store.put(self.db, "rooms", {"id": "c2", "wing": "birds", "agent": "chatgpt", "title": "Pick a threshold", "started": at, "ended": at + 30 * hour})
        store.put(self.db, "rooms", {"id": "c2:helper", "parent": "c2", "wing": "birds", "agent": "chatgpt", "started": at + 90 * 60})
        for n, (room, ts, seconds) in enumerate([("c2", at, 60), ("c2:helper", at + 90 * 60, 30 * 60), ("c2", at + 3 * hour, None), ("c2", at + 30 * hour, 5)]):
            store.put(self.db, "events", {"id": f"e{n}", "room": room, "seq": n, "ts": ts, "seconds": seconds, "kind": "act"})
        store.put_decision(self.db, wing="birds", room="c2:helper", chosen="Per species", ts=at + 91 * 60, origin="reported")
        store.put_run(self.db, points=[], room="c2", wing="birds", name="per species", metrics={"map": 0.4, "loss": 1.0}, status="failed", ts=at + 30 * hour)
        found = self.get("/api/timeline")
        sittings = [s for s in found["sittings"] if s["id"] == "c2"]
        # What a helper does fills the gap: 0:00 to 3:00 is one sitting, though the session itself was silent for three hours.
        self.assertEqual([(s["started"] - at, s["ended"] - at) for s in sittings], [(0, 3 * hour), (30 * hour, 30 * hour + 5)])
        self.assertEqual([([d["chosen"] for d in s["decisions"]], [(r["name"], r["status"], r["headline"]) for r in s["runs"]]) for s in sittings], [(["Per species"], []), ([], [("per species", "failed", "map")])])
        self.assertEqual((found["metrics"], found["sample"]), ({"trees": "val_rmse", "birds": "map"}, False))
        self.assertEqual([s["started"] for s in found["sittings"]], sorted(s["started"] for s in found["sittings"]))

    def test_the_timeline_is_kept_until_something_changes(self):
        chosen = lambda: [d for s in self.get("/api/timeline")["sittings"] for d in s["decisions"]]
        from labpalace import server
        with mock.patch.object(server, "timeline", wraps=server.timeline) as work:
            self.assertEqual([chosen()[0]["outcome"] for _ in range(3)], [None] * 3)
            self.assertLessEqual(work.call_count, 2)  # two if a minute happened to end in between
            self.ask("/api/outcome", "POST", json.dumps({"id": self.decision, "outcome": "mixed"}), **self.cookie, Content_Type="application/json")
            self.assertEqual(chosen()[0]["outcome"], "mixed")
            store.put_decision(self.db, wing="trees", room="c1", chosen="Adam", origin="reported")
            self.assertEqual({d["chosen"] for d in chosen()}, {"Huber", "Adam"})

    def test_no_odd_value_stops_a_page(self):
        """A browser refuses all of an answer that has one Infinity in it."""
        endless = [f"plot_{n}" for n in range(9000)]
        run = store.put_run(self.db, points=[("loss", 1, 2.0), ("loss", 2, float("nan")), ("loss", 3, 1.0)], room="c1", wing="trees", name="odd", status="finished", metrics={"loss": float("nan")},
                            config={"max_norm": float("inf"), "betas": (0.9, float("nan")), "files": endless, ("a", 1): Path("x"), "text": "word " * 90000, "password": "hunter2hunter2"})
        strict = {"parse_constant": lambda name: self.fail(f"{name} is not JSON")}
        for path in ("/api/palace", "/api/timeline", "/api/runs", "/api/room/c1", f"/api/run/{run}"):
            json.loads(self.ask(path, **self.cookie)[2], **strict)
        found = self.get(f"/api/run/{run}")
        self.assertEqual((found["run"]["metrics"], found["curves"]), ({"loss": "nan"}, {"loss": [[1.0, 2.0], [3.0, 1.0]]}))
        config = found["run"]["config"]
        self.assertEqual((config["max_norm"], config["betas"], config["files"][-1], config["('a', 1)"], config["password"]), ("inf", [0.9, "nan"], "and 8,900 more", "x", "[hidden]"))
        self.assertLess(len(config["text"]), 4200)

    def test_small_curves(self):
        flat = store.put_run(self.db, points=[], room="c1", wing="trees", name="no curve", metrics={"val_rmse": 2.0}, status="finished")
        self.assertEqual(self.get(f"/api/sparks?ids={self.run_id},{flat},nope"), {self.run_id: [[1, 4.0], [2, 3.0]]})
        self.assertEqual(self.get("/api/sparks"), {})

    def test_outcomes_can_be_set_only_from_the_page(self):
        body = json.dumps({"id": self.decision, "outcome": "held"})
        self.assertEqual(self.ask("/api/outcome", "POST", body, **self.cookie, Content_Type="text/plain")[0], 404)
        self.assertEqual(self.ask("/api/outcome", "POST", body, Content_Type="application/json")[0], 403)
        self.assertEqual(self.ask("/api/outcome", "POST", body, **self.cookie, Content_Type="application/json")[0], 200)
        self.assertEqual(self.one("SELECT outcome FROM decisions")["outcome"], "held")

    def test_open_pages_hear_about_changes(self):
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=12)
        connection.request("GET", "/api/live", headers=self.cookie)
        answer = connection.getresponse()
        self.assertEqual((answer.fp.readline(), answer.fp.readline()), (b": hello\n", b"\n"))  # at once, or Safari and Firefox do not count it as open
        heard = []
        threading.Thread(target=lambda: heard.append(answer.fp.readline()), daemon=True).start()
        time.sleep(2)
        store.put_decision(self.db, wing="trees", room="c1", chosen="Something new", origin="reported")
        wait_for(lambda: heard)
        self.assertEqual(heard[0], b"data: changed\n")
        connection.close()


@unittest.skipIf(os.name == "nt", "the stand-in agents are shell scripts")
class Connect(Palace):
    def setUp(self):
        super().setUp()
        self.log = self.user / "calls"
        for name in ("claude", "codex"):
            tool = self.user / "bin" / name
            tool.parent.mkdir(exist_ok=True)
            tool.write_text(f'#!/bin/sh\necho "{name} $@" >> "{self.log}"\n')
            tool.chmod(0o755)
        (self.user / ".gemini" / "antigravity").mkdir(parents=True)
        self.theirs = self.user / ".gemini" / "config" / "plugins" / "labpalace"

    def connect(self, *args):
        return subprocess.run([sys.executable, MAIN, "connect", *args], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, env={**os.environ, "PATH": f"{self.user / 'bin'}:/usr/bin:/bin"}, timeout=30)

    def test_a_dry_run_changes_nothing(self):
        done = self.connect("--dry-run")
        self.assertIn("Would run claude plugin marketplace add", done.stdout)
        self.assertFalse(self.log.exists() or self.theirs.exists() or (store.home() / "plugin").exists())

    def test_connect_then_remove(self):
        self.assertEqual(self.connect().returncode, 0)
        plugin = store.home() / "plugin"
        self.assertEqual(self.log.read_text().splitlines(), [f"claude plugin marketplace add {plugin}", "claude plugin install labpalace@labpalace",
                                                             f"codex plugin marketplace add {plugin}", "codex plugin add labpalace@labpalace"])
        self.assertEqual({p.name for p in self.theirs.iterdir()} & {".claude-plugin", ".codex-plugin", "hooks", ".mcp.json", "__pycache__"}, set())
        for copy in (plugin / "labpalace", self.theirs):
            self.assertTrue((copy / "__main__.py").exists() and (copy / "web" / "app.js").exists() and (copy / "skills" / "labpalace" / "SKILL.md").exists())
        self.assertEqual(self.connect().returncode, 0)  # again, as after an upgrade
        self.assertEqual(self.connect("--remove").returncode, 0)
        self.assertFalse(self.theirs.exists() or plugin.exists())

    def test_someone_elses_folder_is_left_alone(self):
        self.theirs.mkdir(parents=True)
        (self.theirs / "notes.txt").write_text("mine")
        done = self.connect("gemini")
        self.assertEqual((done.returncode, (self.theirs / "notes.txt").read_text()), (1, "mine"))
        self.assertIn("left it alone", done.stdout)


class Commands(Palace):
    def test_opening_is_the_default_with_or_without_options(self):
        for args in (["--no-browser", "--port", "4395"], ["open", "--port", "4395", "--no-browser"], ["demo", "--no-browser", "--port", "4395"]):
            with self.subTest(args), subprocess.Popen([sys.executable, MAIN, *args], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True) as site:
                try:
                    self.assertRegex(site.stdout.readline(), r"Your timeline is open at http://127\.0\.0\.1:\d+/\?key=")
                finally:
                    site.terminate()

    def test_merge_and_recall(self):
        there = store.connect(self.user / "server.db")
        store.put_decision(there, wing="trees", chosen="Cosine decay", why="steadier", origin="reported")
        there.close()
        run = lambda *args: subprocess.run([sys.executable, MAIN, *args], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, timeout=20).stdout
        self.assertIn("0 sessions, 1 decision and 0 experiments", run("merge", str(self.user / "server.db")))
        self.assertIn("Chose: Cosine decay", run("recall", "cosine"))
        self.assertIn("Nothing recorded matches", run("recall", "nonsense"))


class Manifests(unittest.TestCase):
    def test_all_three_agents_get_the_same_version(self):
        from labpalace import __version__
        root = PACKAGE.parent
        for name in (".claude-plugin/plugin.json", ".codex-plugin/plugin.json", "plugin.json"):
            self.assertEqual(json.loads((PACKAGE / name).read_text())["version"], __version__, name)
        for path in [*PACKAGE.rglob("*.json"), *(root / ".claude-plugin").glob("*.json"), *(root / ".agents").rglob("*.json")]:
            json.loads(path.read_text())

    def test_it_describes_itself_the_same_way_everywhere(self):
        root = PACKAGE.parent
        said = re.search(r'^description = "(.+)"$', (root / "pyproject.toml").read_text(), re.M).group(1)
        for path in (PACKAGE / ".claude-plugin/plugin.json", PACKAGE / ".codex-plugin/plugin.json", PACKAGE / "plugin.json", root / ".claude-plugin/marketplace.json"):
            self.assertEqual(json.loads(path.read_text())["description"], said, path)


if __name__ == "__main__":
    unittest.main()
