"""Restore the source granularity for ordinary lists and named assignment blocks."""

import re
from validate import require

NUMBER = re.compile(r"^\s*\d{1,2}(?:[、)）]|[.．](?!\d))\s*")
PERSON = re.compile(r"^([\u3400-\u9fff·]{2,6})[：:]$")
TAIL = re.compile(r"\s*[（(]([\u3400-\u9fff·]{2,6})[)）]\s*$")


def align(result, text, known):
    if not isinstance(result, dict) or result.get("review") is not False:
        return result
    people = result["people"]
    names = set(known) | {p["name"] for p in people}
    rows = []
    owner = None
    notice = ""
    table = bool(re.search(r"姓名\s+项目\s+任务\s+进度", text))
    for line in text.splitlines():
        if "下班前" in line and re.search(r"归档|上传工作成果|更新.*日报", line):
            note = line[line.index("下班前") :]
            if len(note) <= 160 and "[已隐藏]" not in note:
                notice = note
            continue
        if table or line.startswith(("发自我的", "重要提醒", "姓名 ", "[已隐藏]")):
            continue
        heading = PERSON.fullmatch(line)
        if line in names or (heading and heading[1] in names):
            owner = line if line in names else heading[1]
            continue
        if heading:
            owner = None
            continue
        numbered = NUMBER.match(line)
        item = NUMBER.sub("", line).removesuffix("[已隐藏]").strip()
        tail = TAIL.search(item)
        if tail and tail[1] in names:
            rows.append((tail[1], item[: tail.start()].strip(), True))
        elif numbered or owner:
            rows.append((owner, item, bool(numbered)))
    if not result.get("reminder") and notice:
        result["reminder"] = notice
    covered = set()
    for person in people:
        name = person["name"]
        fixed = []
        seen = set()
        for task in person["tasks"]:
            line = task["text"].strip()
            require(len(line) >= 2 and line in text)
            candidates = [(i, r) for i, r in enumerate(rows) if line in r[1]]
            choices = [
                (i, r)
                for i, r in candidates
                if r[0] == name or (not r[0] and name == "组内任务")
            ]
            if candidates and not choices and all(r[0] for _, r in candidates):
                raise ValueError("owner")
            if len(choices) == 1:
                i, (owner, item, numbered) = choices[0]
                if numbered or (
                    len(item) <= 300 and "：" in item and not PERSON.fullmatch(item)
                ):
                    require("[已隐藏]" not in item)
                    line = item
                    covered.add(i)
                    if i in seen:
                        continue
                    seen.add(i)
            label = task["label"]
            if (
                not isinstance(label, str)
                or not 2 <= len(label) <= 24
                or label not in line
            ):
                label = line[:20].strip()
            fixed.append({"text": line, "label": label})
        person["tasks"] = fixed
    for i, (owner, item, numbered) in enumerate(rows):
        if (
            numbered
            and owner
            and len(item) >= 2
            and not re.match("预估|预计效果|效果预估|昨日|明日", item)
        ):
            require(i in covered)
    return result
