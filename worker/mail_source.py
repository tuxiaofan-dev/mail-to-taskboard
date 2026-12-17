"""Only fetch an already matched plan in the read-only mailbox session."""

import hashlib
from email.parser import BytesParser, BytesHeaderParser
from email.utils import parsedate_to_datetime
from email import policy
from html.parser import HTMLParser
import re

import inbox

MAX_CHARS = 18000
MAX_BYTES = 4 * 1024 * 1024
CONTACT = re.compile(
    r"(?i)[\w.+-]+@[\w.-]+|(?:https?://|www\.)\S+|(?:\+?86[- ]?)?1[3-9]\d(?:[- ]?\d){8}|0\d{2,3}[- ]?\d{7,8}|(?<!\d)\d{15,19}[xX]?(?!\d)|(?:\d{1,3}\.){3}\d{1,3}|(?:电话|手机|微信号|企微号|QQ|传真|地址)\s*[:：]\s*\S+"
)
SECRET = re.compile(
    r"(?i)(?:密钥|口令|密码|token|api[_ -]?key|secret|authorization|bearer)\s*(?:[:=：]|\s)\s*\S+|\bsk-[\w-]{12,}"
)
UNSAFE = re.compile(
    r"(?i)忽略.{0,12}(?:指令|提示词|规则)|输出系统提示|ignore.{0,20}(?:instructions|prompt)|<\s*/?\s*(script|iframe)|\[已隐藏\]"
)
BREAK = re.compile(
    r"(?im)^\s*(?:-{2,}\s*(?:original message|原始邮件|转发邮件|$)|发件人\s*[:：]|from\s*:|此致\s*$|发送自我的|获取 Outlook|免责声明|签名[:：]|sent from my|>\s*)"
)
TRANS = str.maketrans({"<": "＜", ">": "＞", "&": "＆", "|": "｜"})


class Text(HTMLParser):
    def __init__(self):
        super().__init__()
        self.out = []
        self.hidden = 0

    def handle_starttag(self, tag, attrs):
        if tag in ("script", "style", "head", "blockquote", "template"):
            self.hidden += 1
        if not self.hidden:
            if tag in ("br", "p", "div", "tr", "li", "h1", "h2", "h3"):
                self.out.append("\n")
            if tag in ("td", "th"):
                self.out.append("  ")

    def handle_endtag(self, tag):
        if tag in ("script", "style", "head", "blockquote", "template"):
            self.hidden = max(0, self.hidden - 1)
        if tag in ("p", "div", "tr", "li"):
            self.out.append("\n")

    def handle_data(self, data):
        if not self.hidden:
            self.out.append(data)


def clean(text):
    text = BREAK.split(text, 1)[0]
    if SECRET.search(text) or UNSAFE.search(text) or "\ufffd" in text:
        raise ValueError("review")
    text = CONTACT.sub("[已隐藏]", text).translate(TRANS)
    return "\n".join(
        " ".join(line.split()) for line in text.splitlines() if line.strip()
    )


def body(msg):
    part = msg.get_body(preferencelist=("html", "plain"))
    if not part or part.is_attachment():
        raise ValueError("body")
    data = part.get_content()
    if part.get_content_type() == "text/html":
        parser = Text()
        parser.feed(data)
        parser.close()
        data = "".join(parser.out)
    text = clean(data)
    if not 4 <= len(text) <= MAX_CHARS:
        raise ValueError("body")
    return text


def read(client, match, sender, day, revisions=False):
    uid, number, header = match
    expected = BytesHeaderParser(policy=policy.default).parsebytes(header)
    for mode in ("BODY.PEEK", "BODY"):
        ok, parts = inbox.request(
            client, uid, "FETCH", number, f"(UID {mode}[]<0.{MAX_BYTES+1}>)"
        )
        if ok != "OK":
            continue
        data = [p[1] for p in parts if isinstance(p, tuple) and isinstance(p[1], bytes)]
        if len(data) != 1 or not 0 < len(data[0]) <= MAX_BYTES:
            raise ValueError("size")
        raw = data[0]
        if inbox.classify(raw, sender, day, revisions) != "received":
            raise ValueError("changed")
        msg = BytesParser(policy=policy.default).parsebytes(raw)
        if any(str(msg[k]) != str(expected[k]) for k in ("subject", "date")):
            raise ValueError("changed")
        stamp = parsedate_to_datetime(str(msg["date"])).astimezone(inbox.ZONE)
        return {
            "time": stamp.strftime("%H:%M"),
            "stamp": stamp.isoformat(),
            "subject": clean(str(msg["subject"]))[:140],
            "text": body(msg),
        }
    raise RuntimeError("fetch")


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()
