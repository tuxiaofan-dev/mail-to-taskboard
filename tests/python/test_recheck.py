import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "worker"))
import shutil, tempfile, unittest
from pathlib import Path
from unittest.mock import patch
from test_collect import Server, A, B, NOW, NEXT, ROSTER, fixture
import run, collect, recheck

DAY = fixture.DAY


class Recheck(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name)
        self.clock = lambda: NOW + run.dt.timedelta(hours=2)
        self.cred, self.state, self.public, self.queue, self.plans, self.root = [
            self.home / d
            for d in ("cred", "seen", "public", "queue", "plans", "request")
        ]
        for d in [
            self.cred,
            self.state,
            self.public,
            self.queue,
            self.plans,
            self.root,
        ]:
            d.mkdir()
        self.server = Server()
        self.model = fixture.Fake()
        self.cred = {"mail": {"account": A, "code": "stub"}, "aliases": {}}
        self.first = fixture.mail()["text"]
        self.revision = self.first.replace("检查星图页面", "复查星图页面")
        self.server.post(1, A, self.first)
        self.server.post(2, B, self.first)
        for ctx in [
            patch.object(recheck, "ROOT", self.root),
            patch("inbox.imaplib.IMAP4_SSL", return_value=self.server),
        ]:
            ctx.start()
            self.addCleanup(ctx.stop)
        self.args = (
            ROSTER,
            self.cred,
            self.state,
            self.public,
            self.queue,
            self.home,
            self.clock,
        )
        self.publisher = (
            self.home,
            self.plans,
            ROSTER,
            self.cred,
            self.queue,
            self.model,
            self.clock,
            run.process,
        )
        collect.collect(*self.args)
        self.publish()
        self.server.events.clear()
        self.model.calls.clear()

    def publish(self):
        return run.publish_queue(
            self.home,
            self.plans,
            ROSTER,
            self.cred,
            self.queue,
            collect.load(self.public / "latest.json"),
            self.model,
            self.clock,
        )

    def post(self):
        recheck.write(
            self.root / "request.json",
            dict(day=DAY, at=int(self.clock().timestamp() * 1000), id="1" * 32),
        )
        self.assertTrue(recheck.collect_job(*self.args))
        self.assertFalse((self.root / "request.json").exists())

    def board(self):
        file, base = recheck.board(self.home, DAY)
        return file.resolve(), recheck.rows(file)[0]

    def test_unchanged_no_body_or_ai(self):
        old = self.board()
        self.post()
        self.assertEqual(old, self.board())
        self.assertFalse((self.root / "ready.json").exists())
        self.assertEqual(self.model.calls, [])
        self.assertFalse(any(e[0] == "body" for e in self.server.events))

    def test_replacement(self):
        first, plans = self.board()
        self.server.post(
            3,
            A,
            self.revision,
            NOW + run.dt.timedelta(minutes=5),
            "回复：今日工作计划（修订版）",
        )
        self.post()
        self.assertEqual(
            [e for e in self.server.events if e[0] == "body"], [("body", 3)]
        )
        self.assertTrue(recheck.publish_job(*self.publisher))
        active, new = self.board()
        self.assertNotEqual(active, first)
        self.assertEqual(plans["场务组"], new["场务组"])
        self.assertEqual(new["策展组"]["group"][5][0][1][1], "复查星图页面")
        self.assertEqual(len(self.model.calls), 2)
        self.assertEqual(recheck.load(self.root / "done.json")["updated"], ["策展组"])
        self.assertFalse(list(self.queue.iterdir()))
        self.server.events.clear()
        collect.collect(*self.args)
        self.assertFalse(self.server.events)
        self.post()
        self.assertFalse((self.root / "ready.json").exists())

    def test_invalid_and_summary_failure(self):
        old = self.board()
        self.server.post(3, A, "内容无法确认", NOW + run.dt.timedelta(minutes=15))
        self.post()
        self.assertTrue(recheck.publish_job(*self.publisher))
        self.assertEqual(old, self.board())
        self.assertEqual(recheck.load(self.root / "done.json")["review"], ["策展组"])
        self.server.post(4, A, self.revision, NOW + run.dt.timedelta(minutes=16))
        self.post()

        def broken(stage, data):
            if stage == "汇总部门重点":
                raise TimeoutError
            return self.model(stage, data)

        with self.assertRaises(ValueError):
            recheck.publish_job(*self.publisher[:5], broken, self.clock, run.process)
        self.assertEqual(old, self.board())
        self.assertEqual(recheck.load(self.root / "done.json")["error"], "publish")
        self.assertFalse(list(self.queue.iterdir()))
        self.assertFalse((self.root / "ready.json").exists())

    def test_manual_base(self):
        old, plans = self.board()
        manual = self.home / "archive" / DAY
        manual.parent.mkdir()
        shutil.copytree(old.parent, manual)
        (self.home / "automatic/archive" / DAY).unlink()
        (self.plans / (DAY + ".json")).unlink()
        self.server.post(3, A, self.revision, NOW + run.dt.timedelta(minutes=2))
        self.post()
        recheck.publish_job(*self.publisher)
        after, current = self.board()
        self.assertNotEqual(after, manual / "index.html")
        self.assertEqual(current["场务组"], plans["场务组"])
        self.assertIn("复查星图页面", after.read_text())
        self.assertNotIn("复查星图页面", (manual / "index.html").read_text())
        (manual / "index.html").write_text("changed by later manual publication")
        self.assertEqual(recheck.board(self.home, DAY)[0], manual / "index.html")

    def test_crossday(self):
        recheck.write(
            self.root / "request.json",
            dict(day=DAY, at=int(NOW.timestamp() * 1000), id="1" * 32),
        )
        self.assertFalse(recheck.collect_job(*self.args[:-1], lambda: NEXT))
        self.assertFalse(self.server.events)
