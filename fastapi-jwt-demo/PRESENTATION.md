# Presentation Guide: Two FastAPI Apps with JWT and Roles

## Short project introduction

> This project contains two separate FastAPI services. App A runs on port 8001 and handles login and orchestration. App B runs on port 8002 and provides protected downstream data. Both apps validate the same signed JWT, so App A can pass a user's identity and role securely to App B.

## Before presenting

1. Start App B and App A in separate terminals. Keep both running.
2. Open Postman and make sure the requests below use `localhost` exactly as shown.
3. Have the sample credentials ready: Alice is `alice` / `alice123`; admin is `admin` / `admin123`.
4. Do not show or share your `.env` secret. The `.env` file is ignored by Git. Publish `.env.example` instead.
5. `/aggregate` and `/protected-data` call JSONPlaceholder, so the internet must be available for those live examples.

## Suggested 5-minute presentation script

### 1. Explain the architecture

Show the project folders and say:

> `app_a/main.py` contains the login and orchestration API. `app_b/main.py` contains downstream protected routes. `shared/auth.py` keeps token creation, token validation, and role checks in one reusable place. The same secret in `.env` lets both apps verify tokens created by App A.

Point out the two terminal windows: App B is on port `8002`; App A is on port `8001`.

### 2. Prove both services are running

In Postman, send:

- `GET http://localhost:8001/health`
- `GET http://localhost:8002/health`

Say:

> Each service has its own health route, so we can check them independently.

Expected result: both return `200`; their response bodies identify their service and port.

### 3. Log in as Alice

Send `POST http://localhost:8001/login` with **Body → raw → JSON**:

```json
{
  "username": "alice",
  "password": "alice123"
}
```

Say:

> App A checks the sample account and returns a signed access token. The token contains a subject, role, and expiration time. I use it as a Bearer token on protected requests.

Expected result: `200`, `role` is `user`, and the response includes `access_token`.

In each protected Postman request, select **Authorization → Bearer Token** and paste the token into the **Token** field. Postman adds the `Bearer` prefix. Keep this token private during a public presentation.

### 4. Show authentication is required

Send `GET http://localhost:8001/aggregate` without a token (Authorization set to **No Auth**).

Say:

> This route is protected. Without a token, the reusable authentication dependency rejects the request before the route work begins.

Expected result: `401 Unauthorized`.

You can make the same check with `GET http://localhost:8002/protected-data` and no token; it should also return `401`.

### 5. Show App A calling App B

With Alice's Bearer token, send:

- `GET http://localhost:8002/protected-data`
- `GET http://localhost:8001/aggregate`

Say:

> App B validates Alice's token itself and returns her verified identity with two public API results. App A's aggregate route concurrently fetches two public APIs and calls App B, forwarding the original Authorization header. It combines all the results into one response.

Expected result: both return `200` when JSONPlaceholder is reachable. In the aggregate response, point out `requested_by`, the `public_apis` object, and `app_b.verified_user`. The response also includes App B's `post` and `comment` data.

### 6. Show role-based authorization

With Alice's token, send:

- `GET http://localhost:8001/admin-proxy`
- `GET http://localhost:8002/admin-only`

Say:

> Alice has a valid token, so this is not an authentication failure. Her role is `user`, and these routes require `admin`; therefore, the authorization dependency returns `403 Forbidden`.

Expected result: both return `403`.

### 7. Show successful admin access across both apps

Send another login request to `POST http://localhost:8001/login` using:

```json
{
  "username": "admin",
  "password": "admin123"
}
```

Replace the token in Postman's Authorization tab with this new `access_token`. Then send:

- `GET http://localhost:8001/admin-proxy`
- `GET http://localhost:8002/admin-only`

Say:

> This token has the admin role. App A allows the proxy request and forwards the same token to App B. App B verifies the signature and role independently before returning restricted data.

Expected result: both return `200`; the App A proxy response contains App B's restricted admin response.

### 8. Show CORS preflight

Send an `OPTIONS` request to each URL:

- `http://localhost:8001/aggregate`
- `http://localhost:8002/protected-data`

For each request add these headers:

| Header | Value |
| --- | --- |
| `Origin` | `http://localhost:3000` |
| `Access-Control-Request-Method` | `GET` |
| `Access-Control-Request-Headers` | `Authorization` |

Say:

> Browsers send a preflight to check whether a website origin may make a cross-origin request. CORSMiddleware handles these OPTIONS requests and returns the allowed origin, credentials, methods, and headers.

Expected result: a successful response (normally `200`) with `access-control-allow-origin: http://localhost:3000`, `access-control-allow-credentials: true`, and allow-method/header response headers.

## Results to summarize

| Feature demonstrated | Expected result |
| --- | --- |
| Independent health routes | `200` on both apps |
| Valid login | `200` and JWT returned |
| Missing token | `401` |
| Alice on protected data / aggregate | `200` |
| Alice on admin-only / admin-proxy | `403` |
| Admin on admin-only / admin-proxy | `200` |
| CORS preflight | successful response with CORS headers |

## If the live demo has a problem

- `401`: check that the request includes a fresh token under **Authorization → Bearer Token**.
- `403`: the token is valid but the route needs the admin role. Log in as admin for the admin success check.
- `502`: the app could not reach an external API. Check internet access and retry; explain that the project intentionally reports upstream failures as `502`.
- Connection refused: make sure both app terminals are still running on ports `8001` and `8002`.
