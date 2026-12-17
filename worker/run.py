"""One idempotent pass. The independent receipt checker stays usable during AI failures."""

import datetime as dt
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent
BASE = HERE.parent
SITE = {}
MAX_ATTEMPTS = 3
import inbox
from mail_source import digest
from model import PROMPTS
from align import align
import recheck
from validate import extract, overview, public_input, require, string


def now():
    return dt.datetime.now(inbox.ZONE)


def save(path, data, mode=0o600):
    with tempfile.NamedTemporaryFile("w", dir=path.parent, delete=False) as f:
        json.dump(data, f, ensure_ascii=False)
        f.flush()
        os.fchmod(f.fileno(), mode)
        os.fsync(f.fileno())
    os.replace(f.name, path)


def load(path, default):
    return json.loads(path.read_text()) if path.is_file() else default


def publish_queue(home, state, leaders, cred, queue, receipt, model, clock=now):
    day = clock().date().isoformat()
    if receipt.get("day") != day:
        return
    file = state / (day + ".json")
    memo = load(file, {})
    manual = (home / "archive" / day).exists()
    letters = {}
    files = {}
    aliases = cred["aliases"]
    for row in leaders:
        key = inbox.sender_key(row["email"])
        if receipt["results"].get(key) != "received":
            continue
        team = row["group"]
        path = queue / (day + "-" + key + ".json")
        if manual or team in memo.get("plans", {}):
            path.unlink(missing_ok=True)
            continue
        files[team] = path
        item = load(path, {})
        mail = item.get("mail") if item.get("day") == day else None
        if mail:
            for source, target in aliases.get(team, {}).items():
                mail["text"] = mail["text"].replace(source, target)
        letters[team] = mail
    if manual:
        return
    if not letters and (
        not memo.get("plans")
        or (
            memo.get("published", "").endswith("True")
            and (home / "automatic/archive" / day / "index.html").is_file()
        )
    ):
        return
    require(clock().date().isoformat() == day)
    result = process(home, state, leaders, letters, model, clock)
    updated = load(file, {})
    for team, path in files.items():
        if (
            not letters[team]
            or team in updated.get("plans", {})
            or updated.get("failed", {}).get(team, {}).get("count", 0) >= MAX_ATTEMPTS
        ):
            path.unlink(missing_ok=True)
    return result


def known_members(home, leaders, day):
    result = {r["group"]: {r["leader"]} for r in leaders}
    for parent in (home / "archive", home / "automatic/archive"):
        for folder in sorted(parent.glob("20??-??-??"), reverse=True)[:7]:
            if folder.name > day or not (folder / "index.html").is_file():
                continue
            source = (folder / "index.html").read_text()
            if "const D=" not in source:
                continue
            data = json.loads(source.split("const D=", 1)[1].split(";\n", 1)[0])
            for team, name, *_ in data["rows"]:
                if team in result and name != "组内任务":
                    result[team].add(name)
    return result


