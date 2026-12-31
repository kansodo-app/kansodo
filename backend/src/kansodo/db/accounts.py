from sqlalchemy import exists, select, text
from sqlalchemy.orm import Session

from kansodo.db.models import AccountDeletion, DeletedAccount


def lock_owner(session: Session, owner: str) -> None:
    session.execute(
        text("SELECT pg_advisory_xact_lock(hashtextextended(:owner, 0))"), {"owner": owner}
    )


def blocked(session: Session, owner: str) -> bool:
    # One snapshot, including when the worker atomically replaces the block with a marker.
    return session.scalar(
        select(
            exists().where(AccountDeletion.owner_id == owner)
            | exists().where(DeletedAccount.owner_id == owner)
        )
    )
