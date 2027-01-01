#!/usr/bin/env python3
"""
Claude Code PreToolUse guard (publishing roadmap Stage 0b).

A BACKSTOP, never the defense. The defense is structural: production
credentials never exist on this machine (CLAUDE.md safety rule 2). This
script catches the destructive and secret-reading patterns from CLAUDE.md's
safety rules in case an instruction is missed.

Protocol: Claude Code sends the pending tool call as JSON on stdin.
  exit 0 -> allow (normal permission rules still apply)
  exit 2 -> block; stderr is shown to Claude as the reason
Exit 1 does NOT block, so every failure path here exits 2 (fail closed).

Tested by backend/tests/test_claude_guard.py, which runs in CI.
"""
from __future__ import annotations

import json
import re
import shlex
import sys
from pathlib import PurePath

# A .env-style filename anywhere in a command: backend/.env, .env.production,
# frontend/.env.local. The look-arounds keep os.environ and .venv out.
_ENV_NAME = re.compile(r"(?<![\w.])\.env(?:\.[A-Za-z0-9_-]+)*(?![\w.-])")

_LOCAL_HOST = r"(?:localhost|127\.0\.0\.1|db)(?:[:/]|$)"

# `git`, then any global options (some take a separate value), then the subcommand.
_VALUE = r"""(?:"[^"]*"|'[^']*'|[^\s"'])+"""
_GIT_VALUED = r"(?:-[cC]|--(?:git-dir|work-tree|namespace|config-env|attr-source|super-prefix))\s"
_GIT = rf"\bgit(?:\s+(?:{_GIT_VALUED}\s*{_VALUE}|(?!{_GIT_VALUED})-{_VALUE}))*\s+"

_BASH_RULES: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(_GIT + r"(?:add|commit|push|pull|rm|mv|merge|rebase|cherry-pick|revert|am)(?![\w-])"),
     "staging, committing, pushing and other git history writes are the user's steps "
     "(CLAUDE.md safety rule 5)"),
    (re.compile(_GIT + r"(?:(?:filter-branch|update-ref)(?![\w-])|tag\b[^;&|\n]*\s(?:-d|--d\w*)(?![\w-]))"),
     "rewriting history or deleting refs is the user's step (CLAUDE.md safety rule 5)"),
    (re.compile(_GIT + r"apply\b[^;&|]*\s--(?:index|cached)\b"),
     "`git apply --index/--cached` stages changes, which is the user's step"),
    (re.compile(_GIT + r"(?:reset\s+--hard|clean|restore)(?![\w-])"),
     "this git command discards uncommitted work irreversibly"),
    (re.compile(_GIT + r"checkout\b[^;&|]*\s--(?:\s|$)"),
     "`git checkout -- <path>` discards uncommitted work irreversibly"),
    (re.compile(r"\bdocker(?:-compose|\s+compose)\b(?=[^;&|]*\bdown\b)(?=[^;&|]*\s(?:-v|--volumes)\b)"),
     "`docker compose down -v` deletes database volumes"),
    (re.compile(r"\bdocker\s+(?:volume\s+(?:rm|prune)|system\s+prune)\b"),
     "removing Docker volumes can delete the master database"),
    (re.compile(r"\bpg_restore\b|\bdropdb\b"),
     "pg_restore / dropdb overwrite or delete a database"),
    (re.compile(r"\balembic\s+downgrade\b"),
     "`alembic downgrade` is a destructive schema change"),
    (re.compile(r"(?:^|[\s;&|(])(?:ssh|scp|sftp)\s"),
     "connecting to remote machines is the user's step (production is unreachable by design)"),
    (re.compile(r"\brsync\b[^;&|]*\s(?:[\w.-]+@)?[\w.-]+:"),
     "copying to a remote machine is the user's step"),
    (re.compile(r"postgres(?:ql)?(?:\+\w+)?://[^\s'\"@/]*@(?!" + _LOCAL_HOST + r")[^\s'\"/:]+", re.I),
     "a non-local database URL (production is unreachable from this machine by design)"),
    (re.compile(r"postgres(?:ql)?(?:\+\w+)?://(?![^\s'\"/]*@)(?!" + _LOCAL_HOST + r")[^\s'\"/:]+", re.I),
     "a non-local database URL (production is unreachable from this machine by design)"),
    (re.compile(r"\brm\s+-[A-Za-z]*[rR][A-Za-z]*\s+(?:/|~/?|\$HOME/?)(?:\s|$)"),
     "recursive delete of a root or home directory"),
)

# SQL rules only apply when the command can actually execute SQL, so that
# e.g. `grep -rn truncate backend/app` stays allowed.
_SQL_CONTEXT = re.compile(r"\bpsql\b|\bdocker\s+exec\b|\bpython3?\s+-c\b|\bexecute\s*\(|\btext\s*\(", re.I)
_SQL_RULES: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"\bdrop\s+(?:table|schema|database|index|extension|view|materialized\s+view|role|user)\b", re.I),
     "DROP destroys database objects"),
    (re.compile(r"\btruncate\b", re.I),
     "TRUNCATE deletes table contents"),
    (re.compile(r"\bdelete\s+from\s+[\w.\"]+\s*(?:;|\"|'|$)", re.I),
     "DELETE without a WHERE clause"),
    (re.compile(r"\balter\s+table\b[^;]*\bdrop\b", re.I),
     "ALTER TABLE ... DROP removes columns or constraints"),
    (re.compile(r"\bvacuum\s+full\b|\breindex\b", re.I),
     "VACUUM FULL / REINDEX lock tables for a long time on a 21 GB database"),
)


