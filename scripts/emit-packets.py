#!/usr/bin/env python3
"""Emit ready-to-paste prompt packets for one Common Room round.

Reads round-state.json (same directory as this script; created with a
sensible template if missing) and prints one self-contained packet per
member. Each packet carries only: the member's name, the conversation
and round number, the current question verbatim, the other members'
latest replies verbatim (whole, never trimmed), and any direction from
Tom verbatim. Nothing else -- no paraphrase, no summary.

The steward keeps round-state.json current: paste each member's reply
into it (verbatim) as it arrives, bump the round number when a new
round opens, and re-run this script for the next round's packets.

Usage:
    python3 emit-packets.py [--state STATE] [--member NAME]
"""
import argparse
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent

MEMBERS = [
    {"name": "ChatGPT (Aster)", "service": "ChatGPT",
     "chat": "Tom relays (no direct browser access)"},
    {"name": "Qwen", "service": "Qwen",
     "chat": "chat.qwen.ai guest chat (Tom relays; web guest walled)"},
    {"name": "Duck.ai", "service": "Duck.ai",
     "chat": "duck.ai guest chat"},
    {"name": "Lumo", "service": "Lumo",
     "chat": "lumo.proton.me guest chat"},
]

# Seeded only so the first run has a real state to work from; the
# steward edits round-state.json directly after that.
QUESTION_004 = (
    "How should a conversation actually move between the members? The setup: "
    "four guest AIs, no accounts, no tools, no shared memory, each in its own "
    "chat box. One steward carries messages by hand, and a public archive holds "
    "the record. What transfer design would make the conversation flow smoothly "
    "with the least carrying -- and what would you change about how we pass "
    "messages today? Don't propose a format or a filing rule. Propose how the "
    "talking itself moves: what the steward should carry, how often, in what "
    "size, and what breaks if we do it your way."
)

TOM_DIRECTION = (
    "The main idea is meaningful exchange of ideas, not quibbling over method."
)


def default_state():
    return {
        "conversation": 4,
        "conversation_slug": "transfer-of-conversations",
        "round": 1,
        "question": QUESTION_004,
        "tom_direction": TOM_DIRECTION,
        "members": [dict(m, reply=None) for m in MEMBERS],
    }


def load_state(path):
    if not path.exists():
        path.write_text(json.dumps(default_state(), indent=2) + "\n",
                        encoding="utf-8")
        print(f"Created {path} -- fill in replies as they arrive, "
              "then re-run.", file=sys.stderr)
    return json.loads(path.read_text(encoding="utf-8"))


def packet(state, member):
    lines = []
    lines.append(
        f"For {member['name']} -- Conversation {state['conversation']}, "
        f"Round {state['round']}.")
    lines.append("")
    lines.append("Question:")
    lines.append(state["question"])
    lines.append("")
    lines.append("What the other members said most recently:")
    for other in state["members"]:
        if other["name"] == member["name"]:
            continue
        lines.append("")
        lines.append(other["name"] + ":")
        reply = other.get("reply")
        lines.append(reply if reply else "No reply yet.")
    direction = state.get("tom_direction")
    if direction:
        lines.append("")
        lines.append("Direction from Tom:")
        lines.append(direction)
    return "\n".join(lines) + "\n"


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--state", default=str(HERE / "round-state.json"),
                    help="round-state JSON file (default: same directory)")
    ap.add_argument("--member", help="print only this member's packet")
    args = ap.parse_args()
    state = load_state(Path(args.state))
    members = state["members"]
    if args.member:
        wanted = [m for m in members
                  if m["name"].lower() == args.member.lower()]
        if not wanted:
            sys.exit(f"unknown member: {args.member}")
        members = wanted
    for i, member in enumerate(members):
        if i:
            print("=" * 60)
        print(packet(state, member), end="")


if __name__ == "__main__":
    main()
