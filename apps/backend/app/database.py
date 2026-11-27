from __future__ import annotations

import os
from collections.abc import Generator
from pathlib import Path
from typing import Any

from dotenv import load_dotenv
from sqlalchemy import JSON, String, create_engine
from sqlalchemy.dialects.postgresql import JSONB, UUID as PostgreSQLUUID
from sqlalchemy.engine import Engine
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import Session, sessionmaker

_APP_DIR = Path(__file__).resolve().parent
load_dotenv(_APP_DIR / ".env", override=False)
load_dotenv(_APP_DIR.parent / ".env", override=False)


# Allow optional SQLite dialect compilation for offline unit tests / local PC dev
# (Has zero effect when connected to PostgreSQL on PC or Jetson Nano)
@compiles(JSONB, "sqlite")
def _compile_jsonb_sqlite(type_: Any, compiler: Any, **kw: Any) -> str:
    return compiler.visit_JSON(JSON(), **kw)


@compiles(PostgreSQLUUID, "sqlite")
def _compile_uuid_sqlite(type_: Any, compiler: Any, **kw: Any) -> str:
    return compiler.visit_VARCHAR(String(36), **kw)


def normalize_database_url(url: str) -> str:
    """Ensure SQLAlchemy uses psycopg v3 driver when given standard postgres URLs."""
    if url.startswith("postgres://"):
        return "postgresql+psycopg://" + url[len("postgres://") :]
    if url.startswith("postgresql://"):
        return "postgresql+psycopg://" + url[len("postgresql://") :]
    return url


def get_database_url(database_url: str | None = None) -> str:
    url = database_url or os.getenv("DATABASE_URL")
    if not url:
        raise RuntimeError("DATABASE_URL must be set to connect to PostgreSQL")
    return normalize_database_url(url)


def create_database_engine(database_url: str | None = None) -> Engine:
    resolved = get_database_url(database_url)
    if resolved.startswith("sqlite"):
        return create_engine(resolved, connect_args={"check_same_thread": False})
    return create_engine(resolved, pool_pre_ping=True)


def create_session_factory(engine: Engine) -> sessionmaker[Session]:
    return sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)


def get_session_generator(
    session_factory: sessionmaker[Session],
) -> Generator[Session, None, None]:
    session = session_factory()
    try:
        yield session
    finally:
        session.close()
