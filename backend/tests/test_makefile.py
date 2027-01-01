"""
Ticket A: the root Makefile and scripts/ (dev.sh, server-ops.sh, e2_timing.py,
create-working-snapshot.sh).

Every test runs `make` in a temp copy of the repo's Makefile, scripts/ and
deploy/lib.sh. deploy/images.sh and deploy/deploy.sh are stubs that log their
arguments (the real ones have their own tests), and every external binary is a
fake first on PATH (deploy_fakes.py), so nothing reaches a network, a server or
Docker. The real local.mk is never read.
"""
from __future__ import annotations

import http.server
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import threading
import time
import zipfile
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent))
import deploy_fakes  # noqa: E402

REPO = Path(__file__).resolve().parents[2]
SCRIPTS = sorted((REPO / "scripts").glob("*.sh"))
ALIAS = "example-alias"
SITE = "https://example.invalid"
SHA, OLD = "a" * 12 + "0" * 28, "b" * 40
TAG = SHA[:12]
CA = "/etc/ssl/cert.pem"
FAKES = ("ssh", "docker", "gh", "git", "ssh-add", "ssh-keygen", "caffeinate", "open", "python3", "npm",
         "uname", "nameleaf-compose", "netstat")

pytestmark = pytest.mark.skipif(shutil.which("make") is None, reason="make not installed")


class Repo:
    def __init__(self, tmp: Path):
        self.root = tmp / "repo"
        self.bin = tmp / "bin"
        self.log = tmp / "calls.log"
        for d in (self.root / "deploy", self.root / "backend/.venv/bin", self.root / "frontend", self.bin):
            d.mkdir(parents=True)
        shutil.copy(REPO / "Makefile", self.root)
        shutil.copytree(REPO / "scripts", self.root / "scripts")
        shutil.copy(REPO / "deploy/lib.sh", self.root / "deploy")
        for name in FAKES:
            launcher = deploy_fakes.make_launcher(self.bin, name)
            if name == "git":  # answered from rules, not by deploy_fakes' small git model
                launcher.write_text(launcher.read_text().replace(' git "$@"', ' xgit "$@"'))
        self.stub(self.bin / "caffeinate", 'shift\nexec "$@"')
        self.stub(self.bin / "python3")
        self.stub(self.bin / "npm")
        self.stub(self.root / "backend/.venv/bin/python")
        self.stub(self.root / "deploy/images.sh", 'exit "${IMAGES_RC:-0}"')
        self.stub(self.root / "deploy/deploy.sh", 'exit "${DEPLOY_RC:-0}"')
        (tmp / "key").write_text("not a real key\n")
        (self.root / "local.mk").write_text(f"SITE_URL = {SITE}\nALIAS = {ALIAS}\nSSH_KEY = ~/key\n")
        self.config: dict = {"alias": ALIAS, "rules": [], "images": {}}
        self.env = {
            "PATH": f"{self.bin}:/usr/bin:/bin", "HOME": str(tmp), "LC_ALL": "C",
            "FAKE_CONFIG": str(tmp / "config.json"), "FAKE_LOG": str(self.log),
            "FAKE_STATE": str(tmp / "state"), "FAKE_BIN": str(self.bin), "NAMELEAF_POLL_SECONDS": "0",
        }

    def stub(self, path: Path, body: str = "") -> None:
        path.write_text(f'#!/bin/bash\necho "{path.name} $* [ssl=$SSL_CERT_FILE site=$SITE_URL]" >> "$FAKE_LOG"\n{body}\n')
        path.chmod(0o755)

    def rule(self, cmd: str, match: str = "", **kw) -> None:
        self.config["rules"].append({"cmd": cmd, "match": match, **kw})

    def git(self, origin: str = SHA, branch: str = "main", porcelain: str = "", ancestor: bool = True) -> None:
        self.rule("xgit", "^rev-parse --abbrev-ref HEAD", stdout=branch + "\n")
        self.rule("xgit", "^rev-parse --short=12 HEAD", stdout=TAG + "\n")
        self.rule("xgit", "^rev-parse HEAD", stdout=SHA + "\n")
        self.rule("xgit", "^status --porcelain", stdout=porcelain)
        self.rule("xgit", "^ls-remote", stdout=f"{origin}\trefs/heads/main\n")
        self.rule("xgit", "^merge-base", rc=0 if ancestor else 1)

    def ready(self, **git) -> None:
        """Everything in place for a deploy: pushed, CI green, key loaded."""
        self.git(**git)
        self.rule("gh", "^run list --commit " + SHA, stdout="completed success\ncompleted success\n")
        self.key_loaded()

    def key_loaded(self) -> None:
        self.rule("ssh-keygen", stdout="256 SHA256:abc me (ED25519)\n")
        self.rule("ssh-add", "^-l", stdout="256 SHA256:abc me (ED25519)\n")

    def write_config(self) -> None:
        Path(self.env["FAKE_CONFIG"]).write_text(json.dumps(self.config))

    def make(self, *args: str, stdin: str = "", **env: str) -> subprocess.CompletedProcess[str]:
        self.write_config()
        return subprocess.run(["make", *args], cwd=self.root, env={**self.env, **env}, input=stdin,
                              capture_output=True, text=True, timeout=60)

    def calls(self, *names: str) -> list[str]:
        lines = self.log.read_text().splitlines() if self.log.exists() else []
        return [c for c in lines if not names or c.split()[0] in names]


