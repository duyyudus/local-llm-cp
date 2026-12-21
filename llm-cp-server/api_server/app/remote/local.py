from __future__ import annotations

import asyncio
import contextlib
import os
import signal
import socket
from collections.abc import AsyncIterator
from pathlib import Path

from api_server.app.remote.executor import (
    CommandResult,
    ConnectionState,
    DirEntry,
    DirListing,
    RemoteUnavailableError,
    clean_line,
    sort_entries,
)


def primary_address() -> str:
    """The address of the interface that routes outward; connecting a UDP socket sends nothing."""
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
            probe.connect(("10.255.255.255", 1))
            return str(probe.getsockname()[0])
    except OSError:
        return "127.0.0.1"


class LocalExecutor:
    """Runs commands on this machine. Used for development, tests and same-box installs."""

    def __init__(self) -> None:
        self._address: str | None = None

    @property
    def state(self) -> ConnectionState:
        if self._address is None:
            self._address = primary_address()
        return ConnectionState(
            mode="local", target="localhost", connected=True, address=self._address
        )

    async def close(self) -> None:
        return None

    async def run(
        self, command: str, timeout: float = 15.0, input: str | None = None
    ) -> CommandResult:
        process = await asyncio.create_subprocess_exec(
            "bash",
            "-c",
            command,
            stdin=asyncio.subprocess.DEVNULL if input is None else asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        data = None if input is None else input.encode()
        try:
            stdout, stderr = await asyncio.wait_for(process.communicate(data), timeout)
        except TimeoutError as exc:
            with contextlib.suppress(ProcessLookupError):
                process.kill()
            raise RemoteUnavailableError(f"Command timed out after {timeout:.0f}s") from exc
        return CommandResult(
            exit_status=process.returncode or 0,
            stdout=stdout.decode(errors="replace"),
            stderr=stderr.decode(errors="replace"),
        )

    async def stream(self, command: str) -> AsyncIterator[str]:
        process = await asyncio.create_subprocess_exec(
            "bash",
            "-c",
            command,
            stdin=asyncio.subprocess.DEVNULL,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL,
            start_new_session=True,
            limit=1024 * 1024,
        )
        assert process.stdout is not None
        try:
            while True:
                try:
                    raw = await process.stdout.readline()
                except ValueError:
                    # A line longer than the buffer limit; skip it.
                    continue
                if not raw:
                    break
                yield clean_line(raw.decode(errors="replace"))
        finally:
            if process.returncode is None:
                with contextlib.suppress(ProcessLookupError):
                    os.killpg(process.pid, signal.SIGTERM)
            await process.wait()

    async def listdir(self, path: str) -> DirListing:
        target = Path(path or "~").expanduser()
        try:
            resolved = target.resolve(strict=True)
            entries = []
            for child in resolved.iterdir():
                try:
                    is_dir = child.is_dir()
                    size = None if is_dir else child.stat().st_size
                except OSError:
                    continue
                entries.append(DirEntry(name=child.name, is_dir=is_dir, size=size))
        except OSError as exc:
            raise FileNotFoundError(str(exc)) from exc
        parent = str(resolved.parent) if resolved.parent != resolved else None
        return DirListing(path=str(resolved), parent=parent, entries=sort_entries(entries))
