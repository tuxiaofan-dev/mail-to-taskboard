"""One mailbox reader. Durable receipt locks, transient sanitized text for the publisher."""

import datetime as dt
import json
import os
from pathlib import Path
import tempfile

HERE = Path(__file__).resolve().parent

import ssl
import inbox
from mail_source import read


def load(path):
    return json.loads(path.read_bytes()) if path.is_file() else {}


def put(path, value, mode=0o600):
    with tempfile.NamedTemporaryFile("w", dir=path.parent, delete=False) as f:
        json.dump(value, f, ensure_ascii=False)
        f.flush()
        os.fchmod(f.fileno(), mode)
        os.fsync(f.fileno())
    os.replace(f.name, path)


def clock():
    return dt.datetime.now(inbox.ZONE)


def collect(leaders, cred, state, folder, queue, home, now=clock):
    start = now()
    day = start.date().isoformat()
    keys = {inbox.sender_key(r["email"]) for r in leaders}
    if not keys or len(keys) != len(leaders):
        raise ValueError("roster")
    ledger = state / "checked.json"
    public = folder / "latest.json"
    previous = load(ledger)
    visible = load(public)
    if previous.get("day") != day:
        previous = visible if visible.get("day") == day else {}
    for directory, pattern in ((queue, "*.json"), (state, "*.found")):
        for path in directory.glob(pattern):
            if not path.name.startswith(day + "-"):
                path.unlink(missing_ok=True)
    prior = previous.get("results", {})
    for key in keys:
        if (state / (day + "-" + key + ".found")).exists():
            prior[key] = "received"
    if previous:
        previous["results"] = prior
    elif prior:
        previous = {"day": day, "results": prior, "at": int(start.timestamp() * 1000)}
    if all(prior.get(key) == "received" for key in keys):
        result = {
            "day": day,
            "at": previous["at"],
            "results": {key: "received" for key in keys},
        }
        if load(ledger) != result:
            put(ledger, result)
        if visible != result:
            inbox.commit(folder, result)
        print("Complete", day, len(keys), "mailbox skipped", flush=True)
        return
    if (folder / "needs-auth").exists():
        raise ValueError("authentication paused")
    config = cred["mail"]
    if not inbox.ADDRESS.fullmatch(config["account"]):
        raise ValueError("account")
    manual = (home / "archive" / day / "index.html").exists()
    inbox.STEP = "connect"
    with inbox.imaplib.IMAP4_SSL(
        inbox.HOST,
        inbox.PORT,
        ssl_context=ssl.create_default_context(),
        timeout=12,
    ) as client:
        try:
            inbox.STEP = "login"
            client.login(config["account"], config["code"])
        except inbox.imaplib.IMAP4.error:
            (folder / "needs-auth").touch(mode=0o600)
            raise

        def match(sender, reference):
            key = inbox.sender_key(sender)
            if now().date() != start.date():
                raise ValueError("midnight")
            # A failed download is a review case, never a reason to select a later message.
            lock = state / (day + "-" + key + ".found")
            if lock.exists():
                return
            lock.touch(mode=0o600, exist_ok=False)
            if manual:
                return
            inbox.STEP = "body"
            try:
                mail = read(client, reference, sender, start.date())
            except (ValueError, RuntimeError, LookupError, UnicodeError):
                mail = None
            put(queue / (day + "-" + key + ".json"), {"day": day, "mail": mail}, 0o600)

        result = inbox.scan(client, leaders, start, previous=previous, on_match=match)
        inbox.STEP = "logout"
    if now().date() != start.date() or set(result["results"]) != keys:
        raise ValueError("incomplete")
    inbox.STEP = "save"
    put(ledger, result)
    inbox.commit(folder, result)
    print(
        "Checked",
        day,
        "received",
        list(result["results"].values()).count("received"),
        flush=True,
    )