# --- make and the server-facing scripts ---------------------------------------
# Only a command that mentions one of these is parsed at all; every other
# command skips this section. If parsing fails, check_guarded's fallback decides.

# (script name, what makes the call server-facing, reason)
_SCRIPTS: tuple[tuple[re.Pattern[str], re.Pattern[str], str], ...] = (
    (re.compile(r"\b(?:deploy|server-ops)\.sh\b"), re.compile(""),
     "deploying is the user's step (reading or linting the script is fine)"),
    (re.compile(r"\bimages\.sh\b"), re.compile(r"\bship\b|images\.sh\s+\$"),
     "`images.sh ship` sends images to the server, which is the user's step"),
    # argparse also accepts abbreviations of --alias
    (re.compile(r"\b(?:smoke\.py|load_probe\.py|vector_parity\.sh)\b"),
     re.compile(r"(?<![\w-])--a(?:l(?:i(?:as?)?)?)?(?![\w-])"),
     "--alias reaches the server over SSH, which is the user's step"),
)
_MAKE_TARGETS = ("help", "dev", "test", "check", "snapshot")
_MAKE_REASON = ("Claude may run `make` only with " + ", ".join(_MAKE_TARGETS)
                + " (plus LABEL=, -s, -n); every other target and option is the user's")
# Fallback for commands that don't parse: `make` where a command could start.
_MAKE_START = re.compile(
    r"(?:^|[;&|(`{\n]|\b(?:then|do|else|time|exec|env|xargs)\s)\s*(?:\S*/)?g?make(?=[\s;&|)`]|$)")
_MAKES = {"make", "gmake"}
_SHELLS = {"sh", "bash", "zsh", "dash"}
_WRAPPERS = {"env", "nohup", "nice", "caffeinate", "command", "exec", "sudo", "timeout", "xargs"}
_KEYWORDS = {"then", "do", "else", "elif", "if", "while", "until", "time", "!", "{"}
_READERS = {"cat", "grep", "egrep", "fgrep", "rg", "head", "tail", "wc", "ls", "diff", "nl", "cut", "sort",
            "uniq", "stat", "file", "chmod", "shellcheck", "echo", "printf", "cd", "true", "which", "type", "man"}
_GIT_READS = {"diff", "log", "show", "blame", "status", "ls-files", "check-ignore"}
_HEREDOC = re.compile(r"""(?m)^(?P<pre>[^\n]*(?<!<)<<-?[ \t]*(["']?)(?P<tag>\w+)\2[^\n]*)\n"""
                      r"(?P<body>(?s:.*?))(?:^[ \t]*(?P=tag)[ \t]*$|\Z)")
_RUNS_BODY = re.compile(r"(?:^|[\s;&|(/])(?:ba|z|da)?sh(?=\s|$)")
_SPAWNS = re.compile(r"\bsubprocess\b|\bos\.(?:system|exec|spawn|popen)|\bchild_process\b")


def _drop_heredocs(command: str) -> str:
    """Heredoc bodies are data, unless a shell reads them or they start processes."""
    def keep(m: re.Match[str]) -> str:
        runs = _RUNS_BODY.search(m["pre"]) or _SPAWNS.search(m["body"])
        return m["pre"] + "\n" + (m["body"] if runs else "")
    return _HEREDOC.sub(keep, command)


def _pipelines(text: str) -> list[list[tuple[list[str], bool]]]:
    """Split into pipelines of (words, writes_a_file). ValueError if unparseable."""
    lexer = shlex.shlex(re.sub(r"(?m)^\s*#.*$", "", text), posix=True, punctuation_chars=";&|()<>\n")
    lexer.whitespace, lexer.whitespace_split, lexer.commenters = " \t\r", True, ""
    out: list[list[tuple[list[str], bool]]] = []
    pipe: list[tuple[list[str], bool]] = []
    words: list[str] = []
    writes, redirect, comment = False, "", False
    for token in [*lexer, "\n"]:
        if token and not token.strip(";&|()<>\n"):  # an operator
            if comment and "\n" not in token:
                continue
            comment = False
            if set(token) & set("<>") and "(" not in token:
                redirect = token
                if words and words[-1].isdigit():  # the 2 of 2>&1
                    words.pop()
                continue
            if words:
                pipe.append((words, writes))
            words, writes, redirect = [], False, ""
            if token.strip("\n") not in ("|", "|&") and pipe:
                out.append(pipe)
                pipe = []
        elif comment or token.startswith("#"):
            comment = True
        elif ">" in redirect:
            writes = writes or not (token in ("/dev/null", "-") or token.isdigit())
            redirect = ""
        else:
            if redirect not in ("<<", "<<-") and token != "/dev/null":
                words.append(token)
            redirect = ""
    return out


