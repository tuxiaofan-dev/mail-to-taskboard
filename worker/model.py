"""No default provider. Only use the explicitly configured HTTPS endpoint."""

import http.client
import json
import re
import ssl
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parent
PROMPTS = {
    name: (ROOT / "prompts" / file).read_text(encoding="utf-8")
    for name, file in [("提取日计划", "extract.txt"), ("汇总部门重点", "overview.txt")]
}


class Model:
    def __init__(self, config):
        self.timeout = config.get("timeoutSeconds", 120)
        self.model = config["model"]
        self.url = urlsplit(config["endpoint"])
        if self.url.path.rstrip("/").endswith("/v1"):
            self.url = self.url._replace(
                path=self.url.path.rstrip("/") + "/chat/completions"
            )
        self.key = config["key"]
        if (
            config.get("approved") is not True
            or self.url.scheme != "https"
            or not self.url.hostname
            or self.url.username is not None
            or self.url.query
            or self.url.fragment
            or not self.url.path.startswith("/")
            or not self.model.strip()
            or not re.fullmatch(r"[!-~]{6,1024}", self.key)
        ):
            raise ValueError("config")

    def __call__(self, stage, data):
        content = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
        payload = {
            "model": self.model,
            "stream": False,
            "messages": [
                {"role": "system", "content": PROMPTS[stage]},
                {"role": "user", "content": content},
            ],
        }
        connection = http.client.HTTPSConnection(
            self.url.hostname,
            self.url.port,
            timeout=self.timeout,
            context=ssl.create_default_context(),
        )
        try:
            connection.request(
                "POST",
                self.url.path,
                json.dumps(payload, ensure_ascii=False).encode(),
                {
                    "Authorization": "Bearer " + self.key,
                    "Content-Type": "application/json",
                },
            )
            response = connection.getresponse()
            if response.status != 200:
                raise RuntimeError("http-" + str(response.status))
            raw = response.read(524289)
            if len(raw) > 524288:
                raise ValueError("size")
            choice = json.loads(raw)["choices"][0]
            if choice.get("finish_reason") not in ("stop", None):
                raise ValueError("truncated")
            reply = choice["message"]["content"].strip()
            return json.loads(reply.removeprefix("```json").removesuffix("```").strip())
        finally:
            connection.close()
