"""
Stage 0b: the Claude Code guard hook must block what CLAUDE.md forbids and
allow ordinary work. Runs in CI, so a regression in the guard fails a build
instead of silently weakening the backstop.
"""
from __future__ import annotations

import importlib.util
import json
import subprocess
import sys
from pathlib import Path

import pytest

GUARD = Path(__file__).resolve().parents[2] / ".claude" / "hooks" / "guard.py"
_spec = importlib.util.spec_from_file_location("claude_guard", GUARD)
assert _spec and _spec.loader
guard = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(guard)

BLOCKED = [
    # git writes are the user's (CLAUDE.md safety rule 5)
    "git add -A",
    "git add backend/app/config.py",
    "git commit -m 'feat: x'",
    "git commit --amend --no-edit",
    "git -C /tmp/repo commit -m x",
    "git push -u origin main",
    "git push --force origin main",
    "git push origin main",
    "git pull",
    "git rm -- 'backend/--targets'",
    "git mv backend/a.py backend/b.py",
    "git merge main",
    "git rebase main",
    "git cherry-pick abc123",
    "git revert HEAD",
    "git apply --index fix.patch",
    # git writes behind global options, history rewrites, ref deletion
    "git --no-pager commit -m x",
    "git -c user.name=x --no-pager commit -m x",
    "git --git-dir=/tmp/r/.git --work-tree /tmp/r add -A",
    "git -C '/tmp/my repo' push",
    "git -P -c 'a.b=c d' reset --hard",
    "git \\\n  commit -m x",
    "git filter-branch --all",
    "git --no-pager update-ref refs/heads/main HEAD~1",
    "git tag -d v1",
    "git tag --delete v1",
    # discarding uncommitted work
    "git reset --hard HEAD~1",
    "git clean -fdx",
    "git restore backend/app/main.py",
    "git checkout -- backend/app/main.py",
    # destructive database / docker operations
    "docker compose down -v",
    "docker-compose down --volumes",
    "docker compose -f docker-compose.prod.yml down -v",
    "docker volume rm name-generator_name_generator_pgdata",
    "pg_restore -d name_generator master.dump",
    'docker exec -i name_generator_db psql -U postgres -c "DROP TABLE senses;"',
    "docker exec -i name_generator_db psql -U postgres -c 'TRUNCATE word_search_events'",
    'docker exec -i name_generator_db psql -U postgres -c "DELETE FROM word_search_events;"',
    'docker exec -i name_generator_db psql -U postgres -c "VACUUM FULL senses;"',
    "cd backend && alembic downgrade -1",
    # remote access and production
    "ssh ubuntu@203.0.113.10",
    "rsync -avP slim.dump ubuntu@203.0.113.10:/data/",
    "bash deploy.sh",
    "deploy/deploy.sh deploy example-alias --base-url https://example.invalid",
    "cd deploy && ./deploy.sh status example-alias",
    "bash -x deploy/deploy.sh status a",
    "bash -c 'deploy/deploy.sh status a'",
    "cat deploy/deploy.sh | bash",
    "cat deploy/deploy.sh > /tmp/x.sh; bash /tmp/x.sh",
    "bash < deploy/deploy.sh",
    "S=deploy/deploy.sh; bash $S",
    "echo \"$(deploy/deploy.sh status a)\"",
    "bash <<'EOF'\ndeploy/deploy.sh status a\nEOF",
    "python3 - <<'EOF'\nimport subprocess\nsubprocess.run(['deploy/deploy.sh'])\nEOF",
    "deploy/deploy.sh status 'unclosed",
    "bash scripts/server-ops.sh deploy",
    "deploy/images.sh ship --alias example-alias",
    "bash deploy/images.sh ship --alias example-alias --replace-tag",
    "A=ship; deploy/images.sh $A",
    "caffeinate -is deploy/images.sh ship --alias a",
    "python3 deploy/smoke.py --base-url https://example.invalid --alias a",
    "python3 deploy/smoke.py --base-url https://example.invalid --al=a",
    "python3 deploy/load_probe.py --base-url https://example.invalid --alias a",
    "deploy/vector_parity.sh encode --image x:y --alias a --out f.json",
    # make: everything but the five local targets
    "make deploy",
    "make status",
    "make logs SERVICE=backend",
    "make rollback",
    "make recreate SERVICE=caddy",
    "make timing WORDS=a",
    "make pins",
    "make admin",
    "echo y | make pins",
    "bash scripts/server-ops.sh pins",
    "bash scripts/server-ops.sh pins --saved 1",
    "bash scripts/server-ops.sh admin",
    "make test deploy",
    "make -n deploy",
    "make -f other.mk",
    "make -C /tmp",
    "make -C /tmp test",
    "make --file=x test",
    "make --eval 'x:' test",
    "make $TARGET",
    "make test SHELL=/tmp/x",
    "make snapshot LABEL='$(shell id)'",
    "MAKEFILES=/tmp/x make test",
    "env MAKEFLAGS=-f/tmp/x make test",
    "cd /tmp; /usr/bin/make deploy",
    "gmake deploy",
    "make test && make deploy",
    "if true; then make deploy; fi",
    "bash -c 'make deploy'",
    "eval make deploy",
    "echo $(make deploy)",
    "echo \"$(make deploy)\"",
    "x=`make deploy`",
    "caffeinate -is make deploy",
    "echo deploy | xargs make",
    "sh <<EOF\nmake deploy\nEOF",
    "make deploy 'unclosed",
    "DATABASE_URL=postgresql+psycopg://app:pw@db.example.com:5432/x python x.py",
    "psql postgresql://prod.example.com/name_generator",
    # secret env files
    "cat backend/.env",
    "grep KEY frontend/.env.local",
    "cp .env.production /tmp/x",
]