def _is_reader(words: list[str], writes: bool) -> bool:
    if writes or any("$(" in w or "`" in w or w.startswith("--pre") for w in words):
        return False
    head, args = PurePath(words[0]).name, words[1:]
    if head in _SHELLS:  # syntax check only
        return args[:1] == ["-n"] and not any(a[:1] in ("-", "+") for a in args[1:])
    if head == "sed":
        return args[:1] == ["-n"] and bool(re.fullmatch(r"\d+(?:,(?:\d+|\$))?p", "".join(args[1:2])))
    if head == "git":
        return next((a for a in args if a != "--no-pager"), "") in _GIT_READS
    return head in _READERS


def _check_make(words: list[str], depth: int) -> str | None:
    """One simple command: is it, or does it contain, a make call Claude may not run?"""
    joined = " ".join(words)
    nested = re.findall(r"\$\(([^()]*)\)", joined)  # "$(make x)" in one quoted word
    i = 0
    while i < len(words) and (words[i] in _KEYWORDS or re.match(r"[A-Za-z_]\w*=", words[i])):
        i += 1
    head = PurePath(words[i]).name if i < len(words) else ""
    if head not in _READERS:
        nested += re.findall(r"`([^`]*)`", joined)
    wrapper = head if head in _WRAPPERS and words[i + 1:i + 2] not in (["-v"], ["-V"]) else ""
    if wrapper:
        i = next((j for j in range(i + 1, len(words))
                  if PurePath(words[j]).name in _MAKES | _SHELLS | {"eval"}), len(words))
        head = PurePath(words[i]).name if i < len(words) else ""
    if head in _MAKES:
        ok = all(a in (*_MAKE_TARGETS, "-s", "-n", "--version") or re.fullmatch(r"LABEL=[\w.-]*", a)
                 for a in words[i + 1:])
        if not ok or wrapper == "xargs" or any(re.match(r"MAKE\w*=", w) for w in words[:i]):
            return _MAKE_REASON
    elif head == "eval":
        nested.append(" ".join(words[i + 1:]))
    elif head in _SHELLS and any(re.match(r"-\w*c", w) for w in words[i + 1:]):
        nested += words[i + 1:]
    return next((r for n in nested if (r := check_guarded(n, depth + 1))), None)


def check_guarded(command: str, depth: int = 0) -> str | None:
    bare = re.sub(r"[\"'\\]", "", command)
    scripts = [s for s in _SCRIPTS if s[0].search(bare)]
    if depth > 5 or not (scripts or re.search(r"\bg?make\b", bare)):
        return None
    text = _drop_heredocs(command)
    try:
        pipelines = _pipelines(text)
    except ValueError:  # e.g. an unclosed quote
        if _MAKE_START.search(text):
            return _MAKE_REASON
        return next((why for name, when, why in scripts if name.search(text) and when.search(text)), None)
    for pipe in pipelines:
        joined = " | ".join(" ".join(words) for words, _ in pipe)
        for name, when, why in scripts:
            if name.search(joined) and when.search(joined) and not all(_is_reader(*c) for c in pipe):
                return why
        for words, _ in pipe:
            if reason := _check_make(words, depth):
                return reason
    return None


def _secret_env_names(text: str) -> list[str]:
    return [m.group(0) for m in _ENV_NAME.finditer(text)
            if not m.group(0).endswith(".example")]


def check_bash(command: str) -> str | None:
    command = command.replace("\\\n", " ")  # line continuations
    for pattern, reason in _BASH_RULES:
        if pattern.search(command):
            return reason
    if reason := check_guarded(command):
        return reason
    if _SQL_CONTEXT.search(command):
        for pattern, reason in _SQL_RULES:
            if pattern.search(command):
                return reason
    secrets = _secret_env_names(command)
    if secrets:
        return f"the command references secret env file(s) {', '.join(sorted(set(secrets)))}"
    return None


def is_secret_env_path(path: str) -> bool:
    name = PurePath(path).name
    return (name == ".env" or name.startswith(".env.")) and not name.endswith(".example")


def check(tool_name: str, tool_input: dict) -> str | None:
    if tool_name == "Bash":
        return check_bash(str(tool_input.get("command", "")))
    for key in ("file_path", "path", "notebook_path"):
        value = tool_input.get(key)
        if isinstance(value, str) and is_secret_env_path(value):
            return (f"reading or editing secret env file {value!r} "
                    "(use .env.example for variable names)")
    return None


def main() -> int:
    try:
        payload = json.load(sys.stdin)
        reason = check(str(payload.get("tool_name", "")), payload.get("tool_input") or {})
    except Exception as exc:  # fail closed: exit 1 would silently allow
        print(f"BLOCKED by .claude/hooks/guard.py: could not evaluate the tool call ({exc}).",
              file=sys.stderr)
        return 2
    if reason is None:
        return 0
    print(f"BLOCKED by .claude/hooks/guard.py: {reason}.\n"
          "CLAUDE.md safety rule 4: do not try an equivalent command. "
          "Stop and tell the user what was blocked.", file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main())