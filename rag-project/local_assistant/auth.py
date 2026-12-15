"""JWT authentication (AuthN) and role-based authorization (AuthZ) for the web API."""

from __future__ import annotations

import logging
import secrets
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

import jwt
from fastapi import Depends, HTTPException, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from passlib.context import CryptContext

from .config import AssistantConfig

logger = logging.getLogger(__name__)

# Demo accounts used when APP_USERS is not set: alice (user) and admin (admin).
DEFAULT_USERS = "alice:alice123:user,admin:admin123:admin"
VALID_ROLES = {"user", "admin"}

_pwd_context = CryptContext(schemes=["bcrypt"], deprecated="auto")


@dataclass(frozen=True)
class User:
    """An authenticated principal extracted from a verified JWT."""

    username: str
    role: str


def _parse_users(raw: str) -> dict[str, tuple[str, str]]:
    """Parse ``name:password:role,...`` into ``{username: (bcrypt_hash, role)}``."""
    users: dict[str, tuple[str, str]] = {}
    for entry in [piece.strip() for piece in raw.split(",") if piece.strip()]:
        parts = entry.split(":")
        if len(parts) != 3:
            raise ValueError(
                f"Invalid APP_USERS entry {entry!r}; expected 'name:password:role'."
            )
        username, password, role = parts[0].strip(), parts[1], parts[2].strip().lower()
        if not username or not password:
            raise ValueError(f"Invalid APP_USERS entry {entry!r}; empty username/password.")
        if role not in VALID_ROLES:
            raise ValueError(
                f"Invalid APP_USERS entry {entry!r}; role must be one of {sorted(VALID_ROLES)}."
            )
        users[username] = (_pwd_context.hash(password), role)
    return users


class AuthContext:
    """Holds JWT settings and the user table; issues and verifies access tokens."""

    def __init__(self, config: AssistantConfig) -> None:
        secret = config.jwt_secret
        if not secret:
            secret = secrets.token_hex(32)
            logger.warning(
                "JWT_SECRET is not set; using an ephemeral random secret "
                "(all tokens become invalid after a restart)."
            )
        self.secret = secret
        self.algorithm = config.jwt_algorithm
        self.expire_minutes = config.jwt_expire_minutes
        self.users = _parse_users(config.app_users or DEFAULT_USERS)

    def authenticate(self, username: str, password: str) -> User | None:
        """Verify credentials and return the matching user, or None on failure."""
        record = self.users.get(username)
        if record is None:
            return None
        pw_hash, role = record
        try:
            ok = _pwd_context.verify(password, pw_hash)
        except ValueError:
            ok = False
        return User(username=username, role=role) if ok else None

    def create_access_token(self, user: User) -> str:
        """Sign a new JWT access token for ``user``."""
        now = datetime.now(timezone.utc)
        payload = {
            "sub": user.username,
            "role": user.role,
            "iat": now,
            "exp": now + timedelta(minutes=self.expire_minutes),
        }
        return jwt.encode(payload, self.secret, algorithm=self.algorithm)

    def decode_access_token(self, token: str) -> User:
        """Validate a JWT and return its subject; raises HTTPException(401) on any failure."""
        try:
            payload = jwt.decode(token, self.secret, algorithms=[self.algorithm])
        except jwt.ExpiredSignatureError:
            raise HTTPException(status_code=401, detail="Token expired.") from None
        except jwt.InvalidTokenError:
            raise HTTPException(status_code=401, detail="Invalid token.") from None
        username = str(payload.get("sub", ""))
        role = str(payload.get("role", ""))
        if username not in self.users or role not in VALID_ROLES or self.users[username][1] != role:
            raise HTTPException(status_code=401, detail="Token subject is unknown.")
        return User(username=username, role=role)


# auto_error=False so we can raise a precise 401 instead of HTTPBearer's default 403.
security = HTTPBearer(auto_error=False)


async def get_current_user(
    request: Request,
    credentials: HTTPAuthorizationCredentials | None = Depends(security),
) -> User:
    """FastAPI dependency: require a valid ``Authorization: Bearer <JWT>`` token.

    Returns 401 if the token is missing, malformed, expired, or has an invalid signature.
    """
    auth: AuthContext = request.app.state.auth
    if credentials is None or not credentials.credentials:
        raise HTTPException(
            status_code=401,
            detail="Missing bearer token.",
            headers={"WWW-Authenticate": "Bearer"},
        )
    return auth.decode_access_token(credentials.credentials)


def require_roles(*roles: str):
    """FastAPI dependency factory: require the authenticated user to hold one of ``roles``.

    Returns 403 when the user is authenticated but lacks the required role.
    """

    role_set = set(roles)

    async def role_checker(user: User = Depends(get_current_user)) -> User:
        if user.role not in role_set:
            raise HTTPException(
                status_code=403,
                detail=(
                    f"Insufficient permissions: role '{user.role}' requires "
                    f"one of {sorted(role_set)}."
                ),
            )
        return user

    return role_checker


def require_role(*roles: str):
    """Alias with the singular name used by the API route declarations."""
    return require_roles(*roles)
