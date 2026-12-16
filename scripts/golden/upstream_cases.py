"""Pieces shared by the golden recorder and the fuzz corpus: how upstream behavior becomes a case."""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path
from typing import Any

import openai_harmony as h

REPO_ROOT = Path(__file__).resolve().parent.parent.parent

# Upstream raises one exception type; the JS package must throw a HarmonyError with this code.
ERROR_KINDS = [
    (r"Invalid token for decoding", "INVALID_TOKEN"),
    # Upstream's Python binding rejects a token id that is not an integer or does not fit a u32.
    (r"out of range integral type conversion attempted", "INVALID_TOKEN"),
    (r"cannot be interpreted as an integer", "INVALID_TOKEN"),
    (r"disallowed special token", "DISALLOWED_SPECIAL_TOKEN"),
    (r"Invalid utf-8 sequence", "INVALID_UTF8"),
    (r"unexpected tokens remaining in message header", "HEADER_TRAILING_TOKENS"),
    (r"^Unknown role", "UNKNOWN_ROLE"),
    (r"Unexpected EOS while waiting for message header", "UNEXPECTED_EOS_IN_HEADER"),
    (r"while expecting start token", "EXPECTED_START"),
    (r"SystemContent may only appear in system messages", "MISPLACED_SYSTEM_CONTENT"),
    (r"DeveloperContent may only appear in developer messages", "MISPLACED_DEVELOPER_CONTENT"),
    (r"Tools should have a name", "TOOL_WITHOUT_NAME"),
    (r"channel marker present but no channel value", "EMPTY_CHANNEL"),
    (r"message header did not contain a role", "MISSING_ROLE"),
    # Upstream's message is the same for invalid UTF-8 and unknown token ids in a header.
    (r"could not decode header", "INVALID_HEADER"),
]


def classify(error: Exception) -> str | None:
    """The error kind of an upstream failure, or None when ERROR_KINDS has no pattern for it."""
    message = str(error)
    return next((kind for pattern, kind in ERROR_KINDS if re.search(pattern, message)), None)


def to_json(value: Any) -> Any:
    if isinstance(value, (h.Conversation, h.Message)):
        return to_json(value.to_dict())
    if isinstance(value, (h.RenderConversationConfig, h.RenderOptions)):
        return value.model_dump()
    if isinstance(value, h.Role):
        return value.value
    if isinstance(value, (set, frozenset)):
        return sorted(to_json(v) for v in value)
    if isinstance(value, (list, tuple)):
        return [to_json(v) for v in value]
    if isinstance(value, dict):
        return {k: to_json(v) for k, v in value.items()}
    if value is None or isinstance(value, (bool, int, float, str)):
        return value
    raise TypeError(f"cannot record value of type {type(value).__name__}")


def snapshot(parser: h.StreamableParser) -> dict[str, Any]:
    """The streaming parser's observable state after a step."""
    return {
        "state": parser.state.value,
        "current_role": to_json(parser.current_role),
        "current_channel": parser.current_channel,
        "current_recipient": parser.current_recipient,
        "current_content_type": parser.current_content_type,
        "current_content": parser.current_content,
        "last_content_delta": parser.last_content_delta,
        "state_data": parser.state_data,
        "tokens": list(parser.tokens),
    }


def write_or_check(path: Path, text: str, check: bool) -> int:
    """Writes a cases file, or compares it with the committed one and lists the ids that differ."""
    shown = path.relative_to(REPO_ROOT)
    if not check:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")
        print(f"wrote {shown}")
        return 0
    committed = path.read_text(encoding="utf-8") if path.exists() else ""
    if committed == text:
        print(f"{shown} matches upstream")
        return 0

    # JSON Lines split on "\n" only: str.splitlines() also breaks at U+2028 and U+0085.
    def by_id(content: str) -> dict[str, Any]:
        lines = content.rstrip("\n").split("\n")[1:] if content else []
        return {c["id"]: c for c in map(json.loads, lines)}

    old, new = by_id(committed), by_id(text)
    changed = sorted(i for i in old.keys() & new.keys() if old[i] != new[i])
    print(f"{shown} differs from upstream:", file=sys.stderr)
    for label, ids in [
        ("added", sorted(new.keys() - old.keys())),
        ("removed", sorted(old.keys() - new.keys())),
        ("changed", changed),
    ]:
        for case_id in ids:
            print(f"  {label}: {case_id}", file=sys.stderr)
    return 1
