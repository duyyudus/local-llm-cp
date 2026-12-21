"""Converts profiles to and from a shell launch script.

Reading covers the part of shell that launch scripts use: variables, `cd`, `export`,
environment prefixes, line continuations and redirects. Nothing is executed. Anything that
would need a real shell is refused rather than guessed, since a wrong guess changes the launch.
"""

from __future__ import annotations

import posixpath
import re
import shlex
from dataclasses import dataclass, field
from typing import Any

from api_server.app.remote.engines import get_engine, parse_argv, quote_path
from api_server.app.remote.engines.llama_cpp import group_args

ASSIGNMENT = re.compile(r"([A-Za-z_][A-Za-z0-9_]*)=")
PARAMETER = re.compile(r"\$(?:\{(\w+|[@*])(?::?-([^{}$`\"'\\]*))?\}|([A-Za-z_]\w*|[0-9@*]))")
HOME_REFERENCE = re.compile(r"~|\bHOME\b")

# Commands that do not change what is launched.
IGNORED = {"set", "echo", "printf", "wait", "exit", "true", ":"}
# Prefixes the app does not need: it detaches the process and sets the environment itself.
PREFIXES = {"exec", "nohup", "setsid", "env", "command"}
WRAPPERS = {
    "chrt", "docker", "ionice", "nice", "numactl", "podman", "stdbuf", "sudo", "systemd-run",
    "taskset", "time", "timeout",
}  # fmt: skip


@dataclass
class Segment:
    text: str
    quoted: bool
    # A variable to look up; `text` is then the default, when `has_default` is set.
    variable: str | None = None
    has_default: bool = False


@dataclass
class Word:
    segments: list[Segment] = field(default_factory=list)

    def add(self, text: str, quoted: bool) -> None:
        last = self.segments[-1] if self.segments else None
        if last and last.variable is None and last.quoted == quoted:
            last.text += text
        else:
            self.segments.append(Segment(text, quoted))

    def bare(self) -> str | None:
        """The text of a word without quotes or variables."""
        if len(self.segments) != 1:
            return None
        only = self.segments[0]
        return None if only.quoted or only.variable is not None else only.text


@dataclass
class Statement:
    words: list[Word]
    # The operator in front of this statement: "", "||" or "|".
    after: str = ""


def _parameter(script: str, index: int, quoted: bool) -> tuple[Segment, int]:
    match = PARAMETER.match(script, index)
    if match:
        default = match.group(2)
        name = match.group(1) or match.group(3)
        return Segment(default or "", quoted, name, default is not None), match.end()
    following = script[index + 1 : index + 2]
    if following == "(":
        raise ValueError("Command substitution $(...) is not supported in a launch script")
    if following and following in "{'\"#?!$":
        snippet = script[index : index + 20].splitlines()[0]
        raise ValueError(f"Unsupported shell expansion: {snippet}")
    return Segment("$", True), index + 1


def split_statements(script: str) -> list[Statement]:
    script = script.replace("\r\n", "\n")
    statements: list[Statement] = []
    current = Statement([])
    word: Word | None = None
    redirect = False
    index = 0

    def end_word() -> None:
        nonlocal word, redirect
        if word is None:
            return
        # The target of a redirect is not an argument; the app keeps its own log.
        if not redirect:
            current.words.append(word)
        word, redirect = None, False

    def end_statement(operator: str = "") -> None:
        nonlocal current
        end_word()
        if current.words:
            statements.append(current)
        elif not operator and current.after:
            # A newline after `||` or `|` continues the list.
            return
        current = Statement([], operator)

    while index < len(script):
        char = script[index]
        pair = script[index : index + 2]
        if pair == "\\\n":
            index += 2
        elif char == "\\":
            word = word or Word()
            word.add(script[index + 1 : index + 2], True)
            index += 2
        elif char == "'":
            end = script.find("'", index + 1)
            if end < 0:
                raise ValueError("The script has an unclosed single quote")
            word = word or Word()
            word.add(script[index + 1 : end], True)
            index = end + 1
        elif char == '"':
            word = word or Word()
            word.add("", True)
            index += 1
            while script[index : index + 1] != '"':
                if index >= len(script):
                    raise ValueError("The script has an unclosed double quote")
                inner = script[index]
                if inner == "\\" and script[index + 1 : index + 2] in ("$", "`", '"', "\\", "\n"):
                    if script[index + 1] != "\n":
                        word.add(script[index + 1], True)
                    index += 2
                elif inner == "$":
                    segment, index = _parameter(script, index, True)
                    word.segments.append(segment)
                elif inner == "`":
                    raise ValueError("Command substitution is not supported in a launch script")
                else:
                    word.add(inner, True)
                    index += 1
            index += 1
        elif char == "$":
            word = word or Word()
            segment, index = _parameter(script, index, False)
            word.segments.append(segment)
        elif char == "`":
            raise ValueError("Command substitution is not supported in a launch script")
        elif char in "()":
            raise ValueError("Arrays, functions and subshells are not supported in a launch script")
        elif char == "#" and word is None:
            end = script.find("\n", index)
            index = len(script) if end < 0 else end
        elif char in "<>" or pair == "&>":
            if pair == "<<":
                raise ValueError("Here-documents are not supported in a launch script")
            # `2>` names a file descriptor, not an argument.
            if word is not None and (word.bare() or "").isdigit():
                word = None
            end_word()
            match = re.compile(r"&>>?|>>|>\||[<>]&?").match(script, index)
            index = match.end() if match else index + 1
            redirect = True
        elif pair in ("&&", "||"):
            end_statement("||" if pair == "||" else "")
            index += 2
        elif char == "|":
            end_statement("|")
            index += 2 if pair == "|&" else 1
        elif char in ";&\n":
            end_statement()
            index += 1
        elif char.isspace():
            end_word()
            index += 1
        else:
            word = word or Word()
            word.add(char, False)
            index += 1
    end_statement()
    return statements