@pytest.fixture
def r(tmp_path):
    repo = Repo(tmp_path.resolve())
    for name in FAKES:  # never the real binary
        out = subprocess.run(["bash", "-c", f"command -v {name}"], env=repo.env, capture_output=True, text=True)
        assert out.stdout.strip() == str(repo.bin / name)
    return repo


# --- static --------------------------------------------------------------------------

@pytest.mark.parametrize("script", SCRIPTS, ids=lambda p: p.name)
def test_bash_syntax(script):
    out = subprocess.run(["bash", "-n", str(script)], capture_output=True, text=True)
    assert out.returncode == 0, out.stderr


@pytest.mark.skipif(shutil.which("shellcheck") is None, reason="shellcheck not installed")
@pytest.mark.parametrize("script", SCRIPTS, ids=lambda p: p.name)
def test_shellcheck(script):
    out = subprocess.run(["shellcheck", "-x", str(script)], cwd=REPO, capture_output=True, text=True)
    assert out.returncode == 0, out.stdout


def test_nothing_deletes_restores_or_publishes_data():
    bad = re.compile(r"\brm\b|\bdown\b|\bvolume\b|\bprune\b|pg_restore|\bdropdb\b|\bdrop\b|\btruncate\b|"
                     r"\bdelete\b|restore|publish|bootstrap|--replace-tag", re.I)
    for path in (REPO / "Makefile", *(REPO / "scripts" / n for n in ("lib.sh", "dev.sh", "server-ops.sh"))):
        for line in path.read_text().splitlines():
            if not line.lstrip().startswith("#"):
                assert not bad.search(line), (path.name, line)


def test_local_mk_is_ignored_and_the_example_has_only_placeholders():
    assert "/local.mk" in (REPO / ".gitignore").read_text().splitlines()
    text = (REPO / "local.mk.example").read_text()
    assert "example.invalid" in text and "nameleaf" not in text.replace("(user nameleaf,", "")


# --- local targets ---------------------------------------------------------------------

def test_help_is_the_default_and_lists_every_target_once(r):
    out = r.make()
    assert out.returncode == 0, out.stderr
    listed = [line.split()[0] for line in out.stdout.splitlines()]
    phony = re.search(r"^\.PHONY: (.*)$", (REPO / "Makefile").read_text(), re.M)
    servers = re.search(r"^SERVER_TARGETS := (.*)$", (REPO / "Makefile").read_text(), re.M)
    assert phony and servers
    assert sorted(listed) == sorted(phony[1].replace("$(SERVER_TARGETS)", servers[1]).split())
    assert r.calls() == []


@pytest.mark.parametrize("env", [{}, {"SITE_URL": "https://leak.invalid"}])
def test_check_runs_tests_lint_and_build_without_the_server_site_url(r, env):
    out = r.make("check", **env)
    assert out.returncode == 0, out.stderr
    assert r.calls() == ["python -m pytest [ssl= site=]", "npm run lint [ssl= site=]", "npm run build [ssl= site=]"]


def test_check_stops_at_the_first_failure(r):
    r.stub(r.root / "backend/.venv/bin/python", "exit 1")
    assert r.make("check").returncode != 0
    assert r.calls("npm") == []


