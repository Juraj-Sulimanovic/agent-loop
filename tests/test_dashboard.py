"""The web dashboard's server, in process on a free port: refusals, the token, the page, the event
stream, keys, and the one-server record `serve` reuses. The page's JavaScript has no automated
test: it draws screens generically and is checked by hand.

    python3 -m unittest discover -s tests
"""

from __future__ import annotations

import http.client
import io
import json
import os
import shutil
import signal
import sys
import tempfile
import threading
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))
sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.stdin = io.StringIO("")
import dashboard  # noqa: E402
import runcase  # noqa: E402
import screens  # noqa: E402
import supersprint as al  # noqa: E402
from runcase import fixture, ms  # noqa: E402

TIMEOUT = 5


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp, True)
        zone = runcase.pinned_utc()
        zone.__enter__()
        self.addCleanup(zone.__exit__, None, None, None)
        self.opened: list[str] = []
        patcher = mock.patch.object(dashboard, "open_browser", self.opened.append)
        patcher.start()
        self.addCleanup(patcher.stop)
        case = fixture()
        self.run_dir = runcase.materialize(case, self.tmp)
        self.state = self.run_dir.parent.parent
        self.now = ms(case["now"])
        self.calls: list[list[str]] = []
        cli = lambda argv: (self.calls.append(list(argv)), (0, "", ""))[1]  # noqa: E731 - records each CLI call
        factory = lambda: screens.Session(self.state, lambda: self.now, cli,  # noqa: E731
                                          screens.RunReader(self.state, alive=lambda pid: True, git=runcase.fake_git))
        self.server = dashboard.make_server(self.state, 0, session_factory=factory)
        self.rec = dashboard.write_record(self.server, self.tmp)
        self.thread = threading.Thread(target=self.server.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True)
        self.thread.start()
        self.addCleanup(self.thread.join, TIMEOUT)
        self.addCleanup(self.server.close)
        self.port = self.server.port
        self.host = f"127.0.0.1:{self.port}"
        self.cookie = f"supersprint-{self.port}={self.server.token}"

    def request(self, method: str, path: str, body: dict | bytes | None = None, headers: dict | None = None,
                cookie: bool = True) -> tuple[http.client.HTTPResponse, bytes, http.client.HTTPConnection]:
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=TIMEOUT)
        self.addCleanup(conn.close)
        h = {"Host": self.host}
        if cookie:
            h["Cookie"] = self.cookie
        if body is not None:
            h["Content-Type"] = "application/json"
            body = body if isinstance(body, bytes) else json.dumps(body).encode()
        h.update(headers or {})
        conn.request(method, path, body=body, headers=h)
        res = conn.getresponse()
        data = b"" if path.startswith("/events") and res.status == 200 else res.read()
        return res, data, conn

    def first_event(self, path: str = "/events") -> tuple[dict, http.client.HTTPResponse]:
        res, _, _ = self.request("GET", path)
        self.assertEqual(res.status, 200)
        self.assertEqual(res.getheader("Content-Type"), "text/event-stream; charset=utf-8")
        return self.next_event(res), res

    def next_event(self, res: http.client.HTTPResponse) -> dict:
        while True:
            line = res.fp.readline()
            self.assertTrue(line, "the stream ended before its next event")
            if line.startswith(b"data: "):
                return json.loads(line[6:])


