from __future__ import annotations

import threading
from collections.abc import Generator

from sqlalchemy.orm import Session, sessionmaker

from app.database import create_database_engine, create_session_factory
from app.services.inference import EdgeInferenceEngine, get_inference_engine

_DB_LOCK = threading.Lock()
_SESSION_FACTORY: sessionmaker[Session] | None = None


def get_session_factory() -> sessionmaker[Session]:
    global _SESSION_FACTORY
    if _SESSION_FACTORY is None:
        with _DB_LOCK:
            if _SESSION_FACTORY is None:
                engine = create_database_engine()
                _SESSION_FACTORY = create_session_factory(engine)
    return _SESSION_FACTORY


def get_db() -> Generator[Session, None, None]:
    factory = get_session_factory()
    session = factory()
    try:
        yield session
    finally:
        session.close()


def get_ai_engine() -> EdgeInferenceEngine:
    return get_inference_engine()