@pytest.mark.skipif(shutil.which("zip") is None or shutil.which("unzip") is None, reason="zip/unzip not installed")
def test_snapshot(r):
    r.rule("uname", stdout="Darwin\n")
    r.rule("xgit", "rev-parse --show-toplevel", stdout=f"{r.root}\n")
    r.rule("xgit", "log -20", stdout="abc1234 2026-01-01 a commit\n")
    r.rule("open", rc=1)  # a failed reveal must not fail the snapshot
    (r.root / "notes").mkdir()
    (r.root / "notes/plan.md").write_text("plan\n")
    out = r.make("snapshot", "LABEL=t1")
    assert out.returncode == 0, out.stdout + out.stderr
    zip_path = r.root.parent / "repo_t1.zip"
    assert re.search(rf"Created: {zip_path} \(\s*\S+\)", out.stdout)
    assert r.calls("open") == [f"open -R {zip_path}"]
    with zipfile.ZipFile(zip_path) as z:
        assert "repo/notes/plan.md" in z.namelist()
        assert "repo/local.mk" not in z.namelist()
        info = z.read("SNAPSHOT_INFO.txt").decode()
    assert "== last 20 commits ==\nabc1234 2026-01-01 a commit" in info
    assert r.make("snapshot", "LABEL=t1").returncode != 0, "must not overwrite"
    assert r.make("snapshot", "LABEL=../x").returncode != 0


SERVER_STUB = 'sleep 300 &\necho "$$ $!" > "$PIDS/{name}.tmp"\nmv "$PIDS/{name}.tmp" "$PIDS/{name}"\nwait'


def alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    return True


def pids(tmp: Path, name: str) -> list[int]:
    deadline = time.time() + 20
    while not (tmp / name).exists():
        assert time.time() < deadline, f"{name} never started"
        time.sleep(0.05)
    return [int(p) for p in (tmp / name).read_text().split()]


def gone(all_pids: list[int]) -> bool:
    deadline = time.time() + 15
    while any(alive(p) for p in all_pids) and time.time() < deadline:
        time.sleep(0.05)
    return not any(alive(p) for p in all_pids)


@pytest.mark.parametrize("ctrl_c", [True, False], ids=["ctrl-c", "web-dies"])
def test_dev_stops_both_servers_and_their_children(r, tmp_path, ctrl_c):
    r.stub(r.bin / "docker")
    r.stub(r.root / "backend/.venv/bin/uvicorn", SERVER_STUB.format(name="api"))
    r.stub(r.bin / "npm", SERVER_STUB.format(name="web"))
    r.write_config()
    out_file = tmp_path / "dev.out"
    with out_file.open("w") as fh:
        p = subprocess.Popen(["make", "dev"], cwd=r.root, env={**r.env, "PIDS": str(tmp_path)},
                             stdout=fh, stderr=subprocess.STDOUT, start_new_session=True)
    api, web = pids(tmp_path, "api"), pids(tmp_path, "web")
    if ctrl_c:
        os.killpg(p.pid, signal.SIGINT)  # what a terminal's Ctrl-C does
    else:
        os.kill(web[0], signal.SIGKILL)
    p.wait(timeout=30)
    assert gone(api + web), out_file.read_text()
    assert "API and web stopped" in out_file.read_text()
    assert ("stopped by itself" in out_file.read_text()) is not ctrl_c
    docker = [c.split(" [")[0] for c in r.calls("docker")]
    assert docker == ["docker info", "docker compose -f docker-compose.yml up -d db",
                      "docker compose -f docker-compose.yml exec -T db pg_isready -q -U postgres"]


# --- settings ----------------------------------------------------------------------------

@pytest.mark.parametrize("target", ["deploy", "status", "logs", "rollback", "recreate", "timing", "pins",
                                    "admin"])
def test_missing_settings_are_a_clear_error(r, target):
    (r.root / "local.mk").unlink()
    out = r.make(target, "SERVICE=backend", "WORDS=a", stdin="y\n")
    assert out.returncode != 0
    assert "local.mk.example" in out.stderr
    assert r.calls() == []


@pytest.mark.parametrize("line", ["SITE_URL = https://localhost", "SITE_URL = http://example.invalid",
                                  "ALIAS = user@example.invalid", "SSH_KEY = ~/missing"])
def test_bad_settings_are_refused(r, line):
    r.ready()
    with (r.root / "local.mk").open("a") as fh:
        fh.write(line + "\n")
    out = r.make("deploy", stdin="y\n")
    assert out.returncode != 0
    assert "ERROR" in out.stderr
    assert r.calls("ssh", "images.sh", "deploy.sh") == []


# --- deploy ----------------------------------------------------------------------------------