@dataclass
class Launch:
    argv: list[str]
    env: dict[str, str]
    cwd: str | None


class _Reader:
    def __init__(self, home: str | None) -> None:
        self.home = home
        self.variables: dict[str, str] = {}
        self.exported: dict[str, str] = {}
        self.cwd: str | None = None

    def _home(self) -> str:
        if not self.home:
            raise ValueError("The home directory of the GPU host is not known")
        return self.home

    def _lookup(self, segment: Segment) -> str:
        name = segment.variable or ""
        if name in self.variables:
            return self.variables[name]
        if segment.has_default:
            return segment.text
        if name == "HOME":
            return self._home()
        if name == "PWD" and self.cwd:
            return self.cwd
        raise ValueError(f"The script uses ${name}, which it does not set")

    def _literal(self, segments: list[Segment], position: int, start: bool) -> str:
        """The text of a segment, with a leading unquoted ~ expanded."""
        segment = segments[position]
        text = segment.text
        if not start or segment.quoted or not text.startswith("~"):
            return text
        if text.startswith("~/") or (text == "~" and position == len(segments) - 1):
            return self._home() + text[1:]
        raise ValueError(f"Unsupported home directory: {text}")

    def value(self, segments: list[Segment]) -> str:
        """Expand without splitting, as in an assignment."""
        return "".join(
            self._lookup(segment)
            if segment.variable is not None
            else self._literal(segments, position, position == 0)
            for position, segment in enumerate(segments)
        )

    def expand(self, word: Word) -> list[str]:
        """Expand to arguments; unquoted variables are split on whitespace."""
        segments = word.segments
        # A script run by this app gets no arguments of its own.
        if any(segment.variable in ("@", "*") for segment in segments):
            if all(s.variable in ("@", "*") or (s.quoted and not s.text) for s in segments):
                return []
            raise ValueError("$@ is only supported as an argument of its own")
        done: list[str] = []
        current: str | None = None
        for position, segment in enumerate(segments):
            if segment.variable is None:
                if not segment.quoted and re.search(r"[*?]", segment.text):
                    raise ValueError(f"Wildcards are not supported: {segment.text}")
                current = (current or "") + self._literal(segments, position, position == 0)
                continue
            text = self._lookup(segment)
            if segment.quoted:
                current = (current or "") + text
                continue
            parts = text.split()
            if current is not None and (text[:1].isspace()):
                done.append(current)
                current = None
            for number, part in enumerate(parts):
                if number and current is not None:
                    done.append(current)
                    current = None
                current = (current or "") + part
            if parts and text[-1:].isspace():
                done.append(current or "")
                current = None
        if current is not None:
            done.append(current)
        return done

    def assignment(self, word: Word) -> tuple[str, str] | None:
        first = word.segments[0]
        match = None
        if first.variable is None and not first.quoted:
            match = ASSIGNMENT.match(first.text)
        if not match:
            return None
        rest = first.text[match.end() :]
        segments = [Segment(rest, False)] if rest else []
        return match.group(1), self.value([*segments, *word.segments[1:]])

    def _assign(self, name: str, value: str) -> None:
        self.variables[name] = value
        if name in self.exported:
            self.exported[name] = value

    def run(self, words: list[Word]) -> Launch | None:
        """Apply one statement; returns it when it launches something."""
        command = next(
            (i for i, word in enumerate(words) if self._assigned_name(word) is None), None
        )
        if command is None:
            for word in words:
                self._assign(*self.assignment(word))  # type: ignore[misc]
            return None
        env = dict(filter(None, (self.assignment(word) for word in words[:command])))
        rest = words[command:]
        name = rest[0].bare()
        if name in IGNORED:
            return None
        if name == "export":
            for word in rest[1:]:
                pair = self.assignment(word)
                if pair:
                    self.variables[pair[0]] = self.exported[pair[0]] = pair[1]
                    continue
                for variable in self.expand(word):
                    if variable.startswith("-"):
                        raise ValueError(f"Unsupported command: export {variable}")
                    if variable in self.variables:
                        self.exported[variable] = self.variables[variable]
            return None
        if name == "cd":
            args = [arg for word in rest[1:] for arg in self.expand(word) if arg != "--"]
            if len(args) > 1 or args == ["-"]:
                raise ValueError("Cannot read the cd command in the script")
            target = args[0] if args else self._home()
            self.cwd = posixpath.normpath(posixpath.join(self.cwd or "", target))
            return None

        while rest and rest[0].bare() in PREFIXES:
            prefix = rest.pop(0).bare()
            if rest and (rest[0].bare() or "").startswith("-"):
                raise ValueError(f"Options of {prefix} are not supported")
            while prefix == "env" and rest and (pair := self.assignment(rest[0])):
                env[pair[0]] = pair[1]
                rest.pop(0)
        argv = [arg for word in rest for arg in self.expand(word)]
        if not argv:
            return None
        return Launch(argv, {**self.exported, **env}, self.cwd)

    @staticmethod
    def _assigned_name(word: Word) -> str | None:
        first = word.segments[0]
        if first.variable is not None or first.quoted:
            return None
        match = ASSIGNMENT.match(first.text)
        return match.group(1) if match else None


