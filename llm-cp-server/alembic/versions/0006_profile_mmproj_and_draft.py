"""profile multimodal projector and draft model

Revision ID: 0006
Revises: 0005
Create Date: 2026-12-26
"""
from __future__ import annotations

import shlex

import sqlalchemy as sa

from alembic import op

revision = "0006"
down_revision = "0005"
branch_labels = None
depends_on = None

FLAGS = {
    "mmproj_path": {"-mm", "--mmproj"},
    "draft_model_path": {"-md", "--model-draft", "--spec-draft-model"},
}

profiles = sa.table(
    "profiles",
    sa.column("id", sa.String),
    sa.column("engine", sa.String),
    sa.column("extra_args", sa.JSON),
    sa.column("mmproj_path", sa.Text),
    sa.column("draft_model_path", sa.Text),
)


def take_path(lines: list[str], flags: set[str]) -> tuple[str | None, list[str]]:
    """Move a flag out of the extra arguments; the last one wins, as in llama.cpp.

    A flag without a value on its own line leaves the arguments as they are.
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
            if not flags.intersection(tokens):
                kept.append(line)
                continue
            while found := flags.intersection(tokens):
                index = min(tokens.index(flag) for flag in found)
                value = tokens[index + 1]
                if not value or value.startswith("-"):
                    return None, lines
                del tokens[index : index + 2]
        except (ValueError, IndexError):
            return None, lines
        if tokens:
            kept.append(shlex.join(tokens))
    return value, kept


def upgrade() -> None:
    for column in FLAGS:
        op.add_column("profiles", sa.Column(column, sa.Text(), nullable=True))
    bind = op.get_bind()
    rows = bind.execute(
        sa.select(profiles.c.id, profiles.c.extra_args).where(profiles.c.engine == "llama.cpp")
    ).all()
    for profile_id, extra_args in rows:
        values: dict[str, str] = {}
        for column, flags in FLAGS.items():
            value, extra_args = take_path(extra_args, flags)
            if value is not None:
                values[column] = value
        if values:
            bind.execute(
                profiles.update()
                .where(profiles.c.id == profile_id)
                .values(extra_args=extra_args, **values)
            )


def downgrade() -> None:
    bind = op.get_bind()
    rows = bind.execute(
        sa.select(
            profiles.c.id,
            profiles.c.extra_args,
            profiles.c.mmproj_path,
            profiles.c.draft_model_path,
        )
    ).all()
    for profile_id, extra_args, mmproj, draft in rows:
        restored = []
        if mmproj:
            restored.append(shlex.join(["--mmproj", mmproj]))
        if draft:
            restored.append(shlex.join(["-md", draft]))
        if restored:
            bind.execute(
                profiles.update()
                .where(profiles.c.id == profile_id)
                .values(extra_args=[*restored, *extra_args])
            )
    with op.batch_alter_table("profiles") as batch:
        batch.drop_column("draft_model_path")
        batch.drop_column("mmproj_path")
