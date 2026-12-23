"""Plan a release from the last successful production deployment, across pushes."""
import json
import os
import re
import subprocess
import sys


def command(*args):
    return subprocess.check_output(args)


def last_deployment():
    # The production job fails if master advances after approval. A stale,
    # failed or expired attempt must never become the next comparison point.
    repo = os.environ["GITHUB_REPOSITORY"]
    def get(path):
        return json.loads(command("gh", "api", f"repos/{repo}/deployments{path}"))

    for record in get("?environment=production&per_page=30"):
        statuses = get(f"/{record['id']}/statuses?per_page=1")
        if statuses and statuses[0]["state"] == "success":
            return record["sha"]
    return ""


def git(*args):
    return command("git", *args)


def outside_caddy(revision):
    # Only a change wholly inside the existing, top-level Caddy service
    # qualifies. Unknown layouts, anchors or aliases take the full path.
    data = git("show", f"{revision}:deploy/vps/compose.prod.yml")
    if b"&" in data or b"*" in data:
        return None
    parts = re.split(rb"(?ms)^  caddy:\n(?:^    [^\n]*\n|^\n)+", data)
    if len(parts) != 2 or not parts[1].startswith(b"volumes:"):
        return None
    return parts


def classify(base, target):
    if not re.fullmatch("[0-9a-f]{40}", base):
        return "full"
    try:
        git("merge-base", "--is-ancestor", base, target)
        paths = git("diff", "--no-renames", "--name-only", "-z", base, target)
        changes = set()
        for raw in paths.split(b"\0"):
            path = os.fsdecode(raw)
            if not path or path.startswith(("docs/", "evidence/", "goals/", ".agents/")):
                continue
            if path.startswith("player/"):
                if not path.startswith("player/e2e/") and path != "player/README.md":
                    changes.add("player")
            elif path.startswith("library/alembic/") or path == "library/alembic.ini":
                changes.add("schema")
            elif path.startswith("library/"):
                if not path.startswith("library/tests/") and path != "library/README.md":
                    changes.add("api")
            elif path == "deploy/vps/Caddyfile.prod":
                changes.add("caddy")
            elif path == "deploy/vps/compose.prod.yml":
                old = outside_caddy(base)
                if not old or old != outside_caddy(target):
                    return "full"
                changes.add("caddy")
            elif path.endswith(".md") or path.startswith((
                "deploy/vps/tests/", "node/", "stemsplit/", "deploy/runpod/",
            )):
                continue
            else:
                return "full"
        if "schema" in changes:
            changes.discard("api")
        return ",".join(k for k in ("schema", "api", "player", "caddy") if k in changes) or "none"
    except subprocess.CalledProcessError:
        return "full"


def outputs(base, target):
    scope = classify(base, target)
    parts = scope.split(",")
    return {"scope": scope, "base": base if scope != "full" else "unknown",
            "build_api": str(scope == "full" or parts[0] in ("schema", "api")).lower(),
            "build_player": str(scope == "full" or "player" in parts).lower()}


if __name__ == "__main__":
    target = sys.argv[1]
    if not re.fullmatch("[0-9a-f]{40}", target):
        sys.exit("Invalid release SHA")
    plan = outputs(last_deployment(), target)
    for key, value in plan.items():
        print(f"{key}={value}")
