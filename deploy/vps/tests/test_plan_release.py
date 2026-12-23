"""Exercise cumulative planning with local Git history and fake GitHub responses."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import plan_release as plan  # noqa: E402


class Plans(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.addCleanup(os.chdir, Path.cwd())
        os.chdir(temp.name)
        plan.git("init", "-q")
        self.compose = (ROOT / "compose.prod.yml").read_text()
        self.base = self.commit({"deploy/vps/compose.prod.yml": self.compose})

    def commit(self, changes):
        for file, text in changes.items():
            path = Path(file)
            path.parent.mkdir(parents=True, exist_ok=True)
            if text is None:
                path.unlink()
            else:
                path.write_text(text)
        plan.git("add", ".")
        plan.git("-c", "user.name=Fixture", "-c", "user.email=test@example.invalid",
                 "commit", "-qm", "fixture")
        return plan.git("rev-parse", "HEAD").decode().strip()

    def test_cumulative_and_deleted_paths(self):
        self.commit({"library/src/main.py": "backend"})
        target = self.commit({"player/src/App.tsx": "frontend", "docs/notes.md": "docs"})
        self.assertEqual(plan.classify(self.base, target), "api,player")
        removed = self.commit({"player/src/App.tsx": None, "docs/renamed.md": "frontend"})
        self.assertEqual(plan.classify(target, removed), "player")

    def test_selection(self):
        previous = self.base
        for path, scope, api, player in [
            ("library/src/server.py", "api", True, False),
            ("library/uv.lock", "api", True, False),
            ("library/Dockerfile.api", "api", True, False),
            ("library/alembic/versions/v.py", "schema", True, False),
            ("player/public/docs.md", "player", False, True),
            ("player/package-lock.json", "player", False, True),
            ("deploy/vps/Caddyfile.prod", "caddy", False, False),
            ("README.md", "none", False, False),
            ("docs/runbook", "none", False, False),
            ("node/src/node.py", "none", False, False),
            ("stemsplit/src/a.py", "none", False, False),
            ("deploy/vps/tests/test.sh", "none", False, False),
            ("deploy/vps/deploy-release.sh", "full", True, True),
            (".github/workflows/deploy-vps.yml", "full", True, True),
            ("unknown", "full", True, True),
        ]:
            with self.subTest(path=path):
                current = self.commit({path: "new"})
                result = plan.outputs(previous, current)
                self.assertEqual((result["scope"], result["build_api"], result["build_player"]),
                                 (scope, str(api).lower(), str(player).lower()))
                previous = current

    def test_compose(self):
        file = "deploy/vps/compose.prod.yml"
        new = self.compose.replace("caddy:2", "caddy:2.9")
        self.assertNotEqual(new, self.compose)
        self.assertEqual(plan.classify(self.base, self.commit({file: new})), "caddy")
        changed = self.commit({file: new.replace("postgres:16", "postgres:17")})
        self.assertEqual(plan.classify(self.base, changed), "full")

    def test_unknown_base(self):
        self.assertEqual(plan.classify("", self.base), "full")
        with patch.object(plan, "git", side_effect=subprocess.CalledProcessError(1, "git")):
            self.assertEqual(plan.classify(self.base, "f" * 40), "full")
        self.assertEqual(plan.classify(self.base, self.base), "none")

    def test_only_successful_deployments_count(self):
        replies = [[{"id": 1, "sha": "a"*40}, {"id": 2, "sha": self.base}],
                   [{"state": "failure"}], [{"state": "success"}]]
        with patch.dict(os.environ, GITHUB_REPOSITORY="example/test"), patch.object(
                plan, "command", side_effect=list(map(json.dumps, replies))):
            self.assertEqual(plan.last_deployment(), self.base)


if __name__ == "__main__":
    unittest.main()