BUILD = f"images.sh build --site-url {SITE} [ssl={CA} site={SITE}]"
SHIP = f"images.sh ship --alias {ALIAS} --tag {TAG} [ssl={CA} site={SITE}]"
DEPLOY = f"deploy.sh deploy {ALIAS} --base-url {SITE} --site-url {SITE} [ssl={CA} site={SITE}]"


def steps(r: Repo) -> list[str]:
    return r.calls("images.sh", "deploy.sh")


def test_deploy_runs_every_step_in_order(r):
    r.ready()
    out = r.make("deploy")
    assert out.returncode == 0, out.stdout + out.stderr
    assert steps(r) == [BUILD, SHIP, DEPLOY]
    calls = r.calls()
    order = [next(i for i, c in enumerate(calls) if c.startswith(s)) for s in (
        "xgit status --porcelain", "xgit ls-remote", "docker info", "ssh-add -l", "images.sh build",
        "caffeinate -is deploy/images.sh ship", "gh run list", "caffeinate -is deploy/deploy.sh deploy")]
    assert order == sorted(order), calls
    assert not [c for c in calls if c.startswith(("xgit push", "open", "ssh-add --apple"))]


@pytest.mark.parametrize("git,why", [
    ({"porcelain": " M x\n"}, "dirty"),
    ({"branch": "feature"}, "not on main"),
    ({"origin": OLD, "ancestor": False}, "pull first"),
])
def test_deploy_refuses_git_state(r, git, why):
    r.ready(**git)
    out = r.make("deploy", stdin="y\n")
    assert "Error 2" in out.stderr and why in out.stderr
    assert steps(r) == [] and not [c for c in r.calls() if c.startswith("xgit push")]


@pytest.mark.parametrize("answer,pushed", [("y\n", True), ("n\n", False), ("", False)])
def test_deploy_asks_before_pushing(r, answer, pushed):
    r.ready(origin=OLD)
    out = r.make("deploy", stdin=answer)
    assert ("xgit push origin main" in r.calls()) is pushed
    assert (steps(r) == [BUILD, SHIP, DEPLOY]) is pushed
    assert (out.returncode == 0) is pushed


def test_deploy_opens_docker_and_loads_the_key_when_needed(r):
    r.rule("docker", "^info", rc=1, unless_flag="docker-up")
    r.rule("open", "^-a Docker", set_flag="docker-up")
    r.rule("ssh-keygen", stdout="256 SHA256:abc me (ED25519)\n")
    r.rule("ssh-add", "^-l", stdout="The agent has no identities.\n", rc=1)
    r.ready()
    out = r.make("deploy")
    assert out.returncode == 0, out.stderr
    assert "open -a Docker" in r.calls()
    assert f"ssh-add --apple-use-keychain {r.root.parent}/key" in r.calls()


def test_deploy_waits_for_pending_ci(r):
    r.rule("gh", stdout="", set_flag="one", unless_flag="one")
    r.rule("gh", stdout="completed success\nin_progress \n", set_flag="two", unless_flag="two")
    r.ready()
    out = r.make("deploy")
    assert out.returncode == 0, out.stderr
    assert len(r.calls("gh")) == 3
    assert steps(r) == [BUILD, SHIP, DEPLOY]


@pytest.mark.parametrize("rule,why", [
    ({"stdout": "completed failure\nin_progress \n"}, "CI failed"),
    ({"stdout": "completed success\ncompleted cancelled\n"}, "CI failed"),
    ({"stdout": ""}, "no CI run"),
    ({"rc": 1}, "gh run list"),
])
def test_deploy_stops_on_bad_ci(r, rule, why):
    r.rule("gh", **rule)
    r.ready()
    out = r.make("deploy")
    assert "Error 2" in out.stderr and why in out.stderr
    assert steps(r) == [BUILD, SHIP]  # uploaded, never activated


def test_rerun_skips_the_build_only_for_the_same_commit_and_site(r):
    r.ready()
    r.config["images"] = {f"nameleaf-backend:{TAG}": {"id": "b"},
                          f"nameleaf-frontend:{TAG}": {"id": "f", "site_url": SITE}}
    assert r.make("deploy").returncode == 0
    assert steps(r) == [SHIP, DEPLOY]
    r.log.unlink()
    r.config["images"][f"nameleaf-frontend:{TAG}"]["site_url"] = "https://other.invalid"
    assert r.make("deploy").returncode == 0
    assert steps(r) == [BUILD, SHIP, DEPLOY]