class RefusalTest(Base):
    def test_without_the_token_everything_is_refused(self):
        for method, path, body in (("GET", "/", None), ("GET", "/dashboard.js", None), ("GET", "/events", None),
                                   ("POST", "/key", {"tab": "x", "key": "j"})):
            res, _, _ = self.request(method, path, body, cookie=False)
            self.assertEqual(res.status, 403, (method, path))
            res, _, _ = self.request(method, path, body, cookie=False, headers={"Cookie": f"supersprint-{self.port}=wrong"})
            self.assertEqual(res.status, 403, (method, path, "wrong cookie"))
        res, _, _ = self.request("GET", "/?token=wrong", cookie=False)
        self.assertEqual(res.status, 403)

    def test_a_foreign_host_is_refused_even_with_the_token(self):
        for method, path, body in (("GET", "/", None), ("GET", f"/?token={self.server.token}", None), ("GET", "/events", None),
                                   ("POST", "/key", {"tab": "x", "key": "j"})):
            for host in (f"evil.example:{self.port}", "127.0.0.1:1", "localhost"):
                res, _, _ = self.request(method, path, body, headers={"Host": host})
                self.assertEqual(res.status, 403, (method, path, host))

    def test_posts_need_json_and_a_loopback_origin(self):
        event, res = self.first_event()
        res.close()
        res, _, _ = self.request("POST", "/key", b"key=j", headers={"Content-Type": "application/x-www-form-urlencoded"})
        self.assertEqual(res.status, 415)
        res, _, _ = self.request("POST", "/key", {"tab": event["tab"], "key": "j"}, headers={"Origin": "https://evil.example"})
        self.assertEqual(res.status, 403)
        res, _, _ = self.request("GET", "/key")
        self.assertEqual(res.status, 404)


class PageTest(Base):
    def test_the_token_becomes_a_cookie_and_the_page_loads(self):
        res, _, _ = self.request("GET", f"/?token={self.server.token}", cookie=False)
        self.assertEqual(res.status, 303)
        self.assertEqual(res.getheader("Location"), "/")
        self.assertEqual(res.getheader("Set-Cookie"),
                         f"supersprint-{self.port}={self.server.token}; HttpOnly; SameSite=Strict; Path=/")
        for path, ctype, needle in (("/", "text/html", b"/dashboard.js"), ("/dashboard.css", "text/css", b"data-drop"),
                                    ("/dashboard.js", "text/javascript", b"EventSource")):
            res, body, _ = self.request("GET", path)
            self.assertEqual(res.status, 200, path)
            self.assertTrue(res.getheader("Content-Type").startswith(ctype), path)
            self.assertIn(needle, body)
            self.assertEqual(res.getheader("X-Content-Type-Options"), "nosniff")
            self.assertEqual(res.getheader("Content-Security-Policy"), "default-src 'self'; frame-ancestors 'none'")
        res, _, _ = self.request("GET", "/../runner.py")
        self.assertEqual(res.status, 404)

    def test_no_cors_header_in_any_answer(self):
        answers = [self.request("GET", "/", cookie=False)[0], self.request("GET", f"/?token={self.server.token}")[0],
                   self.request("GET", "/")[0], self.request("POST", "/key", {"tab": "x", "key": "j"})[0]]
        event, res = self.first_event()
        answers.append(res)
        for res in answers:
            self.assertFalse([h for h, _ in res.getheaders() if h.lower().startswith("access-control-")])


class EventsTest(Base):
    def test_the_first_event_is_the_screen_and_a_key_moves_the_focus(self):
        event, res = self.first_event()
        self.addCleanup(res.close)
        self.assertEqual(event["screen"]["title"], f"run {runcase.RUN_ID}")
        self.assertIsNone(event["screen"]["focus"])
        res2, body, _ = self.request("POST", "/key", {"tab": event["tab"], "key": "j"})
        self.assertEqual(res2.status, 200)
        answer = json.loads(body)
        self.assertEqual(answer["screen"]["focus"], "t:824")
        self.assertGreater(answer["seq"], event["seq"])
        answer = json.loads(self.request("POST", "/click", {"tab": event["tab"], "row": "t:826"})[1])
        self.assertEqual(answer["screen"]["location"], f"run/{runcase.RUN_ID}/ticket/826")  # a click opens

    def test_the_stream_pushes_the_next_screen_as_time_moves(self):
        with mock.patch.object(dashboard, "LIVE_EVERY", 0.05):
            event, res = self.first_event()
            self.addCleanup(res.close)
            head = lambda e: "".join(c["text"] for c in e["screen"]["header"][0])  # noqa: E731
            self.assertIn("· 7m28s ·", head(event))
            self.now += 1000
            later = self.next_event(res)
        self.assertGreater(later["seq"], event["seq"])
        self.assertIn("· 7m29s ·", head(later))
        # the stream stays open: closing the server must still return (see the cleanups)

    def test_a_reconnect_resumes_its_tab(self):
        event, res = self.first_event()
        self.request("POST", "/key", {"tab": event["tab"], "key": "k"})
        res.close()
        again, res = self.first_event(f"/events?tab={event['tab']}")
        self.addCleanup(res.close)
        self.assertEqual(again["tab"], event["tab"])
        self.assertEqual(again["screen"]["focus"], "t:827")

    def test_an_unknown_tab_is_refused(self):
        res, _, _ = self.request("POST", "/key", {"tab": "nope", "key": "j"})
        self.assertEqual(res.status, 404)


