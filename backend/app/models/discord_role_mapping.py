from sqlalchemy import Integer, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base


class DiscordRoleMapping(Base):
    """A Discord role (by id) that grants a website role to the members who hold it."""

    __tablename__ = "discord_role_mapping"
    # One Discord role may give several website roles; only the exact pair is unique
    __table_args__ = (UniqueConstraint("discord_role_id", "role", name="uq_discord_role_mapping_role_pair"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    discord_role_id: Mapped[str] = mapped_column(String(32), nullable=False)
    # Shown in the admin only: Discord role names are free text and can change
    label: Mapped[str] = mapped_column(String(100), nullable=False, default="")
    role: Mapped[str] = mapped_column(String(64), nullable=False)
