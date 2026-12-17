"""Mail to Taskboard. Demo and production never use the same configuration or data directory."""

import argparse
import datetime as dt
import fcntl
import json
import os
from pathlib import Path
import re
import shutil
import sys
import time
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT / "worker"))
import collect
import inbox
import mail_source
import model
import recheck
import run
import validate

DEMO = ROOT / ".runtime/demo"
EXAMPLE = ROOT / "config.example.json"


class ConfigError(ValueError):
    pass


def check(ok, field):
    if not ok:
        raise ConfigError("请检查配置项 " + field)


def secret(name):
    key = "TASKBOARD_" + name
    value = os.environ.get(key)
    file = os.environ.get(key + "_FILE")
    if file:
        check(not value, key + " 与文件变量只能使用一种")
        path = Path(file).expanduser().resolve()
        check(
            path.is_file() and not path.is_relative_to(ROOT),
            key + "_FILE 请指向仓库外的文件",
        )
        check(path.stat().st_mode & 0o077 == 0, key + "_FILE 文件只允许属主读写")
        value = path.read_text().strip()
    check(value and not any(ch in value for ch in "\r\n\0"), key)
    return value


def config(demo=False):
    path = (
        EXAMPLE
        if demo
        else Path(os.environ.get("TASKBOARD_CONFIG", ROOT / "config.local.json"))
        .expanduser()
        .resolve()
    )
    if not path.is_file():
        raise ConfigError(
            "未找到正式配置。请复制 config.example.json 为 config.local.json 并填写配置。"
        )
    cfg = json.loads(path.read_text())
    s, m, a, w = cfg["site"], cfg["mail"], cfg["ai"], cfg["wecom"]
    check(re.fullmatch(r"[\w ·-]{1,40}", s["name"]), "site.name")
    check(re.fullmatch(r"/(?:[a-zA-Z0-9_-]+/)*", s["basePath"]), "site.basePath")
    check(
        0 < s["port"] < 65536 and 1 <= s["sessionMinutes"] <= 1440,
        "site.port / sessionMinutes",
    )
    check(-720 <= s["utcOffsetMinutes"] <= 840, "site.utcOffsetMinutes")
    check(
        s["areas"] and all(re.fullmatch(r"[\w-]{1,16}", x) for x in s["areas"]),
        "site.areas",
    )
    check(
        30 <= m["intervalSeconds"] <= 86400 and 0 < m["port"] < 65536,
        "mail.intervalSeconds / port",
    )
    check(
        1024 <= m["maxMessageBytes"] <= 33554432 and 4 <= m["maxTextChars"] <= 100000,
        "mail size",
    )
    check(
        1 <= a["maxAttempts"] <= 10 and 1 <= a["timeoutSeconds"] <= 600,
        "ai.maxAttempts / timeoutSeconds",
    )
    check(
        all(isinstance(x, str) and x.strip() for x in m["extraSubjects"]),
        "mail.extraSubjects",
    )
    teams = cfg["teams"]
    identities = [u.casefold() for team in teams for u in team["userIds"]]
    check(len(set(identities)) == len(identities), "多个组不能共用同一个成员身份")
    check(teams and len({r["group"] for r in teams}) == len(teams), "teams.group")
    check(len({r["email"].lower() for r in teams}) == len(teams), "teams.email")
    for row in teams:
        check(
            all(re.fullmatch(r"[\w ·-]{1,40}", row[k]) for k in ["group", "leader"]),
            "teams.group / leader",
        )
        check(inbox.ADDRESS.fullmatch(row["email"].lower()), "teams.email")
        check(
            isinstance(row["userIds"], list)
            and all(isinstance(x, str) and x.strip() for x in row["userIds"]),
            "teams.userIds",
        )
        check(
            isinstance(row["aliases"], dict)
            and all(k and v for k, v in row["aliases"].items()),
            "teams.aliases",
        )
    if not demo:
        check(
            set(s)
            == {
                "name",
                "origin",
                "basePath",
                "port",
                "sessionMinutes",
                "utcOffsetMinutes",
                "areas",
            },
            "site",
        )
        origin = urlsplit(s["origin"])
        check(
            origin.scheme == "https"
            and origin.hostname
            and not origin.username
            and not origin.password
            and not origin.path
            and not origin.query
            and not origin.fragment,
            "site.origin",
        )
        check(
            isinstance(w["ownerIds"], list)
            and all(isinstance(v, str) and v.strip() for v in w["ownerIds"]),
            "wecom.ownerIds",
        )
        check(
            re.fullmatch(r"[a-zA-Z0-9.-]+", m["host"])
            and inbox.ADDRESS.fullmatch(m["account"].lower()),
            "mail.host / account",
        )
        check(
            not any(
                k in d
                for d in [cfg, m, a, w]
                for k in ("password", "key", "secret", "code", "token")
            ),
            "密钥必须由环境或外部文件提供",
        )
    return cfg


