"""Add secondary_reference column to valves table

Revision ID: 0002_valve_secondary_reference
Revises: 0001_initial_schema
Create Date: 2026-12-04 12:30:00+01:00
"""
from __future__ import annotations

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "0002_valve_secondary_reference"
down_revision: Union[str, Sequence[str], None] = "0001_initial_schema"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "valves",
        sa.Column(
            "secondary_reference",
            sa.String(length=100),
            nullable=True,
            comment="Legacy RV-XXXX / SN-XXXX / ROW-XXXX reference",
        ),
    )


def downgrade() -> None:
    op.drop_column("valves", "secondary_reference")
