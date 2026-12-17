"""Explicit owner requests use a separate job from the ordinary daily lock."""

import datetime as dt
import hashlib
import json
import os
from pathlib import Path
import re
import tempfile
import ssl
import inbox

ROOT = Path(".runtime/transient/jobs")


def write(path, data, mode=0o640):
    with tempfile.NamedTemporaryFile("w", dir=path.parent, delete=False) as f:
        json.dump(data, f, ensure_ascii=False)
        f.flush()
        os.fchmod(f.fileno(), mode)
    os.replace(f.name, path)


def load(path):
    return json.loads(path.read_bytes()) if path.is_file() else {}


def board(home, day):
    manual = home / "archive" / day / "index.html"
    auto = home / "automatic/archive" / day
    base = hashlib.sha256(manual.read_bytes()).hexdigest() if manual.is_file() else ""
    if (auto / "index.html").is_file() and (
        not base or load(auto / "revision.json").get("base") == base
    ):
        return auto / "index.html", base
    return manual, base


def rows(path):
    if not path.is_file():
        return {}, {}
    html = path.read_text()
    data = json.loads(html.split("const D=", 1)[1].split(";\n", 1)[0])
    labels = json.loads(html.split("const labels=", 1)[1].split(";\n", 1)[0])
    plans = {}
    for i, (team, name, tasks, m, *status) in enumerate(data["rows"]):
        when, leader, subject = data["mail"][m]
        p = plans.setdefault(
            team,
            {
                "group": [team, when, leader, subject, data["reminders"][m], []],
                "statuses": {},
                "stamp": "",
                "signature": "",
            },
        )
        titles = labels[i].split("|") if tasks else []
        if len(titles) != len(tasks):
            raise ValueError("labels")
        p["group"][5].append([name, *[[a, b] for a, b in zip(titles, tasks)]])
        p["statuses"][name] = status[0] if status else "今日计划"
    return plans, data


def pending(name, clock):
    path = ROOT / (name + ".json")
    job = load(path)
    if not job:
        return None
    if (
        job.get("day") != clock().date().isoformat()
        or not re.fullmatch(r"[a-f0-9]{32}", job.get("id", ""))
        or not 0 <= clock().timestamp() * 1000 - job.get("at", 0) < 1800000
    ):
        path.unlink(missing_ok=True)
        return None
    return job


def finish(job, clock, **result):
    write(
        ROOT / "done.json",
        {"at": int(clock().timestamp() * 1000), "day": job["day"], **result},
    )


def lookup(job, leaders, cred, state, folder, queue, home, clock):
    from mail_source import read

    day = job["day"]
    now = clock()
    if day != now.date().isoformat() or (folder / "needs-auth").exists():
        raise ValueError("unavailable")
    active, _ = board(home, day)
    plans, data = rows(active)
    stamps = data.get("sourceTimes", {})
    by_address = {r["email"].lower(): r["group"] for r in leaders}
    config = cred["mail"]
    if not inbox.ADDRESS.fullmatch(config["account"]):
        raise ValueError("account")
    letters = {}
    with inbox.imaplib.IMAP4_SSL(
        inbox.HOST,
        inbox.PORT,
        ssl_context=ssl.create_default_context(),
        timeout=12,
    ) as client:
        try:
            client.login(config["account"], config["code"])
        except inbox.imaplib.IMAP4.error:
            (folder / "needs-auth").touch(mode=0o600)
            raise

        def match(sender, reference):
            team = by_address[sender]
            header = inbox.BytesHeaderParser(policy=inbox.policy.default).parsebytes(
                reference[2]
            )
            stamp = inbox.parsedate_to_datetime(str(header["date"])).astimezone(
                inbox.ZONE
            )
            if team in plans:
                last = stamps.get(team)
                if last and stamp <= dt.datetime.fromisoformat(last):
                    return
                if not last:
                    shown = plans[team]["group"][1]
                    minute = stamp.strftime("%H:%M")
                    if minute < shown or (
                        minute == shown
                        and not re.search(
                            r"修订|更正|更新版|修正版|重新发送|重发",
                            str(header["subject"]),
                        )
                    ):
                        return
            try:
                letters[team] = read(
                    client, reference, sender, now.date(), revisions=True
                )
            except (ValueError, RuntimeError, LookupError, UnicodeError):
                letters[team] = None

        result = inbox.scan(client, leaders, now, on_match=match, revisions=True)
    if clock().date() != now.date():
        raise ValueError("midnight")
    ledger = state / "checked.json"
    for earlier in (load(ledger), load(folder / "latest.json")):
        if earlier.get("day") == day:
            for k in result["results"]:
                if earlier["results"].get(k) == "received":
                    result["results"][k] = "received"
    for k, v in result["results"].items():
        if v == "received":
            (state / (day + "-" + k + ".found")).touch(mode=0o600, exist_ok=True)
    write(ledger, result, 0o600)
    inbox.commit(folder, result)
    if letters:
        write(queue / (day + "-" + job["id"] + ".revision.json"), letters)
        write(ROOT / "ready.json", job)
    else:
        finish(job, clock)


def collect_job(leaders, cred, state, folder, queue, home, clock):
    job = pending("request", clock)
    if not job:
        return False
    try:
        lookup(job, leaders, cred, state, folder, queue, home, clock)
    except Exception:
        finish(job, clock, error="scan")
        raise
    finally:
        (ROOT / "request.json").unlink(missing_ok=True)
    return True


def publish_job(home, state, leaders, cred, queue, model, clock, process):
    job = pending("ready", clock)
    if not job:
        return False
    batch = queue / (job["day"] + "-" + job["id"] + ".revision.json")
    try:
        letters = load(batch)
        if not letters:
            raise ValueError("empty")
        aliases = cred["aliases"]
        for team, mail in letters.items():
            if mail:
                for source, target in aliases.get(team, {}).items():
                    mail["text"] = mail["text"].replace(source, target)
        outcome = process(home, state, leaders, letters, model, clock, refresh=True)
        finish(job, clock, **outcome)
    except Exception:
        finish(job, clock, error="publish")
        raise
    finally:
        batch.unlink(missing_ok=True)
        (ROOT / "ready.json").unlink(missing_ok=True)
    return True
