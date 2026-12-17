import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
import app


class Configuration(unittest.TestCase):
    def test_demo_does_not_load_live_file(self):
        with patch.dict(os.environ, {"TASKBOARD_CONFIG": "/missing/disabled.json"}):
            self.assertEqual(app.config(True)["teams"][0]["group"], "策展组")
            with self.assertRaises(app.ConfigError):
                app.config(False)

    def test_secret_permissions(self):
        with tempfile.TemporaryDirectory() as tmp:
            file = Path(tmp) / "private"
            file.write_text("simulated")
            with patch.dict(
                os.environ, {"TASKBOARD_AI_KEY_FILE": str(file)}, clear=True
            ):
                file.chmod(0o644)
                with self.assertRaises(app.ConfigError):
                    app.secret("AI_KEY")
                file.chmod(0o600)
                self.assertEqual(app.secret("AI_KEY"), "simulated")
                os.environ["TASKBOARD_AI_KEY"] = "conflict"
                with self.assertRaises(app.ConfigError):
                    app.secret("AI_KEY")

    def test_reject_credentials_and_unsafe_paths(self):
        with tempfile.TemporaryDirectory() as tmp:
            cfgfile = Path(tmp) / "test.json"
            with patch.dict(os.environ, {"TASKBOARD_CONFIG": str(cfgfile)}):
                for key, value in [
                    ("ai", {"key": "invalid"}),
                    ("site", {"basePath": "/../"}),
                    ("site", {"name": "<a>"}),
                    ("mail", {"account": "missing address"}),
                ]:
                    cfg = app.config(True)
                    cfg[key].update(value)
                    cfgfile.write_text(json.dumps(cfg))
                    with self.assertRaises(app.ConfigError):
                        app.config(False)
                cfg = app.config(True)
                cfg["dataDir"] = str(app.DEMO)
                with self.assertRaises(app.ConfigError):
                    app.locations(cfg, False)

    def test_ai_requires_opt_in(self):
        with self.assertRaises(ValueError):
            app.model.Model(dict(app.config(True)["ai"], model="sample", key="invalid"))
