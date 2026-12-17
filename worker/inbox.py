"""Read-only mailbox selection and daily header matching. No mailbox contents in the receipt ledger."""

import datetime as dt
import hashlib
import imaplib
import json
import os
import re
import tempfile
from email import policy
from email.parser import BytesHeaderParser
from email.utils import parsedate_to_datetime

ZONE = dt.timezone(dt.timedelta(hours=8))
HOST = ""
PORT = 993
FOLDER = "INBOX"
EXTRA = ()
MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split()
PLAN = re.compile(
    r"工作(?:任务|计划|安排|重点)|重点工作|日计划|(?:今日|当日|本日|每日|今天|今日组内)(?:重点|计划|任务|安排)|任务(?:计划|安排)|晨会计划|组内重点|重点任务"
)
OTHER = re.compile(
    r"^(?:回复|答复|转发|re|fwd?)[:：]|工作总结|进度汇报|工作汇报|日报反馈|明日计划|周计划|月计划|自动回复",
    re.I,
)
ADDRESS = re.compile(r"[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]{2,}")


def classify(raw, sender, day, revisions=False):
    msg = BytesHeaderParser(policy=policy.default).parsebytes(raw)
    if len(msg.get_all("from", [])) != 1 or len(msg["from"].addresses) != 1:
        return "uncertain"
    if msg["from"].addresses[0].addr_spec.lower() != sender:
        return "other"
    try:
        sent = parsedate_to_datetime(str(msg["date"]))
        if not sent.tzinfo:
            return "uncertain"
        if sent.astimezone(ZONE).date() != day:
            return "other"
    except (ValueError, TypeError, OverflowError):
        return "uncertain"
    title = re.sub(r"\s+", "", str(msg["subject"] or ""))
    if revisions and re.search(r"修订|更正|更新版|修正版|重新发送|重发", title):
        title = re.sub(r"^(?:(?:回复|答复|re)[:：])+", "", title, flags=re.I)
    if OTHER.search(title):
        return "other"
    if PLAN.search(title) or any(word in title for word in EXTRA):
        return "received"
    if not title or re.search(r"今日|计划|日程|任务|重点|工作|安排|日报", title):
        return "uncertain"
    return "other"


STEP = "config"


def request(client, uid, command, *args):
    try:
        if uid:
            return client.uid(command, *args)
        return getattr(client, command.lower())(*args)
    except imaplib.IMAP4.abort:
        raise
    except imaplib.IMAP4.error:
        return "BAD", []


def read_fields(client, uid, number, fields, methods):
    # Called only after a successful read-only EXAMINE. Never request a body.
    global STEP
    STEP = "subject" if "SUBJECT" in fields else "sender"
    for mode in list(methods):
        query = f"(UID {mode}[HEADER.FIELDS ({fields})])"
        ok, records = request(client, uid, "FETCH", number, query)
        if ok != "OK":
            continue
        parts = [
            r[1] for r in records if isinstance(r, tuple) and isinstance(r[1], bytes)
        ]
        if len(parts) == 1 and parts[0].strip():
            methods.remove(mode)
            methods.insert(0, mode)
            return parts[0]
    raise RuntimeError("header")


def sender_key(address):
    return hashlib.sha256(address.lower().encode()).hexdigest()


def scan(client, leaders, now, *, previous=None, on_match=None, revisions=False):
    global STEP
    today = now.astimezone(ZONE).date()
    prev = today - dt.timedelta(days=1)
    since = f"{prev.day:02}-{MONTHS[prev.month-1]}-{prev.year}"
    emails = {row["email"].lower() for row in leaders}
    if not emails or not all(ADDRESS.fullmatch(e) for e in emails):
        raise ValueError("roster")
    previous = previous or {}
    day = today.isoformat()
    if previous.get("day") != day:
        previous = {}
    prior = previous.get("results", {})
    statuses = {e: prior.get(sender_key(e), "missing") for e in emails}
    if all(v == "received" for v in statuses.values()):
        return previous
    STEP = "folder"
    if client.select(FOLDER, readonly=True)[0] != "OK":
        raise RuntimeError("folder")
    validity = ""
    if hasattr(client, "response"):
        _, values = client.response("UIDVALIDITY")
        if values and isinstance(values[0], bytes) and values[0].isdigit():
            validity = values[0].decode("ascii")
    same = (
        validity
        and previous.get("validity") == validity
        and set(prior) == {sender_key(e) for e in emails}
    )
    seen = set(previous.get("seen", [])) if same else set()
    for uid in (True, False):
        STEP = "search"
        ok, ids = request(client, uid, "SEARCH", None, "SINCE", since)
        if ok != "OK" or not ids or not isinstance(ids[0], bytes):
            continue
        numbers = ids[0].split()
        if not all(n.isdigit() for n in numbers):
            raise RuntimeError("uids")
        if not uid or not same:
            statuses = {
                k: "received" if v == "received" else "missing"
                for k, v in statuses.items()
            }
        methods = ["BODY.PEEK", "BODY"]
        try:
            for number in reversed(numbers):
                if uid and int(number) in seen:
                    continue
                raw = read_fields(client, uid, number, "FROM DATE", methods)
                head = BytesHeaderParser(policy=policy.default).parsebytes(raw)
                if (
                    len(head.get_all("from", [])) != 1
                    or len(head["from"].addresses) != 1
                ):
                    raise RuntimeError("invalid sender")
                sender = head["from"].addresses[0].addr_spec.lower()
                if sender not in emails or statuses[sender] == "received":
                    continue
                try:
                    sent = parsedate_to_datetime(str(head["date"]))
                    if not sent.tzinfo:
                        raise ValueError
                except (ValueError, TypeError, OverflowError):
                    statuses[sender] = "uncertain"
                    continue
                if sent.astimezone(ZONE).date() != today:
                    continue
                full = read_fields(client, uid, number, "FROM DATE SUBJECT", methods)
                outcome = classify(full, sender, today, revisions)
                if outcome in ("uncertain", "received"):
                    statuses[sender] = outcome
                if outcome == "received" and on_match is not None:
                    on_match(sender, (uid, number, full))
                if all(s == "received" for s in statuses.values()):
                    break
        except RuntimeError:
            if uid:
                continue
            raise
        results = {sender_key(k): v for k, v in statuses.items()}
        return {
            "day": day,
            "at": int(now.timestamp() * 1000),
            "results": results,
            "validity": validity,
            "seen": list(map(int, numbers)) if uid and validity else [],
        }
    raise RuntimeError("search")


def commit(folder, result):
    target = folder / "latest.json"
    if target.exists():
        old = json.loads(target.read_text())
        if old["day"] == result["day"]:
            for k in result["results"]:
                if old["results"].get(k) == "received":
                    result["results"][k] = "received"
    with tempfile.NamedTemporaryFile("w", dir=folder, delete=False) as f:
        json.dump({k: result[k] for k in ("at", "day", "results")}, f)
        f.flush()
        os.fchmod(f.fileno(), 0o644)
    os.replace(f.name, target)