def render(day, data, leaders, home, clock=now, base=""):
    auto = home / "automatic"
    archive = auto / "archive"
    versions = auto / "versions"
    for folder in (auto, archive, versions):
        folder.mkdir(exist_ok=True)
        folder.chmod(0o755)
    version = Path(tempfile.mkdtemp(prefix=day + "-", dir=versions))
    tmp = archive / ("." + version.name)
    try:
        # All three pages live in a single version. Only expose a finished build.
        env = {"PATH": os.environ["PATH"], "LANG": "C.UTF-8"}
        bundle = {
            "site": SITE,
            "data": data,
            "out": str(version),
            "roster": [{"group": r["group"], "leader": r["leader"]} for r in leaders],
        }
        subprocess.run(
            ["node", str(BASE / "renderer/build.cjs"), day, "--stdin"],
            input=json.dumps(bundle).encode(),
            env=env,
            check=True,
            timeout=25,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        for page in ("index.html", "members.html", "overview.html"):
            target = version / page
            html = target.read_text()
            require(html.startswith("<!doctype html>") and html.endswith("</html>"))
            target.chmod(0o644)
        if base:
            save(version / "revision.json", {"base": base}, 0o644)
        version.chmod(0o755)
        tmp.symlink_to("../versions/" + version.name)
        require(clock().date().isoformat() == day)
        if base:
            require(recheck.board(home, day)[1] == base)
        else:
            require(not (home / "archive" / day).exists())
        os.replace(tmp, archive / day)
    except BaseException:
        tmp.unlink(missing_ok=True)
        shutil.rmtree(version)
        raise
    # Retain the most recent prior edition for rollback.
    for old in sorted(
        versions.glob(day + "-*"), key=lambda p: p.stat().st_mtime, reverse=True
    )[2:]:
        if (
            old.is_dir()
            and not old.is_symlink()
            and old.resolve() != (archive / day).resolve()
        ):
            shutil.rmtree(old)


def process(home, state, leaders, letters, model, clock=now, refresh=False):
    start = clock()
    day = start.date().isoformat()
    (home / "automatic").mkdir(exist_ok=True)
    if not refresh and (home / "archive" / day).exists():
        return "manual"
    file = state / (day + ".json")
    memo = load(file, {"plans": {}, "failed": {}, "order": []})
    base = ""
    updated = []
    if refresh:
        active, base = recheck.board(home, day)
        originals, source = recheck.rows(active)
        if originals:
            for team, plan in originals.items():
                cached = memo["plans"].get(team, {})
                if cached.get("group") == plan["group"]:
                    plan["signature"] = cached.get("signature", "")
                plan["stamp"] = source.get("sourceTimes", {}).get(team, "")
            memo = {"plans": originals, "order": list(originals), "failed": {}}
            if source.get("legacy") or not source.get("links"):
                memo["legacy"] = source.get("legacy") or [r[:2] for r in source["rows"]]
    plans = memo["plans"]
    known = known_members(home, leaders, day)
    warnings = {}
    model_id = getattr(model, "model", "test")

    def attempt(key, signature, action):
        error = memo["failed"].get(key, {})
        count = error.get("count", 0) if error.get("signature") == signature else 0
        if count >= MAX_ATTEMPTS:
            warnings[key] = "review"
            return None
        try:
            result = action()
            memo["failed"].pop(key, None)
            return result
        except Exception as exc:
            memo["failed"][key] = {"signature": signature, "count": count + 1}
            warnings[key] = "review" if count + 1 >= MAX_ATTEMPTS else "retry"
            print("Plan step failed", key, type(exc).__name__, flush=True)
            return None

    for leader in leaders:
        team = leader["group"]
        if team not in letters:
            if not refresh and team in memo["failed"]:
                warnings[team] = "review"
            continue
        mail = letters[team]
        if not mail:
            warnings[team] = "review"
            continue
        previous = plans.get(team, {})
        signature = digest(
            mail["text"] + PROMPTS["提取日计划"] + model_id + leader["leader"]
        )
        if previous.get("signature") == signature:
            memo["failed"].pop(team, None)
            continue
        if refresh and previous:
            stamp = previous.get("stamp")
            if (stamp and mail["stamp"] <= stamp) or (
                not stamp and mail["time"] < previous["group"][1]
            ):
                continue
        if previous.get("stamp", "") > mail["stamp"]:
            continue

        def parse():
            string(mail["subject"], 140)
            if any(x in mail["subject"] for x in ("补充", "追加", "增补")):
                raise ValueError("partial")
            answer = model(
                "提取日计划", {"day": day, "group": team, "text": mail["text"]}
            )
            people, statuses, reminder = extract(
                align(answer, mail["text"], known[team]), mail["text"], known[team]
            )
            return {
                "signature": signature,
                "stamp": mail["stamp"],
                "statuses": statuses,
                "group": [
                    team,
                    mail["time"],
                    leader["leader"],
                    mail["subject"],
                    reminder,
                    people,
                ],
            }

        result = attempt(team, signature, parse)
        if result:
            if (
                refresh
                and previous
                and previous["group"][4:] == result["group"][4:]
                and previous["statuses"] == result["statuses"]
            ):
                continue
            updated.append(team)
            plans[team] = result
            if team not in memo["order"]:
                memo["order"].append(team)
        if not refresh:
            save(file, memo)
    if refresh and not updated:
        return {"updated": [], "review": list(warnings)}
    require(clock().date().isoformat() == day)
    groups = [plans[t]["group"] for t in memo["order"]]
    published = False
    if groups:
        names, tasks = public_input(groups, set().union(*known.values()))
        signature = digest(
            json.dumps([groups, [plans[t]["statuses"] for t in memo["order"]]])
            + PROMPTS["汇总部门重点"]
            + model_id
        )
        if signature != memo.get("brief_id"):

            def brief():
                if not tasks:
                    return [], []
                payload = [{"id": t["id"], "text": t["text"]} for t in tasks]
                return overview(
                    model("汇总部门重点", {"day": day, "tasks": payload}), names, tasks
                )

            result = attempt("_brief", signature, brief)
            if result is not None:
                memo["brief_id"] = signature
                memo["brief"] = result
            if not refresh:
                save(file, memo)
        ready = memo.get("brief_id") == signature
        if refresh and not ready:
            raise ValueError("summary incomplete")
        projects, focus = memo["brief"] if ready else ([], [])
        revision = signature + str(ready)
        if (
            memo.get("published") != revision
            or not (home / "automatic/archive" / day / "index.html").exists()
        ):
            summary = (
                "今日重点围绕" + "、".join(p[0] for p in projects[:3]) + "。"
                if projects
                else (
                    "今天暂无可展示的跨部门事项。"
                    if ready
                    else "今天的部门重点尚未发布。"
                )
            )
            data = {
                "groups": groups,
                "groupStatuses": {k: v["statuses"] for k, v in plans.items()},
                "asof": clock().strftime("%H:%M"),
                "summary": summary,
                "projects": projects,
                "focus": focus,
            }
            data["sourceTimes"] = {
                k: v["stamp"] for k, v in plans.items() if v.get("stamp")
            }
            data["legacy"] = memo.get("legacy")
            render(day, data, leaders, home, clock, base)
            memo["published"] = revision
            published = True
    save(file, memo)
    root = home / "automatic"
    save(root / "status.json", {"day": day, "warnings": warnings}, 0o644)
    print(
        "Plans",
        len(groups),
        "pending",
        len(warnings),
        "published",
        published,
        flush=True,
    )
    if refresh:
        return {"updated": updated, "review": list(warnings)}
    return "published" if published else "unchanged"