def needs_home(script: str) -> bool:
    return HOME_REFERENCE.search(script) is not None


def read_launch(script: str, home: str | None = None) -> Launch:
    reader = _Reader(home)
    launches: list[Launch] = []
    for statement in split_statements(script):
        if statement.after == "||":
            # Only runs when the command before it fails, as in `cd dir || exit 1`.
            continue
        if statement.after == "|":
            if statement.words[0].bare() != "tee":
                raise ValueError("Pipes are not supported in a launch script, except to tee")
            continue
        launch = reader.run(statement.words)
        if launch:
            launches.append(launch)
    if not launches:
        raise ValueError("The script does not launch anything")
    if len(launches) > 1:
        found = ", ".join(launch.argv[0] for launch in launches)
        raise ValueError(f"The script must have exactly one launch command, found: {found}")
    launch = launches[0]
    if any("\n" in text for text in [*launch.argv, *launch.env.values()]):
        raise ValueError("Values that span several lines are not supported")
    return launch


def _suggest_name(values: dict[str, Any]) -> str:
    model = posixpath.basename(values.get("model_path") or "").removesuffix(".gguf")
    folder = posixpath.basename(values.get("working_dir") or "")
    return (values.get("alias") or model or folder or values["engine"])[:120]


def parse_script(script: str, name: str | None = None, home: str | None = None) -> dict[str, Any]:
    """Profile fields for a launch script.

    `port` is missing when the script leaves it to a config file of the engine.
    """
    launch = read_launch(script, home)
    argv = launch.argv
    if posixpath.basename(argv[0]) in WRAPPERS:
        raise ValueError(f"Launching through {argv[0]} is not supported")
    # The host looks the executable up before changing directory, so it cannot stay relative.
    if "/" in argv[0] and launch.cwd:
        argv = [posixpath.normpath(posixpath.join(launch.cwd, argv[0])), *argv[1:]]
    values = parse_argv(argv, launch.env, launch.cwd)
    if any(shlex.split(line)[0].split("=")[0] == "--port" for line in values["extra_args"]):
        raise ValueError("Cannot read the value of --port")
    values["env"] = launch.env
    values["name"] = (name or "").strip()[:120] or _suggest_name(values)
    return values


def render_script(profile: Any) -> str:
    """The command the app runs for a profile, as a script with one flag per line."""
    engine = get_engine(profile.engine)
    argv = engine.build_argv(profile)
    cwd = engine.working_dir(profile)
    groups = group_args(argv[1:])
    command = quote_path(argv[0])
    if groups and not groups[0][0].startswith("-"):
        command += f" {shlex.join(groups.pop(0))}"
    lines = [command, *(f"  {shlex.join(group)}" for group in groups)]
    if profile.env:
        lines.insert(0, " ".join(f"{k}={shlex.quote(v)}" for k, v in profile.env.items()))
    change_dir = f"cd {quote_path(cwd)} || exit 1\n" if cwd else ""
    return f"#!/usr/bin/env bash\n{change_dir}" + " \\\n".join(lines) + "\n"