def test_a_failed_build_or_ship_exits_2_and_stops(r):
    r.ready()
    out = r.make("deploy", IMAGES_RC="1")
    assert "Error 2" in out.stderr
    assert steps(r) == [BUILD]
    r.config["images"] = {f"nameleaf-backend:{TAG}": {"id": "b"},
                          f"nameleaf-frontend:{TAG}": {"id": "f", "site_url": SITE}}
    r.log.unlink()
    out = r.make("deploy", IMAGES_RC="1")
    assert "Error 2" in out.stderr and "Re-run" in out.stderr
    assert steps(r) == [SHIP]


@pytest.mark.parametrize("code", ["1", "2", "3"])
@pytest.mark.parametrize("target", ["deploy", "rollback"])
def test_deploy_exit_codes_pass_through(r, target, code):
    r.ready()
    out = r.make(target, stdin="y\n", DEPLOY_RC=code)
    # Make's own exit code is always 2; the script's is in the message.
    assert re.search(rf"\[(?:Makefile:\d+: )?{target}\] Error {code}\b", out.stderr), out.stderr
    assert f"exit code {code}" in out.stderr
    direct = subprocess.run(["bash", "scripts/server-ops.sh", target], cwd=r.root, input="y\n", text=True,
                            capture_output=True, env={**r.env, "DEPLOY_RC": code, "SITE_URL": SITE,
                                                      "ALIAS": ALIAS, "SSH_KEY": "~/key"})
    assert direct.returncode == int(code)


# --- the other server targets ------------------------------------------------------------------

@pytest.mark.parametrize("answer,runs", [("y\n", True), ("n\n", False), ("", False)])
def test_rollback_asks_first(r, answer, runs):
    r.key_loaded()
    r.make("rollback", stdin=answer)
    expected = [f"deploy.sh rollback {ALIAS} --base-url {SITE} [ssl={CA} site={SITE}]"] if runs else []
    assert steps(r) == expected


@pytest.mark.parametrize("args", [("status",), ("logs",), ("recreate", "SERVICE=caddy"), ("rollback",)])
def test_every_ssh_target_loads_the_key_first(r, args):
    r.rule("ssh-keygen", stdout="256 SHA256:abc me (ED25519)\n")
    out = r.make(*args, stdin="y\n")
    assert out.returncode == 0, out.stderr
    calls = r.calls()
    added = calls.index(f"ssh-add --apple-use-keychain {r.root.parent}/key")
    assert added < next(i for i, c in enumerate(calls) if c.startswith(("ssh ", "deploy.sh")))


@pytest.mark.parametrize("args,service", [((), "backend"), (("SERVICE=caddy",), "caddy")])
def test_logs(r, args, service):
    r.key_loaded()
    assert r.make("logs", *args).returncode == 0
    assert r.calls("nameleaf-compose") == [f"nameleaf-compose logs --tail 200 --follow {service}"]


@pytest.mark.parametrize("service", ["caddy", "backend", "frontend"])
def test_recreate(r, service):
    r.key_loaded()
    assert r.make("recreate", f"SERVICE={service}").returncode == 0
    assert r.calls("nameleaf-compose") == [
        f"nameleaf-compose up -d --no-deps --no-build --pull never {service}"]


@pytest.mark.parametrize("target,service", [("recreate", "db"), ("recreate", ""), ("recreate", "caddy db"),
                                            ("logs", "x; id")])
def test_bad_services_are_refused(r, target, service):
    r.key_loaded()
    assert r.make(target, f"SERVICE={service}").returncode != 0
    assert r.calls("ssh") == []


def test_timing_passes_the_site_and_ca_bundle(r):
    out = r.make("timing", "WORDS=a,b", "WIDTH=2")
    assert out.returncode == 0, out.stderr
    assert r.calls() == [f"python3 scripts/e2_timing.py --base-url {SITE} --words a,b --width 2 --depth 1 "
                         f"[ssl={CA} site={SITE}]"]
    assert "WORDS is required" in r.make("timing").stderr


# --- pins ------------------------------------------------------------------------------------------

def pin(sense: int, rank: int, word: str = "brave", md5: str = "ab" * 16) -> str:
    return f"{sense}\t{rank}\t{md5}\t{word}\tMeaning {sense}.\n"


