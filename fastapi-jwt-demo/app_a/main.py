"""App A: authentication and API orchestration service (port 8001)."""
import asyncio
import os
from pathlib import Path

import httpx
from dotenv import load_dotenv
from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from shared.auth import create_access_token, get_current_user, require_role

load_dotenv(Path(__file__).resolve().parents[1] / ".env")
APP_B_URL = os.getenv("APP_B_URL", "http://localhost:8002").rstrip("/")
PUBLIC_URLS = {
    "todo": "https://jsonplaceholder.typicode.com/todos/1",
    "user": "https://jsonplaceholder.typicode.com/users/1",
}
ACCOUNTS = {
    "admin": {"password": "admin123", "role": "admin"},
    "alice": {"password": "alice123", "role": "user"},
}

app = FastAPI(title="App A - Auth & Orchestrator")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:8001", "http://localhost:8002", "http://localhost:3000"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


class LoginRequest(BaseModel):
    username: str
    password: str


async def fetch_json(client: httpx.AsyncClient, url: str):
    response = await client.get(url)
    response.raise_for_status()
    return response.json()


async def fetch_response(client: httpx.AsyncClient, url: str, headers: dict):
    return await client.get(url, headers=headers)


@app.get("/health")
async def health():
    return {"service": "app_a", "port": 8001, "status": "ok"}


@app.post("/login")
async def login(body: LoginRequest):
    account = ACCOUNTS.get(body.username)
    if account is None or body.password != account["password"]:
        raise HTTPException(status_code=401, detail="Invalid username or password")
    token = create_access_token(body.username, account["role"])
    return {"access_token": token, "token_type": "Bearer", "role": account["role"]}


@app.get("/aggregate")
async def aggregate(request: Request, current_user: dict = Depends(require_role(["user", "admin"]))):
    authorization = request.headers.get("authorization", "")
    timeout = httpx.Timeout(10.0)
    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            todo, public_user, downstream = await asyncio.gather(
                fetch_json(client, PUBLIC_URLS["todo"]),
                fetch_json(client, PUBLIC_URLS["user"]),
                fetch_response(client, f"{APP_B_URL}/protected-data", {"Authorization": authorization}),
            )
        downstream.raise_for_status()
        return {"requested_by": current_user, "public_apis": {"todo": todo, "user": public_user}, "app_b": downstream.json()}
    except httpx.HTTPError as exc:
        raise HTTPException(status_code=502, detail=f"Upstream API request failed: {exc}") from exc


@app.get("/admin-proxy")
async def admin_proxy(request: Request, current_user: dict = Depends(require_role(["admin"]))):
    authorization = request.headers.get("authorization", "")
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            response = await client.get(f"{APP_B_URL}/admin-only", headers={"Authorization": authorization})
            response.raise_for_status()
        return {"requested_by": current_user, "app_b": response.json()}
    except httpx.HTTPStatusError as exc:
        raise HTTPException(status_code=exc.response.status_code, detail="Downstream admin request was rejected") from exc
    except httpx.HTTPError as exc:
        raise HTTPException(status_code=502, detail=f"Downstream API request failed: {exc}") from exc