ALLOWED = [
    "python -m pytest",
    "source backend/.venv/bin/activate && python -m pytest",
    "git status",
    "git status --short",
    "git diff",
    "git diff --staged",
    "git log --oneline -5",
    "git ls-files -- 'backend/--targets'",
    "git check-ignore -v .env.production.example",
    "git branch --show-current",
    "git merge-base main HEAD",
    "rm -- 'backend/--targets'",
    "cat backend/.env.example",
    "grep -rn truncate backend/app",
    "grep -rn 'DROP TABLE' backend/migrations",
    "python -c 'import os; print(os.environ.get(\"HOME\"))'",
    "docker compose up -d",
    "git --no-pager log --oneline -5",
    "git -C /tmp/repo --no-pager diff",
    "git tag",
    "git tag -l 'v*'",
    # reading or linting the guarded scripts
    "cat deploy/deploy.sh",
    "sed -n '1,40p' deploy/deploy.sh",
    "grep -n 'exit [0-9]' deploy/deploy.sh deploy/images.sh | head -20",
    "grep -n x deploy/deploy.sh 2>/dev/null; python -m pytest",
    "shellcheck -x deploy/deploy.sh scripts/server-ops.sh 2>&1 | tail -5",
    "cd deploy && bash -n deploy.sh && echo ok",
    "git diff -- deploy/deploy.sh",
    "git --no-pager log --oneline -- deploy/deploy.sh",
    "grep -n ship deploy/images.sh",
    "deploy/images.sh build --site-url https://example.invalid",
    "grep -n -- --alias deploy/smoke.py",
    "python3 deploy/smoke.py --base-url http://localhost:3000",
    "deploy/vector_parity.sh compare --image x:y a.json b.json",
    "cat > notes/x.md <<'EOF'\nDon't run deploy/deploy.sh; make deploy does it.\nEOF",
    # make: the local targets
    "make",
    "make help",
    "make dev",
    "make test",
    "make check 2>&1 | tail -20",
    "make -s test > /dev/null",
    "make -n test",
    "make snapshot LABEL=ticket-A_1.2",
    "cd /x/name-generator && make test; echo $?",
    "time make check",
    "bash -c 'make test'",
    # `make` as an ordinary word
    "grep -rn make README.md",
    "grep -n 'make deploy' Makefile",
    "which make",
    "command -v make",
    "brew install make",
    "cmake --version",
    "ls Makefile",
    "echo \"let's make deploy easy\"",
    "# make sure this works\npython -m pytest",
    "python3 - <<'EOF'\n# don't\nmake = 'x'\nmake_it(make)\nEOF",
    # unparseable, but nothing guarded is called
    "echo 'unclosed",
    "echo don't make a fuss",
    "docker compose down",
    "cd backend && alembic upgrade head",
    'docker exec -i name_generator_db psql -U postgres -d name_generator -c "SET lock_timeout = \'30s\'; SELECT count(*) FROM senses;"',
    'docker exec -i name_generator_db psql -U postgres -c "DELETE FROM word_search_events WHERE id = 1;"',
    "DATABASE_URL=postgresql+psycopg://postgres:postgres@localhost:5433/name_generator alembic current",
]


@pytest.mark.parametrize("command", BLOCKED)
def test_blocks(command):
    assert guard.check("Bash", {"command": command}) is not None, command


@pytest.mark.parametrize("command", ALLOWED)
def test_allows(command):
    assert guard.check("Bash", {"command": command}) is None, command


@pytest.mark.parametrize(("tool", "key", "path", "blocked"), [
    ("Read", "file_path", "/Users/x/name-generator/backend/.env", True),
    ("Read", "file_path", "/Users/x/name-generator/frontend/.env.local", True),
    ("Edit", "file_path", "/Users/x/name-generator/.env.production", True),
    ("Grep", "path", "backend/.env", True),
    ("Read", "file_path", "/Users/x/name-generator/backend/.env.example", False),
    ("Read", "file_path", "/Users/x/name-generator/.env.production.example", False),
    ("Read", "file_path", "/Users/x/name-generator/backend/app/config.py", False),
    ("Read", "file_path", "/Users/x/name-generator/deploy/deploy.sh", False),
])
def test_file_tools(tool, key, path, blocked):
    assert (guard.check(tool, {key: path}) is not None) is blocked


def test_commands_without_a_guarded_word_are_never_parsed(monkeypatch):
    """Other work must not depend on the scanner at all."""
    def parsed(text):
        raise AssertionError(f"parsed: {text}")
    monkeypatch.setattr(guard, "_pipelines", parsed)
    for command in ("python -m pytest", "echo 'unclosed", "cmake --version", "cat a | tee b",
                    "cd frontend && npm run build", "git diff > /tmp/x.patch"):
        assert guard.check("Bash", {"command": command}) is None, command


def _run(payload: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run([sys.executable, str(GUARD)], input=payload,
                          capture_output=True, text=True, timeout=10)


def test_protocol_block_exits_2_with_reason():
    out = _run(json.dumps({"tool_name": "Bash",
                           "tool_input": {"command": "docker compose down -v"}}))
    assert out.returncode == 2
    assert "BLOCKED" in out.stderr


def test_protocol_allow_exits_0():
    out = _run(json.dumps({"tool_name": "Bash",
                           "tool_input": {"command": "python -m pytest"}}))
    assert out.returncode == 0


def test_protocol_malformed_input_fails_closed():
    assert _run("not json").returncode == 2