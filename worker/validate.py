"""Reject incomplete or unsupported model output before rendering any HTML."""

import re
from mail_source import CONTACT, SECRET, UNSAFE

AREAS = {"展览", "教育", "社区", "设施"}
INTERNAL = re.compile(
    r"休假|请假|组长|发件人|邮件|收件|已提交|未提交|待解析|待更新|待替换|提示词|占位|内部备注|AI 生成|服务器地址|密码|密钥|账号|[a-z]+://",
    re.I,
)


def require(condition):
    if not condition:
        raise ValueError("invalid")


def string(value, limit, minimum=1):
    require(
        type(value) is str and minimum <= len(value) <= limit and value == value.strip()
    )
    require(not re.search(r"[<>|&@\x00-\x1f\x7f\u2028\u2029\u202a-\u202e]", value))
    require(not any(pattern.search(value) for pattern in (SECRET, CONTACT, UNSAFE)))
    return value


def extract(result, text, expected=()):
    require(
        type(result) is dict
        and set(result) == {"review", "people", "reminder"}
        and result["review"] is False
    )
    require(type(result["people"]) is list and 1 <= len(result["people"]) <= 60)
    reminder = string(result["reminder"], 160, 0)
    require(not reminder or (reminder.startswith("下班前") and reminder in text))
    people = []
    statuses = {}
    for row in result["people"]:
        require(type(row) is dict and set(row) == {"name", "status", "tasks"})
        name = string(row["name"], 12, 2)
        status = row["status"]
        require(name not in statuses and status in ("今日计划", "进行中", "休假"))
        require(
            name == "组内任务"
            or (re.fullmatch(r"[\u3400-\u9fff·]{2,12}", name) and name in text)
        )
        tasks = row["tasks"]
        require(
            type(tasks) is list
            and len(tasks) <= 50
            and (not tasks) == (status == "休假")
        )
        if status == "休假":
            require(
                name != "组内任务"
                and re.search(
                    re.escape(name)
                    + r".{0,24}(?:休假|请假|调休|休息|年假|病假|事假|婚假|产假|陪产假|公休|休)",
                    text,
                )
            )
        entries = []
        for task in tasks:
            require(type(task) is dict and set(task) == {"label", "text"})
            label = string(task["label"], 24, 2)
            line = string(task["text"], 500, 2)
            require(
                line in text
                and label in line
                and line != reminder
                and line not in [x[1] for x in entries]
            )
            entries.append([label, line])
        people.append([name, *entries])
        statuses[name] = status
    # Fail closed if an explicit assignment heading for a known member disappeared.
    for name in expected:
        if re.search(
            r"(?m)^\s*(?:[\d一二三四五六七八九十]+[、.）) ]\s*)?"
            + re.escape(name)
            + r"(?:[：:\s]|$)",
            text,
        ):
            require(name in statuses)
    return people, statuses, reminder


def public_input(groups, known):
    names = set(known)
    for g in groups:
        names.update(row[0] for row in g[5])
    tasks = []
    for group, *_, people in groups:
        for person, *entries in people:
            for label, text in entries:
                for name in sorted(names, key=len, reverse=True):
                    text = text.replace(name, "同事")
                if not INTERNAL.search(text):
                    tasks.append({"id": len(tasks) + 1, "text": text, "group": group})
    return names, tasks


def overview(result, names, tasks):
    require(type(result) is dict and set(result) == {"projects"})
    items = result["projects"]
    require(type(items) is list and len(items) <= 10)
    projects, focus, used = [], [], set()
    for p in items:
        require(
            type(p) is dict and set(p) == {"title", "detail", "ids", "areas", "keyword"}
        )
        title = string(p["title"], 36, 2)
        detail = string(p["detail"], 160, 4)
        keyword = string(p["keyword"], 30, 2)
        require(keyword in title + detail and not INTERNAL.search(title + detail))
        require(not any(name in title + detail for name in names))
        ids, areas = p["ids"], p["areas"]
        require(type(areas) is list and set(areas) <= AREAS)
        require(
            type(ids) is list
            and ids
            and all(
                type(i) is int and 1 <= i <= len(tasks) and i not in used for i in ids
            )
        )
        require(len(set(ids)) == len(ids))
        used.update(ids)
        sources = [tasks[i - 1] for i in ids]
        require(any(keyword in t["text"] for t in sources))
        source = " ".join(t["text"] for t in sources)
        for token in re.findall(
            r"\d+(?:\.\d+)*%?|已上线|已完成|已发布|已交付|已通过", title + detail
        ):
            require(token in source)
        projects.append([title, detail, " ".join(areas)])
        teams = " · ".join(dict.fromkeys(t["group"] for t in sources))
        focus.append([title, detail, "相关小组", teams, keyword])
    return projects, focus[:3]