# Stands in for the server's pins.sh: `live` is its database.
PINS_STUB = """#!/bin/bash
echo "pins.sh $*" >> "$FAKE_LOG"
cd "$(dirname "$0")"
case "$1" in
    list) cat live ;;
    apply)
        cat > applied
        [ ! -e refuse ] || { echo "ERROR:  in the live database, sense 7 does not exist" >&2; exit 4; }
        [ -e stuck ] || sed "s/$/\tw\td/" applied > live ;;
esac
"""


def test_both_sides_read_pins_with_the_same_query():
    """A different md5 or shortening would make every pin look changed."""
    ops, server = ((REPO / f).read_text() for f in ("scripts/server-ops.sh", "deploy/server/pins.sh"))
    query = re.compile(r"SELECT concat_ws.*?ORDER BY o\.sense_id", re.S)
    mac = query.search(ops)[0].replace("\\\\", "\\")  # as bash reads it
    assert mac.split() == query.search(server)[0].split()


class Pins:
    def __init__(self, r: Repo, mac: str, live: str, installed: bool = True):
        self.r = r
        self.dir = r.root.parent / "srv/repo/deploy/server"
        self.dir.mkdir(parents=True)
        r.env["NAMELEAF_SRV"] = str(r.root.parent / "srv")
        r.key_loaded()
        r.rule("docker", "name_generator_db psql", stdout=mac)
        (self.dir / "live").write_text(live)
        if installed:
            (self.dir / "pins.sh").write_text(PINS_STUB)
            (self.dir / "pins.sh").chmod(0o755)

    def applied(self) -> str | None:
        f = self.dir / "applied"
        return f.read_text() if f.exists() else None

    def saved(self, sense: object, **env: str) -> subprocess.CompletedProcess[str]:
        """What the admin page runs."""
        self.r.write_config()
        return subprocess.run(["bash", "scripts/server-ops.sh", "pins", "--saved", str(sense)], cwd=self.r.root,
                              env={**self.r.env, "ALIAS": ALIAS, "SSH_KEY": "~/key", **env},
                              stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=60)


def wire(*lines: str) -> str:
    return "".join("\t".join(ln.split("\t")[:3]) + "\n" for ln in lines)


def test_pins_adds_changes_and_removes_after_a_preview(r):
    mac = [pin(1, 1), pin(2, 3, "light"), pin(5, 1, "same")]
    p = Pins(r, "".join(mac), pin(2, 1, "light") + pin(5, 1, "same") + pin(9, 2, "gone"))
    out = r.make("pins", stdin="y\n")
    assert out.returncode == 0, out.stdout + out.stderr
    assert "add     brave (rank 1, sense 1): Meaning 1." in out.stdout
    assert "change  light (rank 1 -> 3, sense 2): Meaning 2." in out.stdout
    assert "remove  gone (was rank 2, sense 9): Meaning 9." in out.stdout
    assert "sense 5" not in out.stdout
    assert p.applied() == wire(*mac)
    assert r.calls("pins.sh") == ["pins.sh list", "pins.sh apply --count 3", "pins.sh list"]
    [read] = [c for c in r.calls("docker") if "psql" in c]
    assert "default_transaction_read_only=on" in read


@pytest.mark.parametrize("answer", ["n\n", "", "\n"])
def test_pins_sends_nothing_without_a_yes(r, answer):
    p = Pins(r, pin(1, 1), "")
    out = r.make("pins", stdin=answer)
    assert out.returncode == 0 and "Nothing was sent" in out.stdout
    assert p.applied() is None


def test_pins_without_differences_asks_nothing(r):
    p = Pins(r, pin(1, 1), pin(1, 1))
    out = r.make("pins", stdin="y\n")
    assert out.returncode == 0 and "Nothing to send" in out.stdout and "[y/N]" not in out.stdout
    assert p.applied() is None


def test_pins_can_remove_the_last_pin(r):
    p = Pins(r, "", pin(1, 1))
    out = r.make("pins", stdin="y\n")
    assert out.returncode == 0, out.stderr
    assert p.applied() == "" and "pins.sh apply --count 0" in r.calls()


@pytest.mark.parametrize("rule", [{"rc": 1}, {"stdout": "WARNING: something\n"}, {"stdout": "1\t0\tzz\tw\td\n"}])
def test_pins_stops_if_the_macs_pins_cannot_be_read(r, rule):
    """A failed read must never look like "no pins"."""
    r.rule("docker", "name_generator_db psql", **rule)
    p = Pins(r, "", pin(1, 1))
    out = r.make("pins", stdin="y\n")
    assert out.returncode != 0 and "could not" in out.stderr + out.stdout
    assert p.applied() is None


