import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "worker"))
import datetime as dt
from email.message import EmailMessage
from pathlib import Path
import tempfile
import unittest
import inbox

NOW = dt.datetime(2023, 12, 17, 9, 55, tzinfo=inbox.ZONE)
SENDER = "fixture@example.invalid"


def message(title, stamp=NOW, sender=SENDER):
    msg = EmailMessage()
    msg["Date"] = stamp
    msg["Subject"] = title
    msg["From"] = sender
    return msg.as_bytes()


class MockIMAP:
    def select(self, folder, readonly):
        assert folder == "INBOX" and readonly
        return "OK", [b"4"]

    def uid(self, cmd, *args):
        if cmd == "SEARCH":
            assert args == (None, "SINCE", "16-Dec-2023")
            return "OK", [b"1 2 3"]
        assert cmd == "FETCH" and args[0].isdigit()
        assert args[1] in [
            "(UID BODY.PEEK[HEADER.FIELDS (FROM DATE)])",
            "(UID BODY.PEEK[HEADER.FIELDS (FROM DATE SUBJECT)])",
        ]
        return "OK", [(b"", message("今日工作任务"))]


class MailTest(unittest.TestCase):
    def test_subjects(self):
        for t in [
            "策展组今日安排",
            "科普组每日工作任务重点",
            "观星夜 2024.01.30 工作计划",
            "现场重点工作",
            "值班任务安排",
            "当日计划",
        ]:
            self.assertEqual(inbox.classify(message(t), SENDER, NOW.date()), "received")

    def test_exclusions(self):
        for t in ["参观预约确认", "回复：今日工作任务", "工作进度汇报", "明日计划"]:
            self.assertEqual(inbox.classify(message(t), SENDER, NOW.date()), "other")
        self.assertEqual(
            inbox.classify(
                message("日计划", sender="other@example.invalid"), SENDER, NOW.date()
            ),
            "other",
        )
        self.assertEqual(
            inbox.classify(
                message("今日工作任务", NOW - dt.timedelta(days=1)), SENDER, NOW.date()
            ),
            "other",
        )
        self.assertEqual(
            inbox.classify(
                message(
                    "今日工作任务",
                    dt.datetime(2023, 12, 16, 16, 0, tzinfo=dt.timezone.utc),
                ),
                SENDER,
                NOW.date(),
            ),
            "received",
        )
        self.assertEqual(
            inbox.classify(message("今日分工"), SENDER, NOW.date()), "uncertain"
        )

    def test_readonly_and_dedupe(self):
        r = inbox.scan(MockIMAP(), [{"email": SENDER}], NOW)
        self.assertEqual(list(r["results"].values()), ["received"])
        with tempfile.TemporaryDirectory() as d:
            inbox.commit(Path(d), r)
            r["results"][next(iter(r["results"]))] = "missing"
            inbox.commit(Path(d), r)
            snapshot = Path(d, "latest.json").read_text()
            self.assertIn("received", snapshot)
            self.assertNotIn(SENDER, snapshot)
            self.assertNotIn("subject", snapshot)

    def test_bad_sync(self):
        class Partial(MockIMAP):
            def search(self, *a):
                return self.uid("SEARCH", *a)

            def fetch(self, *a):
                return self.uid("FETCH", *a)

            def uid(self, cmd, *args):
                return ("OK", []) if cmd == "FETCH" else super().uid(cmd, *args)

        with self.assertRaises(RuntimeError):
            inbox.scan(Partial(), [{"email": SENDER}], NOW)

    def test_sequence_fallback_and_privacy(self):
        class Ali(MockIMAP):
            def uid(self, *a):
                raise inbox.imaplib.IMAP4.error("BAD")

            def search(self, *a):
                assert a == (None, "SINCE", "16-Dec-2023")
                return "OK", [b"1 2 3"]

            def fetch(self, num, query):
                assert num.isdigit()
                if "PEEK" in query:
                    return "BAD", []
                if num == b"3":
                    assert "SUBJECT" not in query
                    return "OK", [
                        (b"", message("other", sender="other@example.invalid"))
                    ]
                if num == b"2":
                    assert "SUBJECT" not in query
                    return "OK", [(b"", message("old", NOW - dt.timedelta(days=1)))]
                assert "HEADER.FIELDS" in query
                return "OK", [(b"", message("工作计划"))]

        self.assertEqual(
            list(inbox.scan(Ali(), [{"email": SENDER}], NOW)["results"].values()),
            ["received"],
        )

    def test_empty_inbox(self):
        class Empty(MockIMAP):
            def uid(self, cmd, *args):
                assert cmd == "SEARCH"
                return "OK", [b""]

        self.assertEqual(
            list(inbox.scan(Empty(), [{"email": SENDER}], NOW)["results"].values()),
            ["missing"],
        )
