"""Pytest plugin that records every call into upstream openai_harmony as a golden case.

Loaded with `-p golden_recorder`. Each HarmonyEncoding method call becomes one
"call" case (method, arguments with defaults applied, result or error), and each
StreamableParser becomes one "stream" case with a snapshot after every token.
Case ids come from the test name and a hash of the inputs, so adding a call never
renumbers other cases. Cases are written to the path in GOLDEN_OUT.
"""

from __future__ import annotations

import functools
import hashlib
import inspect
import json
import os
import re
from typing import Any

import openai_harmony as h
import pytest

RECORDED_METHODS = [
    "render_conversation_for_completion",
    "render_conversation",
    "render_conversation_for_training",
    "render",
    "parse_messages_from_completion_tokens",
    "encode",
    "decode",
    "decode_utf8",
    "is_special_token",
    "stop_tokens",
    "stop_tokens_for_assistant_actions",
]

# These return a set from a Rust HashSet, so their order is not stable.
UNORDERED_RESULTS = {"stop_tokens", "stop_tokens_for_assistant_actions"}

# Upstream raises one exception type; the JS package must throw a HarmonyError with this code.
ERROR_KINDS = [
    (r"Invalid token for decoding", "INVALID_TOKEN"),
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
    (r"could not decode header", "INVALID_UTF8"),
]

# Scenarios swallow upstream errors, so an unclassified one is collected and fails the session.
_unclassified: list[str] = []

_cases: dict[str, dict[str, Any]] = {}
_current_test = "unknown"


def error_kind(error: Exception) -> str:
    message = str(error)
    for pattern, kind in ERROR_KINDS:
        if re.search(pattern, message):
            return kind
    _unclassified.append(message)
    return "UNCLASSIFIED"


def to_json(value: Any) -> Any:
    if isinstance(value, h.Conversation):
        return value.to_dict()
    if isinstance(value, h.Message):
        return value.to_dict()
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


def _add(label: str, inputs: Any, case: dict[str, Any]) -> dict[str, Any] | None:
    """Registers a case under a content-derived id; identical repeats in one test are skipped."""
    digest = hashlib.sha1(json.dumps(inputs, sort_keys=True).encode()).hexdigest()[:10]
    case_id = f"{_current_test}::{label}@{digest}"
    if case_id in _cases:
        return None
    case = {"id": case_id, **case}
    _cases[case_id] = case
    return case


def _record_method(name: str) -> None:
    original = getattr(h.HarmonyEncoding, name)
    signature = inspect.signature(original)

    @functools.wraps(original)
    def wrapper(self, *args, **kwargs):
        bound = signature.bind(self, *args, **kwargs)
        bound.apply_defaults()
        call_args = {k: to_json(v) for k, v in bound.arguments.items() if k != "self"}
        case = _add(name, call_args, {"kind": "call", "method": name, "args": call_args})
        try:
            result = original(self, *args, **kwargs)
        except Exception as error:  # recorded, then re-raised for the test's own assertions
            if case is not None:
                case["error"] = str(error)
                case["error_kind"] = error_kind(error)
            raise
        if case is not None:
            case["result"] = to_json(sorted(result) if name in UNORDERED_RESULTS else result)
        return result

    setattr(h.HarmonyEncoding, name, wrapper)


def _snapshot(parser: Any) -> dict[str, Any]:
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


def _record_streams() -> None:
    cls = h.StreamableParser
    original_init, original_process, original_eos = cls.__init__, cls.process, cls.process_eos

    def init(self, encoding, role, *, strict=True):
        original_init(self, encoding, role, strict=strict)
        self._golden_role = to_json(role)
        self._golden_strict = strict
        self._golden_steps = []
        self._golden_id = None

    def register(self):
        """Re-registers the stream under an id derived from its tokens so far."""
        if self._golden_id is not None:
            _cases.pop(self._golden_id, None)
        tokens = [step["token"] for step in self._golden_steps]
        case = _add(
            "stream",
            [self._golden_role, self._golden_strict, tokens],
            {
                "kind": "stream",
                "role": self._golden_role,
                "strict": self._golden_strict,
                "steps": self._golden_steps,
                "messages": to_json(self.messages),
            },
        )
        self._golden_id = None if case is None else case["id"]

    def step(self, token, call):
        entry: dict[str, Any] = {"token": token}
        self._golden_steps.append(entry)
        try:
            call()
        except Exception as error:
            entry["error"] = str(error)
            entry["error_kind"] = error_kind(error)
            raise
        finally:
            entry["snapshot"] = _snapshot(self)
            register(self)
        return self

    cls.__init__ = init
    cls.process = lambda self, token: step(self, token, lambda: original_process(self, token))
    cls.process_eos = lambda self: step(self, "eos", lambda: original_eos(self))


for _name in RECORDED_METHODS:
    _record_method(_name)
_record_streams()


@pytest.hookimpl(tryfirst=True)
def pytest_runtest_setup(item: pytest.Item) -> None:
    global _current_test
    _current_test = f"{os.path.splitext(os.path.basename(item.location[0]))[0]}::{item.name}"


def pytest_sessionfinish(session: pytest.Session, exitstatus: int) -> None:
    if _unclassified:
        session.exitstatus = 1
        raise pytest.UsageError(
            "unclassified upstream errors, add them to ERROR_KINDS: " + repr(sorted(set(_unclassified)))
        )
    out = os.environ.get("GOLDEN_OUT")
    if out:
        with open(out, "w", encoding="utf-8") as f:
            json.dump(list(_cases.values()), f, ensure_ascii=False)