def configure(cfg):
    site, mail, ai = cfg["site"], cfg["mail"], cfg["ai"]
    inbox.ZONE = dt.timezone(dt.timedelta(minutes=site["utcOffsetMinutes"]))
    inbox.HOST, inbox.PORT, inbox.FOLDER = mail["host"], mail["port"], mail["folder"]
    inbox.EXTRA = tuple(mail["extraSubjects"])
    mail_source.MAX_BYTES = mail["maxMessageBytes"]
    mail_source.MAX_CHARS = mail["maxTextChars"]
    validate.AREAS = set(site["areas"])
    model.PROMPTS["汇总部门重点"] = (
        (ROOT / "worker/prompts/overview.txt")
        .read_text()
        .replace("{{areas}}", "、".join(site["areas"]))
    )
    run.SITE = {"name": site["name"], "areas": site["areas"]}
    run.MAX_ATTEMPTS = ai["maxAttempts"]


def departments(cfg):
    return [
        {
            "group": r["group"],
            "leader": r["leader"],
            "email": r["email"].lower(),
            "hashes": [inbox.sender_key(x) for x in r["userIds"]],
        }
        for r in cfg["teams"]
    ]


def mkdir(path):
    path.mkdir(mode=0o700, parents=True, exist_ok=True)
    check(path.is_dir() and path.stat().st_mode & 0o077 == 0, "数据目录权限应为 0700")
    return path


def locations(cfg, demo):
    if demo:
        check(
            not DEMO.is_symlink() and not DEMO.parent.is_symlink(),
            "演示目录禁止使用软链接",
        )
        base = DEMO
        temp = base / "work"
    else:
        base, temp = [
            (ROOT / Path(cfg[k]).expanduser()).resolve()
            for k in ("dataDir", "runtimeDir")
        ]
        for path in [base, temp]:
            check(
                not path.is_relative_to(DEMO) and not DEMO.is_relative_to(path),
                "正式目录与演示目录必须隔离",
            )
            check(
                not path.is_relative_to(ROOT) or path.is_relative_to(ROOT / ".runtime"),
                "仓库内的数据必须放在 .runtime 下",
            )
    mkdir(base)
    mkdir(temp)
    recheck.ROOT = mkdir(temp / "jobs")
    return base, temp


def seed(home, temp, cfg):
    data = json.loads((ROOT / "examples/board.json").read_text())
    leaders = departments(cfg)
    start = run.now()
    for offset in (1, 0):
        stamp = start - dt.timedelta(days=offset)
        sample = dict(data)
        if offset:
            sample["summary"] = "筹备观星夜，核对展区布置和星图拼片。"
            sample["groups"] = data["groups"][:2]
            sample["projects"] = data["projects"][:2]
            sample["focus"] = data["focus"][:2]
        run.render(stamp.date().isoformat(), sample, leaders, home, lambda: stamp)
    inbox.commit(
        mkdir(temp / "results"),
        {
            "day": start.date().isoformat(),
            "at": int(start.timestamp() * 1000),
            "results": {inbox.sender_key(r["email"]): "received" for r in leaders},
        },
    )


