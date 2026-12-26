from __future__ import annotations

import posixpath
import re
import shlex
from collections.abc import Callable
from typing import Any, Protocol

LOOPBACK_FOR_WILDCARD = {"", "0.0.0.0", "::", "[::]", "*"}
NEGATIVE_NUMBER = re.compile(r"-\.?\d")


class ProfileLike(Protocol):
    executable_path: str
    working_dir: str | None
    model_path: str | None
    mmproj_path: str | None
    draft_model_path: str | None
    alias: str | None
    host: str
    port: int
    ctx_size: int | None
    n_parallel: int | None
    n_gpu_layers: int | None
    engine_options: dict[str, Any]
    extra_args: list[str]


def split_extra_args(lines: list[str]) -> list[str]:
    """Each entry is one line as it would appear in a shell script, e.g. `--temp 0.7 \\`."""
    tokens: list[str] = []
    for line in lines:
        text = line.strip()
        if text.endswith("\\"):
            text = text[:-1].rstrip()
        if not text or text.startswith("#"):
            continue
        tokens.extend(shlex.split(text))
    return tokens


def group_args(args: list[str]) -> list[list[str]]:
    """Split arguments into flags with their values; a leading group may have no flag."""
    groups: list[list[str]] = []
    for arg in args:
        is_flag = len(arg) > 1 and arg.startswith("-") and not NEGATIVE_NUMBER.match(arg)
        if is_flag or not groups:
            groups.append([arg])
        else:
            groups[-1].append(arg)
    return groups


def split_equals(args: list[str]) -> list[str]:
    """Turn `--flag=value` into two arguments, for programs that accept both."""
    result: list[str] = []
    for arg in args:
        flag, equals, value = arg.partition("=")
        if arg.startswith("--") and equals and not value.startswith("-"):
            result += [flag, value]
        else:
            result.append(arg)
    return result


def take_value(
    groups: list[list[str]], flags: set[str], convert: Callable[[str], Any] = str
) -> Any | None:
    """Remove a flag from the groups and return its value.

    The last one wins when it is repeated. A flag whose value does not convert stays, to be
    kept as an extra argument.
    """
    found = [group for group in groups if group[0] in flags]
    if not found or any(len(group) != 2 for group in found):
        return None
    try:
        value = convert(found[-1][1])
    except ValueError:
        return None
    groups[:] = [group for group in groups if group[0] not in flags]
    return value


def at_least(minimum: int) -> Callable[[str], int]:
    def convert(text: str) -> int:
        value = int(text)
        if value < minimum:
            raise ValueError(text)
        return value

    return convert


def parse_argv(argv: list[str], env: dict[str, str], cwd: str | None) -> dict[str, Any] | None:
    groups = group_args(argv[1:])
    if groups and not groups[0][0].startswith("-"):
        return None
    # llama-server's own defaults, spelled out because a profile always has a port.
    host = take_value(groups, {"--host"}) or env.get("LLAMA_ARG_HOST") or "127.0.0.1"
    port = take_value(groups, {"--port"}, int) or env.get("LLAMA_ARG_PORT") or 8080
    return {
        "executable_path": argv[0],
        "working_dir": cwd,
        "model_path": take_value(groups, {"-m", "--model"}),
        "mmproj_path": take_value(groups, {"-mm", "--mmproj"}),
        "draft_model_path": take_value(
            groups, {"-md", "--model-draft", "--spec-draft-model"}
        ),
        "alias": take_value(groups, {"-a", "--alias"}),
        "host": host,
        "port": port,
        "ctx_size": take_value(groups, {"-c", "--ctx-size"}, at_least(0)),
        "n_parallel": take_value(groups, {"-np", "--parallel"}, at_least(-1)),
        "n_gpu_layers": take_value(
            groups, {"-ngl", "--gpu-layers", "--n-gpu-layers"}, at_least(-1)
        ),
        "extra_args": [shlex.join(group) for group in groups],
    }


def validate(profile: ProfileLike) -> None:
    if profile.engine_options:
        unknown = ", ".join(sorted(profile.engine_options))
        raise ValueError(f"llama.cpp has no engine options, got: {unknown}")


def executable(profile: ProfileLike) -> str:
    """A relative executable path is resolved from the working directory."""
    path = profile.executable_path
    if profile.working_dir and "/" in path and not path.startswith(("/", "~")):
        return posixpath.normpath(posixpath.join(profile.working_dir, path))
    return path


def build_argv(profile: ProfileLike) -> list[str]:
    argv = [executable(profile)]
    if profile.model_path:
        argv += ["--model", profile.model_path]
    if profile.mmproj_path:
        argv += ["--mmproj", profile.mmproj_path]
    if profile.draft_model_path:
        argv += ["-md", profile.draft_model_path]
    if profile.alias:
        argv += ["--alias", profile.alias]
    if profile.host:
        argv += ["--host", profile.host]
    argv += ["--port", str(profile.port)]
    if profile.ctx_size is not None:
        argv += ["--ctx-size", str(profile.ctx_size)]
    if profile.n_parallel is not None:
        argv += ["--parallel", str(profile.n_parallel)]
    if profile.n_gpu_layers is not None:
        argv += ["--n-gpu-layers", str(profile.n_gpu_layers)]
    argv += split_extra_args(profile.extra_args)
    return argv


def working_dir(profile: ProfileLike) -> str | None:
    """Relative paths in arguments resolve here; by default next to the executable."""
    if profile.working_dir:
        return profile.working_dir
    if profile.executable_path.startswith(("/", "~")):
        return posixpath.dirname(profile.executable_path)
    return None


def health_url(profile: ProfileLike) -> str:
    host = "127.0.0.1" if profile.host in LOOPBACK_FOR_WILDCARD else profile.host
    return f"http://{host}:{profile.port}/health"
