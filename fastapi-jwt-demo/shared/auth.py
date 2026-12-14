"""Shared JWT helpers and FastAPI authentication/authorization dependencies."""
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Callable, Iterable

import jwt
from dotenv import load_dotenv
from fastapi import Depends, HTTPException
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

# Load the project-level .env regardless of which app is launched as the cwd.
load_dotenv(Path(__file__).resolve().parents[1] / ".env")

import os

JWT_SECRET = os.getenv("JWT_SECRET", "replace-this-with-a-long-random-secret")
JWT_ALGORITHM = os.getenv("JWT_ALGORITHM", "HS256")
_bearer = HTTPBearer(auto_error=False)


def create_access_token(subject: str, role: str, expires_minutes: int = 60) -> str:
    if role not in {"user", "admin"}:
        raise ValueError("role must be 'user' or 'admin'")
    now = datetime.now(timezone.utc)
    payload = {
        "sub": subject,
        "role": role,
        "iat": now,
        "exp": now + timedelta(minutes=expires_minutes),
    }
    return jwt.encode(payload, JWT_SECRET, algorithm=JWT_ALGORITHM)


async def get_current_user(
    credentials: HTTPAuthorizationCredentials | None = Depends(_bearer),
) -> dict:
    if credentials is None or credentials.scheme.lower() != "bearer":
        raise HTTPException(status_code=401, detail="Bearer token required", headers={"WWW-Authenticate": "Bearer"})
    try:
        payload = jwt.decode(credentials.credentials, JWT_SECRET, algorithms=[JWT_ALGORITHM])
        subject = payload.get("sub")
        role = payload.get("role")
        if not subject or role not in {"user", "admin"}:
            raise jwt.InvalidTokenError("Required claims are missing or invalid")
        return {"username": subject, "role": role}
    except jwt.PyJWTError as exc:
        raise HTTPException(status_code=401, detail="Invalid or expired token", headers={"WWW-Authenticate": "Bearer"}) from exc


def require_role(allowed_roles: Iterable[str]) -> Callable:
    allowed = frozenset(allowed_roles)

    async def role_dependency(user: dict = Depends(get_current_user)) -> dict:
        if user["role"] not in allowed:
            raise HTTPException(status_code=403, detail="Insufficient permissions")
        return user

    return role_dependency
