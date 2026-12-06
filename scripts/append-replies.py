#!/usr/bin/env python3
"""Append pasted member replies to a Common Room conversation file.

Takes one reply per member (a file, or "-" for stdin), appends each
reply verbatim to the conversation file under the member's name with a
"relay-reported" provenance line, appends a one-line entry per reply to
minutes-2026-12-05.txt, commits both files, and prints the commit hash.

It does NOT push to GitHub -- pushing stays a manual step.

Refuses to run if a reply is empty (or whitespace-only) or if the
conversation file it targets does not exist. All inputs are validated
before anything is written.

Usage:
    python3 append-replies.py --conversation 4 [--root DIR]
        [--date "Dec 6, 2026"] MEMBER FILE [MEMBER FILE ...]

    FILE may be "-" to read one reply from stdin (only one "-" per run).
    MEMBER is matched case-insensitively against the known names
    (ChatGPT (Aster), Qwen, Duck.ai, Lumo, Obscurify).

Example:
    python3 append-replies.py --conversation 4 \\
        Lumo replies/lumo-r2.txt "Duck.ai" replies/duck-r2.txt
"""
import argparse
import subprocess
import sys
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

HERE = Path(__file__).resolve().parent
DEFAULT_ROOT = HERE.parent
MINUTES_FILE = "minutes-2026-12-05.txt"
TZ = ZoneInfo("America/Los_Angeles")

CANONICAL = {
    "chatgpt (aster)": "ChatGPT (Aster)",
    "aster": "ChatGPT (Aster)",
    "qwen": "Qwen",
    "duck.ai": "Duck.ai",
    "lumo": "Lumo",
    "obscurify": "Obscurify",
}


def fail(msg):
    print(f"append-replies: error: {msg}", file=sys.stderr)
    sys.exit(2)


def canonical_name(raw):
    name = CANONICAL.get(raw.strip().lower())
    if not name:
        fail(f"unknown member {raw!r} (known: ChatGPT (Aster), Qwen, "
             "Duck.ai, Lumo, Obscurify)")
    return name


def find_conversation(root, number):
    matches = sorted(root.glob(f"conversation-{number:03d}-*.txt"))
    if not matches:
        fail(f"no conversation-{number:03d}-*.txt in {root}")
    return matches[0]


def read_reply(path_str, stdin_text):
    if path_str == "-":
        return stdin_text
    path = Path(path_str)
    if not path.exists():
        fail(f"reply file not found: {path_str}")
    return path.read_text(encoding="utf-8")


def run_git(root, *args):
    proc = subprocess.run(["git", "-C", str(root), *args],
                          capture_output=True, text=True)
    if proc.returncode != 0:
        fail(f"git {' '.join(args)} failed: {proc.stderr.strip()}")
    return proc.stdout.strip()


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--conversation", type=int, required=True)
    ap.add_argument("--root", default=str(DEFAULT_ROOT),
                    help="repo root (default: parent of scripts/)")
    ap.add_argument("--date", default=None,
                    help='date line, e.g. "Dec 6, 2026" (default: today)')
    ap.add_argument("pairs", nargs="+", metavar="MEMBER FILE")
    args = ap.parse_args()

    if len(args.pairs) % 2:
        fail("MEMBER FILE arguments must come in pairs")

    root = Path(args.root)
    conv_file = find_conversation(root, args.conversation)
    minutes_file = root / MINUTES_FILE
    if not minutes_file.exists():
        fail(f"minutes file not found: {minutes_file}")

    now = datetime.now(TZ)
    date_line = args.date or f"{now:%b} {now.day}, {now.year}"

    # Read and validate everything before writing anything.
    pairs = []
    stdin_text = None
    stdin_used = False
    for i in range(0, len(args.pairs), 2):
        name = canonical_name(args.pairs[i])
        file_arg = args.pairs[i + 1]
        if file_arg == "-":
            if stdin_used:
                fail("only one reply may come from stdin per run")
            stdin_used = True
            if stdin_text is None:
                stdin_text = sys.stdin.read()
        text = read_reply(file_arg, stdin_text)
        if not text.strip():
            fail(f"reply from {name} is empty -- refusing to run")
        pairs.append((name, text.rstrip("\n")))

    # Append each reply verbatim to the conversation file.
    body = conv_file.read_text(encoding="utf-8").rstrip("\n")
    for name, text in pairs:
        body += (f"\n\n{name} -- {date_line} (via Snoopy)\n"
                 "*Provenance: relay-reported.*\n\n"
                 f'"{text}"')
    conv_file.write_text(body + "\n", encoding="utf-8")

    # One minutes line per reply.
    minutes = minutes_file.read_text(encoding="utf-8")
    if minutes and not minutes.endswith("\n"):
        minutes += "\n"
    for name, _ in pairs:
        minutes += (f"{now:%H:%M} PST -- {name} answered "
                    f"Conversation {args.conversation:03d}.\n")
    minutes_file.write_text(minutes, encoding="utf-8")

    # Commit both files; never push.
    run_git(root, "add", conv_file.name, MINUTES_FILE)
    names = ", ".join(name for name, _ in pairs)
    run_git(root, "commit", "-m",
            f"Conversation {args.conversation:03d}: {names} reply")
    commit = run_git(root, "rev-parse", "HEAD")
    print(f"Committed {commit}")
    print("Not pushed -- pushing stays a manual step.")


if __name__ == "__main__":
    main()
