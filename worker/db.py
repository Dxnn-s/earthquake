"""Simple connection pool for the worker."""
from __future__ import annotations

import os
from contextlib import contextmanager
from typing import Iterator

import psycopg2
import psycopg2.extras
import psycopg2.pool
from dotenv import load_dotenv

load_dotenv()

DATABASE_URL = os.getenv("DATABASE_URL")

if not DATABASE_URL:
    raise RuntimeError("DATABASE_URL must be set for worker ingestion")

pool = psycopg2.pool.SimpleConnectionPool(
    1, 5, dsn=DATABASE_URL, cursor_factory=psycopg2.extras.RealDictCursor
)


@contextmanager
def get_conn() -> Iterator[psycopg2.extensions.connection]:
    conn = pool.getconn()
    try:
        yield conn
    finally:
        pool.putconn(conn)