class PlaceTest(Base):
    """What is open lives in the page's address: a new tab opens where its address says, and back and
    forward go to a location."""

    TICKET = f"run/{runcase.RUN_ID}/ticket/824"

    def test_a_stream_opened_at_a_location_starts_there(self):
        event, res = self.first_event(f"/events?at={self.TICKET}/agent/review-spec")
        self.addCleanup(res.close)
        self.assertEqual(event["screen"]["location"], f"{self.TICKET}/agent/review-spec")
        self.assertEqual(event["screen"]["trail"], ["", self.TICKET, f"{self.TICKET}/agent/review-spec"])

    def test_go_moves_the_tab_and_enter_and_escape_open_and_go_back(self):
        event, res = self.first_event()
        self.addCleanup(res.close)
        answer = json.loads(self.request("POST", "/go", {"tab": event["tab"], "at": self.TICKET})[1])
        self.assertEqual(answer["screen"]["location"], self.TICKET)
        self.assertGreater(answer["seq"], event["seq"])
        answer = json.loads(self.request("POST", "/key", {"tab": event["tab"], "key": "Escape"})[1])
        self.assertEqual((answer["screen"]["location"], answer["screen"]["focus"]), ("", "t:824"))
        answer = json.loads(self.request("POST", "/key", {"tab": event["tab"], "key": "Enter"})[1])
        self.assertEqual(answer["screen"]["location"], self.TICKET)

    def test_a_location_that_names_nothing_shows_the_run(self):
        event, res = self.first_event("/events?at=../../etc")
        self.addCleanup(res.close)
        self.assertEqual(event["screen"]["location"], "")


class ActTest(Base):
    """Keys that act, and the filter, reach the tab's session; its CLI calls go to the command runner."""

    def post(self, tab: str, path: str, body: dict) -> dict:
        res, data, _ = self.request("POST", path, {"tab": tab, **body})
        self.assertEqual(res.status, 200)
        return json.loads(data)["screen"]

    def test_an_action_runs_on_its_second_press_only(self):
        event, res = self.first_event()
        self.addCleanup(res.close)
        sc = self.post(event["tab"], "/key", {"key": "x"})
        self.assertEqual((sc["notice"], self.calls), ("press x again to stop the run", []))
        sc = self.post(event["tab"], "/key", {"key": "x"})
        self.assertEqual(self.calls, [["stop", runcase.RUN_ID]])
        self.assertEqual(sc["notice"], "Stopping the run")

    def test_the_filter_has_its_own_post(self):
        event, res = self.first_event()
        self.addCleanup(res.close)
        self.assertTrue(self.post(event["tab"], "/key", {"key": "/"})["filtering"])
        sc = self.post(event["tab"], "/filter", {"text": "filter", "done": True})
        self.assertEqual((sc["filter"], sc["filtering"]), ("filter", False))
        self.assertEqual(next(x for x in sc["sections"] if x["key"] == "tickets")["title"], "Tickets · 1 of 4 matching “filter”")

    def test_the_cli_runner_calls_supersprint_with_the_projects_config(self):
        code, out, err = dashboard.cli_runner(self.state, self.tmp)(["show-config"])
        self.assertEqual(code, 0, err)
        got = json.loads(out)
        self.assertEqual((got["tracker"]["type"], Path(got["dir"]).resolve()), ("file", self.state.resolve()))
        code, out, err = dashboard.cli_runner(self.state, self.tmp)(["mark", "999", "ready"])
        self.assertNotEqual(code, 0)
        self.assertTrue(err.strip())


