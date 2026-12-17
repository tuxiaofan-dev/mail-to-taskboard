import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "worker"))
from email.message import EmailMessage
from pathlib import Path
from unittest.mock import patch
import tempfile, unittest
import collect
import run
import test_plans as fixture

NOW = fixture.NOW
NEXT = NOW + run.dt.timedelta(days=1)
A = "a@example.invalid"
B = "b@example.invalid"
ROSTER = [dict(row, email=addr) for row, addr in zip(fixture.LEADERS, [A, B])]


class Server:
    def __init__(self):
        self.mail = {}
        self.events = []
        self.epoch = b"100"

    def post(self, uid, sender, text, stamp=NOW, title="今日工作计划"):
        msg = EmailMessage()
        msg["From"] = sender
        msg["Date"] = stamp
        msg["Subject"] = title
        msg.set_content(text)
        self.mail[uid] = msg

    def __enter__(self):
        return self

    def __exit__(self, *args):
        pass

    def login(self, *args):
        self.events.append("login")

    def select(self, name, readonly):
        assert name == "INBOX" and readonly
        return "OK", [b"0"]

    def response(self, name):
        assert name == "UIDVALIDITY"
        return name, [self.epoch]

    def uid(self, operation, *args):
        if operation == "SEARCH":
            self.events.append("search")
            return "OK", [" ".join(str(k) for k in sorted(self.mail)).encode()]
        assert operation == "FETCH"
        uid, query = int(args[0]), args[1]
        msg = self.mail[uid]
        if "HEADER.FIELDS" in query:
            self.events.append(("subject" if "SUBJECT" in query else "sender", uid))
            part = EmailMessage()
            for key in ("From", "Date", "Subject"):
                if key.upper() in query:
                    part[key] = msg[key]
            raw = part.as_bytes()
        else:
            self.events.append(("body", uid))
            assert "BODY.PEEK[]" in query
            raw = msg.as_bytes()
        return "OK", [(b"", raw)]


class Once(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name)
        self.cred, self.state, self.public, self.queue, self.plans = [
            self.home / d for d in ("cred", "seen", "public", "queue", "plans")
        ]
        for folder in (self.cred, self.state, self.public, self.queue, self.plans):
            folder.mkdir()
        self.cred = {"mail": {"account": A, "code": "stub"}, "aliases": {}}
        self.server = Server()
        self.clock = NOW
        self.model = fixture.Fake()

    def collect(self, roster=ROSTER):
        with patch("inbox.imaplib.IMAP4_SSL", return_value=self.server) as ssl:
            collect.collect(
                roster,
                self.cred,
                self.state,
                self.public,
                self.queue,
                self.home,
                lambda: self.clock,
            )
            return ssl.call_count

    def publish(self):
        with patch(
            "inbox.imaplib.IMAP4_SSL", side_effect=AssertionError("publisher connected")
        ):
            return run.publish_queue(
                self.home,
                self.plans,
                ROSTER,
                self.cred,
                self.queue,
                collect.load(self.public / "latest.json"),
                self.model,
                lambda: self.clock,
            )

    def test_partial_complete_restart_and_midnight(self):
        self.server.post(1, A, fixture.mail()["text"])
        self.assertEqual(self.collect(), 1)
        self.assertEqual(self.server.events.count(("body", 1)), 1)
        self.assertEqual(len(list(self.queue.glob("*.json"))), 1)
        self.assertEqual(self.publish(), "published")
        self.assertFalse(list(self.queue.iterdir()))
        for p in (self.state / "checked.json", self.public / "latest.json"):
            for value in ("检查星图", A, "工作计划"):
                self.assertNotIn(value, p.read_text())
        self.assertNotIn("seen", collect.load(self.public / "latest.json"))
        self.server.events.clear()
        self.collect()
        self.assertEqual(self.server.events, ["login", "search"])
        self.server.post(2, A, "修订后的计划内容")
        self.server.post(3, B, "无关来信", title="会议通知")
        self.collect()
        self.assertNotIn(("subject", 2), self.server.events)
        self.assertNotIn(("body", 2), self.server.events)
        self.assertNotIn(("body", 3), self.server.events)
        self.server.post(4, B, fixture.mail()["text"])
        self.collect()
        self.assertEqual(self.server.events.count(("body", 4)), 1)
        self.assertEqual(self.collect(), 0)
        self.publish()
        self.assertEqual(len(self.model.calls), 4)
        self.public.joinpath("latest.json").unlink()
        self.assertEqual(self.collect(), 0)
        self.assertEqual(
            set(collect.load(self.public / "latest.json")["results"].values()),
            {"received"},
        )
        self.assertIsNone(self.publish())
        self.assertEqual(len(self.model.calls), 4)
        self.clock = NEXT
        self.server.post(5, A, fixture.mail()["text"], stamp=NEXT)
        self.assertEqual(self.collect(), 1)
        self.assertEqual(self.server.events.count(("body", 5)), 1)
        self.assertEqual(
            collect.load(self.public / "latest.json")["results"][
                run.inbox.sender_key(B)
            ],
            "missing",
        )

    def test_migration_from_already_complete(self):
        snapshot = {
            "day": fixture.DAY,
            "at": int(NOW.timestamp() * 1000),
            "results": {run.inbox.sender_key(x): "received" for x in (A, B)},
        }
        run.inbox.commit(self.public, snapshot)
        self.assertEqual(self.collect(), 0)
        self.assertEqual(collect.load(self.state / "checked.json"), snapshot)
        self.assertEqual(collect.load(self.public / "latest.json"), snapshot)

    def test_retry_local_only(self):
        self.server.post(1, A, fixture.mail()["text"])
        self.collect(ROSTER[:1])

        class Retry(fixture.Fake):
            failed = False

            def __call__(self, stage, data):
                if not self.failed:
                    self.failed = True
                    raise TimeoutError
                return super().__call__(stage, data)

        self.model = Retry()
        self.publish()
        self.assertTrue(list(self.queue.iterdir()))
        self.assertEqual(self.collect(ROSTER[:1]), 0)
        self.assertEqual(self.publish(), "published")
        self.assertFalse(list(self.queue.iterdir()))
        self.assertEqual(self.server.events.count(("body", 1)), 1)

    def test_invalid_body_and_final_failure(self):
        self.server.post(1, A, "密码：fake-text")
        self.server.post(2, B, "不完整的任务内容")
        self.collect()
        for _ in range(4):
            self.assertEqual(self.collect(), 0)
            self.publish()
        self.assertEqual(len(self.model.calls), 3)
        self.assertFalse(list(self.queue.iterdir()))
        self.assertEqual(self.server.events.count("login"), 1)
        self.assertEqual(
            set(collect.load(self.home / "automatic/status.json")["warnings"].values()),
            {"review"},
        )

    def test_uid_reuse_and_change_of_day(self):
        self.server.post(1, A, "无关来信", title="会议通知")
        self.collect()
        self.server.epoch = b"101"
        self.server.post(1, B, fixture.mail()["text"])
        self.collect()
        self.assertIn(("body", 1), self.server.events)
        self.clock = NEXT
        self.collect()
        self.assertFalse(list(self.queue.iterdir()))