def test_pins_says_deploy_first(r):
    Pins(r, pin(1, 1), "", installed=False)
    out = r.make("pins", stdin="y\n")
    assert out.returncode != 0 and "deploy first" in out.stderr


def test_pins_unreachable_server_is_not_called_undeployed(r):
    p = Pins(r, pin(1, 1), "")
    r.config["ssh_unreachable"] = True
    out = r.make("pins", stdin="y\n")
    assert out.returncode != 0
    assert "cannot reach" in out.stderr and "deploy first" not in out.stderr
    assert p.applied() is None


@pytest.mark.parametrize("flag,why", [("refuse", "sense 7 does not exist"), ("stuck", "still differ")])
def test_pins_reports_a_refusal_or_a_failed_read_back(r, flag, why):
    p = Pins(r, pin(1, 1), "")
    (p.dir / flag).touch()
    out = r.make("pins", stdin="y\n")
    assert out.returncode != 0 and why in out.stderr
    assert "Done" not in out.stdout


@pytest.mark.parametrize("mac,live", [(pin(1, 1), ""), (pin(1, 2), pin(1, 1)), ("", pin(1, 1))],
                         ids=["pinned", "changed", "unpinned"])
def test_saved_pin_is_sent_without_asking_when_it_is_the_only_difference(r, mac, live):
    p = Pins(r, mac + pin(5, 1), live + pin(5, 1))
    out = p.saved(1)
    assert out.returncode == 0, out.stderr
    assert "[y/N]" not in out.stdout
    assert p.applied() == wire(*(mac + pin(5, 1)).splitlines())


def test_saved_pin_already_live_sends_nothing(r):
    p = Pins(r, pin(1, 1), pin(1, 1))
    assert p.saved(1).returncode == 0
    assert p.applied() is None


def test_saved_pin_with_other_differences_waits_for_the_same_ones_to_be_confirmed(r):
    p = Pins(r, pin(1, 1) + pin(2, 1, "light"), "")
    out = p.saved(1)
    assert out.returncode == 10 and p.applied() is None
    assert "sense 1" in out.stdout and "sense 2" in out.stdout
    seen = re.search(r"^fingerprint ([0-9a-f]{64})$", out.stdout, re.M)[1]
    assert p.saved(3).returncode == 10  # a saved id that isn't among them changes nothing

    (p.dir / "live").write_text(pin(9, 4, "new"))  # the differences change meanwhile
    out = p.saved(1, PINS_CONFIRMED=seen)
    assert out.returncode == 10 and p.applied() is None and "sense 9" in out.stdout
    seen = re.search(r"^fingerprint ([0-9a-f]{64})$", out.stdout, re.M)[1]
    assert p.saved(1, PINS_CONFIRMED=seen).returncode == 0
    assert p.applied() == wire(pin(1, 1), pin(2, 1))


def test_saved_pin_never_waits_for_a_passphrase_or_docker(r):
    r.rule("ssh-add", "^-l", stdout="The agent has no identities.\n", rc=1)
    r.rule("ssh-add", "^--apple-use-keychain", rc=1)
    p = Pins(r, pin(1, 1), "")
    out = p.saved(1)
    assert out.returncode == 11 and "passphrase" in out.stderr
    assert r.calls("ssh", "open") == []


@pytest.mark.parametrize("sense", ["", "x", "1; id", "-1", "0", "1 2"])
def test_saved_takes_only_a_sense_id(r, sense):
    p = Pins(r, pin(1, 1), "")
    assert p.saved(sense).returncode == 2
    assert r.calls() == []


# --- admin -----------------------------------------------------------------------------------------

@pytest.mark.parametrize("key_ok", [True, False])
def test_admin_opens_the_page_on_this_mac_only_with_sending_on(r, key_ok):
    r.stub(r.bin / "docker")
    r.stub(r.root / "backend/.venv/bin/streamlit",
           'echo "page send=$NAMELEAF_SEND_PINS alias=$ALIAS key=$SSH_KEY in=${PWD##*/}" >> "$FAKE_LOG"')
    if not key_ok:
        r.rule("ssh-add", rc=1)
    r.rule("ssh-keygen", stdout="256 SHA256:abc me (ED25519)\n")
    out = r.make("admin")
    assert out.returncode == 0, out.stderr
    assert r.calls("streamlit") == [
        "streamlit run app/review_ui/sense_admin_app.py --server.address 127.0.0.1 --server.port 8501 "
        "[ssl= site=]"]
    assert r.calls("page") == [f"page send=1 alias={ALIAS} key={r.root.parent}/key in=backend"]
    assert ("won't be sent" in out.stderr) is not key_ok
    docker = [c.split(" [")[0] for c in r.calls("docker")]
    assert "docker compose -f docker-compose.yml up -d db" in docker
    assert r.calls("ssh") == []