class TimeoutTest(Base):
    def test_a_run_may_take_long_enough_to_prepare_its_worktrees(self):
        """`run --detach` prepares the worktrees and runs the setup commands before it detaches."""
        seen = []
        done = mock.Mock(returncode=0, stdout="", stderr="")
        with mock.patch.object(dashboard.subprocess, "run", lambda cmd, **kw: (seen.append(kw["timeout"]), done)[1]):
            run = dashboard.cli_runner(self.state, self.tmp)
            run(["stop", "x"])
            run(["run", "900", "--detach"])
        self.assertEqual(seen, [dashboard.COMMAND_TIMEOUT, dashboard.RUN_TIMEOUT])
        self.assertGreaterEqual(dashboard.RUN_TIMEOUT, 600)


class FactoryTest(Base):
    """The Board, Runs and Ship read `supersprint.py factory` through the command runner, once for every
    tab of the server."""

    VIEW = {"board": [{"id": "900", "ref": "#900", "name": "Ready one", "column": "Ready", "reason": ""}],
            "runs": [], "ship": [], "at": 0, "errors": []}

    def test_every_tab_shares_one_read_of_the_factory(self):
        calls: list[list[str]] = []

        def cli(argv):
            calls.append(list(argv))
            return 0, json.dumps(self.VIEW), ""

        server = dashboard.make_server(self.state, 0, clock=lambda: self.now, run_command=cli)
        self.addCleanup(server.server_close)
        one, two = server.session_factory(), server.session_factory()
        one.press("1")
        one.reader.factory.wait(TIMEOUT)
        self.assertIs(one.reader.factory, two.reader.factory)
        self.assertEqual([s["title"] for s in two.press("1")["sections"]], ["Ready · 1"])
        self.assertEqual(calls, [["factory"]])

    def test_a_failed_factory_command_says_why(self):
        source = dashboard.factory_source(lambda argv: (1, "", "No tracker is configured.\n"))
        with self.assertRaisesRegex(RuntimeError, "No tracker is configured."):
            source()
        source = dashboard.factory_source(lambda argv: (0, "not json", ""))
        with self.assertRaisesRegex(RuntimeError, "did not answer JSON"):
            source()