def web(home, temp, cfg, demo, port):
    site = dict(cfg["site"], intervalSeconds=cfg["mail"]["intervalSeconds"])
    if demo:
        site["origin"] = "http://127.0.0.1:" + str(port)
        seed(home, temp, cfg)
    owners = cfg["wecom"]["ownerIds"]
    webcfg = dict(
        site=site,
        demo=demo,
        dir=str(home),
        port=port,
        leaders=departments(cfg),
        receiptFile=str(temp / "results/latest.json"),
        wecom={k: cfg["wecom"][k] for k in ("corp", "agent", "appName")},
        refresh=(
            None
            if demo or not owners
            else {
                "dir": str(recheck.ROOT),
                "hashes": [inbox.sender_key(v) for v in owners],
            }
        ),
    )
    env = {
        "PATH": os.environ["PATH"],
        "LANG": "C.UTF-8",
        "TASKBOARD_WEB": json.dumps(webcfg),
    }
    if not demo:
        env["TASKBOARD_WECOM_SECRET"] = secret("WECOM_SECRET")
    os.execvpe("node", ["node", str(ROOT / "web/server.cjs")], env)


def poll(home, temp, cfg, role, once):
    state = mkdir(home / "private")
    results = mkdir(temp / "results")
    queue = mkdir(temp / "queue")
    teams = departments(cfg)
    cred = {"aliases": {r["group"]: r["aliases"] for r in cfg["teams"]}}
    publisher = role == "publish"
    if publisher:
        try:
            ai = model.Model(dict(cfg["ai"], key=secret("AI_KEY")))
        except ConfigError:
            raise
        except ValueError:
            raise ConfigError("请检查模型、HTTPS 接口、处理授权及密钥。") from None
        trigger = "ready.json"

        def step():
            day = run.now().date().isoformat()
            if not recheck.publish_job(
                home, state, teams, cred, queue, ai, run.now, run.process
            ):
                receipt = run.load(results / "latest.json", {})
                run.publish_queue(home, state, teams, cred, queue, receipt, ai)
            for old in state.glob("20??-??-??.json"):
                if old.stem < day:
                    old.unlink()

    else:
        cred["mail"] = {
            "account": cfg["mail"]["account"].lower(),
            "code": secret("MAIL_PASSWORD"),
        }
        trigger = "request.json"

        def step():
            args = (teams, cred, mkdir(home / "seen"), results, queue, home)
            if not recheck.collect_job(*args, run.now):
                collect.collect(*args)

    with (state / (role + ".lock")).open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        due = 0
        while True:
            if time.monotonic() >= due or (recheck.ROOT / trigger).exists():
                try:
                    step()
                except Exception as exc:
                    print(
                        "处理失败",
                        role,
                        type(exc).__name__,
                        file=sys.stderr,
                        flush=True,
                    )
                    if once:
                        return 1
                if once:
                    return 0
                due = time.monotonic() + cfg["mail"]["intervalSeconds"]
            time.sleep(2)


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description="邮件日计划看板")
    parser.add_argument("role", choices=["demo", "web", "collect", "publish", "check"])
    parser.add_argument("--port", type=int, help="本地演示端口")
    parser.add_argument("--once", action="store_true", help="收件或发布只执行一次")
    args = parser.parse_args()
    demo = args.role == "demo"
    cfg = config(demo)
    configure(cfg)
    if args.role == "check":
        print("配置结构有效。未连接外部服务。")
        return
    home, temp = locations(cfg, demo)
    if args.role in ("demo", "web"):
        check(demo or not args.port, "正式端口请在配置中设置")
        check(shutil.which("node"), "请安装 Node.js 22 或更新版本")
        port = args.port or cfg["site"]["port"]
        check(0 < port < 65536, "port")
        web(home, temp, cfg, demo, port)
    return poll(home, temp, cfg, args.role, args.once)


if __name__ == "__main__":
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        pass
    except ConfigError as exc:
        print(exc, file=sys.stderr)
        sys.exit(2)
    except Exception as exc:
        print(
            "启动失败，请检查配置文件、运行权限和依赖。",
            type(exc).__name__,
            file=sys.stderr,
        )
        sys.exit(1)