def netstat_line(local: str, state: str = "LISTEN") -> str:
    return f"tcp4       0      0  {local}         *.*                    {state}     \n"


@pytest.mark.parametrize("local", ["127.0.0.1.8501", "*.8501", "::1.8501", "192.0.2.7.8501"])
def test_admin_stops_if_the_port_is_taken_on_any_address(r, local):
    r.key_loaded()
    r.stub(r.root / "backend/.venv/bin/streamlit")
    r.rule("netstat", stdout=netstat_line("*.3000") + netstat_line(local))
    out = r.make("admin")
    assert out.returncode != 0
    assert "port 8501 is already in use" in out.stderr and f"  {local}\n" in out.stderr
    assert "lsof -nP -iTCP:8501 -sTCP:LISTEN" in out.stderr and "kill <the PID" in out.stderr
    assert [c.split()[0] for c in r.calls()] == ["netstat"]  # nothing started, nothing stopped


def test_admin_ignores_other_ports_and_closed_connections(r):
    r.key_loaded()
    r.stub(r.bin / "docker")
    r.stub(r.root / "backend/.venv/bin/streamlit")
    r.rule("netstat", stdout=netstat_line("*.18501") + netstat_line("127.0.0.1.85010")
           + netstat_line("127.0.0.1.8501", "TIME_WAIT"))
    out = r.make("admin")
    assert out.returncode == 0, out.stderr
    assert len(r.calls("streamlit")) == 1


def test_admin_stops_if_the_port_cannot_be_checked(r):
    r.rule("netstat", rc=1)
    out = r.make("admin")
    assert out.returncode != 0 and "could not check" in out.stderr
    assert r.calls("docker") == []


def test_only_make_admin_turns_sending_on():
    """NAMELEAF_SEND_PINS=1 is set in one place, the script Claude can't run."""
    hits = [p.name for p in (*SCRIPTS, REPO / "Makefile", *(REPO / "deploy").rglob("*.sh"),
                             *(REPO / "backend/app").rglob("*.py"))
            if re.search(r"^[^#]*export.*NAMELEAF_SEND_PINS=1", p.read_text(), re.M)]
    assert hits == ["server-ops.sh"]


# --- e2_timing.py ---------------------------------------------------------------------------------

def test_timing_script_verifies_tls_and_has_no_default_host():
    text = (REPO / "scripts/e2_timing.py").read_text()
    assert "unverified" not in text and "context=" not in text and "nameleaf.app" not in text
    out = subprocess.run([sys.executable, "scripts/e2_timing.py"], cwd=REPO, capture_output=True, text=True)
    assert out.returncode == 2 and "--base-url" in out.stderr


@pytest.mark.parametrize("header", ["hit", None])
def test_timing_script_prints_the_cache_header(header):
    no_count = []

    class Handler(http.server.BaseHTTPRequestHandler):
        def reply(self, payload):
            body = json.dumps(payload).encode()
            self.send_response(200)
            self.send_header("Content-Length", str(len(body)))
            if header and self.command == "POST":
                self.send_header("X-Result-Cache", header)
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            self.reply([{"code": "en"}] if "languages" in self.path else {"options": [{"senseId": 7}]})

        def do_POST(self):
            self.rfile.read(int(self.headers["Content-Length"]))
            no_count.append(self.headers.get("X-NameLeaf-No-Count"))
            self.reply({})

        def log_message(self, *args):
            pass

    server = http.server.HTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        out = subprocess.run([sys.executable, str(REPO / "scripts/e2_timing.py"), "--base-url",
                              f"http://127.0.0.1:{server.server_port}", "--words", "brave"],
                             capture_output=True, text=True, timeout=30)
    finally:
        server.shutdown()
        server.server_close()
    assert out.returncode == 0, out.stderr
    assert f"\tcache={header or '-'}\t" in out.stdout
    assert no_count == ["1"]           # never counted as a visitor's pick