class RecordTest(Base):
    def config(self) -> str:
        return str(self.state / "config.json")

    def test_the_record_is_private_and_names_the_live_server(self):
        path = self.state / dashboard.RECORD
        self.assertEqual(path.stat().st_mode & 0o777, 0o600)
        rec = json.loads(path.read_text())
        self.assertEqual((rec["port"], rec["token"], rec["pid"]), (self.port, self.server.token, os.getpid()))
        self.assertEqual(dashboard.live_record(self.state), rec)

    def test_a_second_serve_reuses_the_live_one(self):
        out = io.StringIO()
        with redirect_stdout(out), mock.patch.object(dashboard, "serve", side_effect=AssertionError("started a server")):
            al.main(["--config", self.config(), "serve", "--no-open"])
        self.assertIn(self.server.url, out.getvalue())
        self.assertEqual(self.opened, [])
        with redirect_stdout(io.StringIO()):
            al.main(["--config", self.config(), "serve"])
        self.assertEqual(self.opened, [self.server.url])

    def test_detach_keeps_the_token_out_of_its_log(self):
        log = self.state / dashboard.LOG
        log.write_text("an older log\n")
        os.chmod(log, 0o644)  # left readable by others: tightened on the next start
        seen = {}

        real_popen = al.subprocess.Popen

        def fake_popen(cmd, stdout=None, **kw):
            if "serve" not in cmd:  # git and the like: the real thing
                return real_popen(cmd, stdout=stdout, **kw)
            seen["cmd"], seen["mode"] = cmd, os.fstat(stdout.fileno()).st_mode & 0o777
            return mock.Mock(pid=os.getpid())
        out = io.StringIO()
        with redirect_stdout(out), mock.patch.object(dashboard, "live_record", return_value=None), \
                mock.patch.object(al.subprocess, "Popen", fake_popen), \
                mock.patch.object(dashboard, "wait_for_record", return_value=self.rec):
            al.main(["--config", self.config(), "serve", "--detach", "--no-open"])
        self.assertIn("--detached", seen["cmd"])
        self.assertEqual(seen["mode"], 0o600)
        self.assertEqual(log.stat().st_mode & 0o777, 0o600)
        self.assertIn(self.server.url, out.getvalue())  # the parent prints it, from the private record

    def test_a_detached_server_prints_no_token(self):
        other = dashboard.make_server(self.state, 0)
        out = io.StringIO()
        with mock.patch.object(dashboard, "bind", return_value=other), \
                mock.patch.object(dashboard, "write_record"), mock.patch.object(dashboard, "remove_record"):
            t = threading.Thread(target=dashboard.serve, args=(self.state, self.tmp), daemon=True,
                                 kwargs={"open_page": False, "out": out, "show_token": False})
            t.start()
            for _ in range(200):
                if "Ctrl+C" in out.getvalue() or "--stop" in out.getvalue():
                    break
                threading.Event().wait(0.01)
            other.close()
            t.join(TIMEOUT)
        self.assertIn(f"http://127.0.0.1:{other.port}/", out.getvalue())
        self.assertNotIn(other.token, out.getvalue())
        self.assertNotIn("token=", out.getvalue())

    def test_stop_ends_it(self):
        def fake_kill(pid, sig):
            self.assertEqual((pid, sig), (os.getpid(), signal.SIGTERM))
            threading.Thread(target=self.server.close, daemon=True).start()
        out = io.StringIO()
        with redirect_stdout(out), mock.patch.object(dashboard, "kill", fake_kill):
            al.main(["--config", self.config(), "serve", "--stop"])
        self.assertIn(f"Stopped the dashboard at http://127.0.0.1:{self.port}/", out.getvalue())
        self.assertFalse((self.state / dashboard.RECORD).exists())
        out = io.StringIO()
        with redirect_stdout(out):
            al.main(["--config", self.config(), "serve", "--stop"])
        self.assertEqual(out.getvalue().strip(), "No dashboard running.")

    def test_a_stale_record_is_removed(self):
        rec = dict(self.rec, pid=2 ** 22 + 12345)  # no such process
        (self.state / dashboard.RECORD).write_text(json.dumps(rec))
        self.assertIsNone(dashboard.live_record(self.state))
        self.assertFalse((self.state / dashboard.RECORD).exists())

    def test_a_record_whose_port_is_someone_else_is_not_live(self):
        rec = dict(self.rec, token="not-this-servers")  # a live pid, a port that answers, another server
        (self.state / dashboard.RECORD).write_text(json.dumps(rec))
        self.assertIsNone(dashboard.live_record(self.state))
        self.assertFalse((self.state / dashboard.RECORD).exists())

    def test_closing_leaves_another_servers_record(self):
        (self.state / dashboard.RECORD).write_text(json.dumps(dict(self.rec, token="someone-else")))
        self.server.close()
        self.assertTrue((self.state / dashboard.RECORD).exists())

    def test_a_taken_usual_port_falls_back_and_an_asked_one_fails(self):
        with mock.patch.object(dashboard, "DEFAULT_PORT", self.port):
            other = dashboard.bind(self.state, None)
            self.addCleanup(other.server_close)
            self.assertNotEqual(other.port, self.port)
            with self.assertRaises(SystemExit) as e:
                dashboard.bind(self.state, self.port)
            self.assertIn(f"Port {self.port} is taken", str(e.exception))


if __name__ == "__main__":
    unittest.main()
