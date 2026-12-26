"""profile parallel streams

Revision ID: 0005
Revises: 0004
Create Date: 2026-12-26
"""
from __future__ import annotations

import shlex

import sqlalchemy as sa

from alembic import op

revision = "0005"
down_revision = "0004"
branch_labels = None
depends_on = None

FLAGS = {"-np", "--parallel"}

profiles = sa.table(
    "profiles",
    sa.column("id", sa.String),
    sa.column("engine", sa.String),
    sa.column("extra_args", sa.JSON),
    sa.column("n_parallel", sa.Integer),
)


def take_parallel(lines: list[str]) -> tuple[int | None, list[str]]:
    """Move the flag out of the extra arguments; the last one wins, as in llama.cpp.

    Anything that is not a plain number leaves the arguments as they are.
    """
    value = None
    kept: list[str] = []
    for line in lines:
        text = line.strip().removesuffix("\\").rstrip()
        if text.startswith("#"):
            kept.append(line)
            continue
        try:
            tokens = shlex.split(text)
            if not FLAGS.intersection(tokens):
                kept.append(line)
                continue
            while found := FLAGS.intersection(tokens):
                index = min(tokens.index(flag) for flag in found)
                value = int(tokens[index + 1])
                if value < -1:
                    return None, lines
                del tokens[index : index + 2]
        except (ValueError, IndexError):
            return None, lines
        if tokens:
            kept.append(shlex.join(tokens))
    return value, kept


def upgrade() -> None:
    op.add_column("profiles", sa.Column("n_parallel", sa.Integer(), nullable=True))
    bind = op.get_bind()
    rows = bind.execute(
        sa.select(profiles.c.id, profiles.c.extra_args).where(profiles.c.engine == "llama.cpp")
    ).all()
    for profile_id, extra_args in rows:
        value, kept = take_parallel(extra_args)
        if value is not None:
            bind.execute(
                profiles.update()
                .where(profiles.c.id == profile_id)
                .values(n_parallel=value, extra_args=kept)
            )


def downgrade() -> None:
    bind = op.get_bind()
    rows = bind.execute(
        sa.select(profiles.c.id, profiles.c.extra_args, profiles.c.n_parallel).where(
            profiles.c.n_parallel.is_not(None)
        )
    ).all()
    for profile_id, extra_args, value in rows:
        bind.execute(
            profiles.update()
            .where(profiles.c.id == profile_id)
            .values(extra_args=[f"--parallel {value}", *extra_args])
        )
    with op.batch_alter_table("profiles") as batch:
        batch.drop_column("n_parallel")
