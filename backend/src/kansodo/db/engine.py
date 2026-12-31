from sqlalchemy import Engine, create_engine
from sqlalchemy.engine import make_url
from sqlalchemy.orm import DeclarativeBase


class Base(DeclarativeBase):
    pass


def make_engine(database_url: str, *, migration: bool = False) -> Engine:
    if migration:
        return create_engine(database_url, pool_pre_ping=True, hide_parameters=True)

    url = make_url(database_url)
    # Bound waits on the API pool and on PostgreSQL, including account advisory
    # locks. Keep explicit connection settings (e.g. a schema or shorter timeout).
    options = "-c statement_timeout=10s -c lock_timeout=5s"
    if url.query.get("options"):
        options += f" {url.query['options']}"
    return create_engine(
        url,
        pool_pre_ping=True,
        pool_timeout=5,
        hide_parameters=True,
        connect_args={"connect_timeout": url.query.get("connect_timeout", 5), "options": options},
    )
