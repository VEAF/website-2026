from sqlalchemy import Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base


class DiscordRoleMapping(Base):
    """A Discord role (by id) that grants one website role to the members who hold it."""

    __tablename__ = "discord_role_mapping"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    discord_role_id: Mapped[str] = mapped_column(String(32), nullable=False, unique=True)
    # Shown in the admin only: Discord role names are free text and can change
    label: Mapped[str] = mapped_column(String(100), nullable=False, default="")
    role: Mapped[str] = mapped_column(String(64), nullable=False)
