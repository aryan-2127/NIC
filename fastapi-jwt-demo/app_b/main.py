"""App B: protected downstream API service (port 8002)."""
import asyncio

import httpx
from fastapi import Depends, FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware

from shared.auth import get_current_user, require_role

PUBLIC_URLS = {
    "post": "https://jsonplaceholder.typicode.com/posts/1",
    "comment": "https://jsonplaceholder.typicode.com/comments/1",
}

app = FastAPI(title="App B - Protected Downstream Service")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:8001", "http://localhost:8002", "http://localhost:3000"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


async def fetch_json(client: httpx.AsyncClient, url: str):
    response = await client.get(url)
    response.raise_for_status()
    return response.json()


@app.get("/health")
async def health():
    return {"service": "app_b", "port": 8002, "status": "ok"}


@app.get("/protected-data")
async def protected_data(current_user: dict = Depends(require_role(["user", "admin"]))):
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            post, comment = await asyncio.gather(
                fetch_json(client, PUBLIC_URLS["post"]),
                fetch_json(client, PUBLIC_URLS["comment"]),
            )
        return {"verified_user": current_user, "public_apis": {"post": post, "comment": comment}}
    except httpx.HTTPError as exc:
        raise HTTPException(status_code=502, detail=f"Upstream API request failed: {exc}") from exc


@app.get("/admin-only")
async def admin_only(current_user: dict = Depends(require_role(["admin"]))):
    return {"verified_admin": current_user, "restricted_data": {"message": "Admin access granted", "secret_code": "ADMIN-AREA-OK"}}
