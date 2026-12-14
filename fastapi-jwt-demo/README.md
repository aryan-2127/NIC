# Two-service FastAPI JWT demo

This project runs two independent FastAPI servers:

- **App A (`localhost:8001`)** authenticates users and calls public APIs plus App B.
- **App B (`localhost:8002`)** verifies the same JWT and protects downstream data by role.

The public API requests go to JSONPlaceholder. `/aggregate` makes two public requests and one App B request concurrently; App B also concurrently fetches two public resources. Those routes return `502` if an upstream HTTP request fails.

## Sample accounts

| Username | Password | Role |
| --- | --- | --- |
| `alice` | `alice123` | `user` |
| `admin` | `admin123` | `admin` |

The credentials are demo-only. Both services load the same `JWT_SECRET` and `JWT_ALGORITHM` from the project root `.env`. Change the secret before using this outside local development, and keep the same secret for both apps.

## 1. Install dependencies

Open PowerShell in the project directory (the folder containing this README) and run:

```powershell
py -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
```

If PowerShell blocks virtual environment activation, run `Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass` in that terminal, then activate again. Keep this terminal open.

## 2. Start both servers

Open **two PowerShell terminals** in the project directory and activate the environment in each:

```powershell
.\.venv\Scripts\Activate.ps1
```

In terminal 1 start App B:

```powershell
python -m uvicorn app_b.main:app --host 0.0.0.0 --port 8002
```

In terminal 2 start App A:

```powershell
python -m uvicorn app_a.main:app --host 0.0.0.0 --port 8001
```

Leave both terminals running. You can also open `http://localhost:8001/docs` and `http://localhost:8002/docs` for Swagger UI.

## 3. Test with PowerShell

Run the commands below in a **third PowerShell terminal**. `Invoke-RestMethod` displays JSON for successful responses. For expected error responses, the `catch` blocks print the HTTP status code.

### Health endpoints — expect `200` twice

```powershell
Invoke-RestMethod http://localhost:8001/health
Invoke-RestMethod http://localhost:8002/health
```

Each response includes a service name, port, and `status: ok`.

### Login — expect `200`, then inspect token and role

```powershell
$userLogin = Invoke-RestMethod -Method Post -Uri http://localhost:8001/login -ContentType 'application/json' -Body '{"username":"alice","password":"alice123"}'
$userLogin
$userToken = $userLogin.access_token
```

The response has `access_token`, `token_type` (`Bearer`) and role (`user`). Invalid credentials should return `401`:

```powershell
try { Invoke-RestMethod -Method Post -Uri http://localhost:8001/login -ContentType 'application/json' -Body '{"username":"alice","password":"wrong"}' } catch { [int]$_.Exception.Response.StatusCode }
```

### Missing token — expect `401`

```powershell
try { Invoke-RestMethod http://localhost:8001/aggregate } catch { [int]$_.Exception.Response.StatusCode }
try { Invoke-RestMethod http://localhost:8002/protected-data } catch { [int]$_.Exception.Response.StatusCode }
```

### User access — expect `200` for protected data, `403` for admin-only

App B direct call proves it accepts Alice's valid `user` token:

```powershell
Invoke-RestMethod -Uri http://localhost:8002/protected-data -Headers @{ Authorization = "Bearer $userToken" }
```

App A's aggregate route proves the App A → App B forwarding and aggregates two other public API results. Expect `200` when the internet and JSONPlaceholder are reachable:

```powershell
Invoke-RestMethod -Uri http://localhost:8001/aggregate -Headers @{ Authorization = "Bearer $userToken" }
```

Alice cannot use the App A admin proxy; expect `403`:

```powershell
try { Invoke-RestMethod -Uri http://localhost:8001/admin-proxy -Headers @{ Authorization = "Bearer $userToken" } } catch { [int]$_.Exception.Response.StatusCode }
```

The App B route enforces the role independently as well; direct call with Alice also expects `403`:

```powershell
try { Invoke-RestMethod -Uri http://localhost:8002/admin-only -Headers @{ Authorization = "Bearer $userToken" } } catch { [int]$_.Exception.Response.StatusCode }
```

### Admin access — expect `200` on both admin routes

```powershell
$adminLogin = Invoke-RestMethod -Method Post -Uri http://localhost:8001/login -ContentType 'application/json' -Body '{"username":"admin","password":"admin123"}'
$adminToken = $adminLogin.access_token
Invoke-RestMethod -Uri http://localhost:8001/admin-proxy -Headers @{ Authorization = "Bearer $adminToken" }
Invoke-RestMethod -Uri http://localhost:8002/admin-only -Headers @{ Authorization = "Bearer $adminToken" }
```

The first call demonstrates the App A → App B admin route and returns restricted admin data. The second calls App B directly.

### CORS preflight — expect `200` and CORS response headers

Run both to check that each app independently handles the browser preflight. Look for `access-control-allow-origin: http://localhost:3000`, `access-control-allow-credentials: true`, and allowed method/header values:

```powershell
curl.exe -i -X OPTIONS http://localhost:8001/aggregate -H "Origin: http://localhost:3000" -H "Access-Control-Request-Method: GET" -H "Access-Control-Request-Headers: Authorization"
curl.exe -i -X OPTIONS http://localhost:8002/protected-data -H "Origin: http://localhost:3000" -H "Access-Control-Request-Method: GET" -H "Access-Control-Request-Headers: Authorization"
```

CORS is a browser policy. These `OPTIONS` commands inspect the response headers; the service-to-service calls are ordinary HTTP requests and use JWT authorization.

## 4. Test with curl (bash, macOS/Linux/Git Bash)

Health checks and missing-token `401`:

```bash
curl -i http://localhost:8001/health
curl -i http://localhost:8002/health
curl -i http://localhost:8001/aggregate
curl -i http://localhost:8002/protected-data
```

Login as Alice, then copy `access_token` from the JSON response into `TOKEN`:

```bash
curl -s -X POST http://localhost:8001/login \
  -H 'Content-Type: application/json' \
  -d '{"username":"alice","password":"alice123"}'
TOKEN='paste-access-token-here'
```

User protected-data request and end-to-end aggregate should return `200`. Both admin routes should return `403` for this user token:

```bash
curl -i http://localhost:8002/protected-data -H "Authorization: Bearer $TOKEN"
curl -i http://localhost:8001/aggregate -H "Authorization: Bearer $TOKEN"
curl -i http://localhost:8001/admin-proxy -H "Authorization: Bearer $TOKEN"
curl -i http://localhost:8002/admin-only -H "Authorization: Bearer $TOKEN"
```

Log in as admin, copy that token, and check that both admin routes return `200`:

```bash
curl -s -X POST http://localhost:8001/login \
  -H 'Content-Type: application/json' \
  -d '{"username":"admin","password":"admin123"}'
ADMIN_TOKEN='paste-admin-access-token-here'
curl -i http://localhost:8001/admin-proxy -H "Authorization: Bearer $ADMIN_TOKEN"
curl -i http://localhost:8002/admin-only -H "Authorization: Bearer $ADMIN_TOKEN"
```

Preflight for both apps:

```bash
curl -i -X OPTIONS http://localhost:8001/aggregate \
  -H 'Origin: http://localhost:3000' \
  -H 'Access-Control-Request-Method: GET' \
  -H 'Access-Control-Request-Headers: Authorization'
curl -i -X OPTIONS http://localhost:8002/protected-data \
  -H 'Origin: http://localhost:3000' \
  -H 'Access-Control-Request-Method: GET' \
  -H 'Access-Control-Request-Headers: Authorization'
```

## 5. Test in Postman

Create requests using the URLs above. For **POST `/login`**, choose **Body → raw → JSON**, enter one of the sample credential objects, and send. Copy `access_token` from the response.

For protected routes, choose **Authorization → Bearer Token** and paste the token (without typing the word `Bearer`; Postman adds it). Try these cases:

| Request | Token | Expected |
| --- | --- | --- |
| `GET /health` on either app | none | `200` |
| `GET http://localhost:8001/aggregate` | none | `401` |
| `GET http://localhost:8002/protected-data` | none | `401` |
| `GET http://localhost:8002/protected-data` | Alice | `200` |
| `GET http://localhost:8001/aggregate` | Alice | `200` if public APIs are reachable |
| `GET /admin-proxy` on App A | Alice | `403` |
| `GET /admin-only` on App B | Alice | `403` |
| `GET /admin-proxy` on App A | Admin | `200` |
| `GET /admin-only` on App B | Admin | `200` |

To inspect a preflight, create an **OPTIONS** request to `http://localhost:8001/aggregate` and another to `http://localhost:8002/protected-data`. Add headers `Origin: http://localhost:3000`, `Access-Control-Request-Method: GET`, and `Access-Control-Request-Headers: Authorization`. Send and inspect the response headers for the allowed origin, credentials, methods, and headers.

## Troubleshooting

- `401` means the token was missing, malformed, expired, or signed with a different `JWT_SECRET`/algorithm.
- `403` means the token is valid but its role is not allowed for that route.
- `502` from `/aggregate` or `/protected-data` usually means an external API could not be reached or returned an error. Check internet access and retry.
- If App A cannot reach App B, confirm App B is running on port `8002` and `.env` contains `APP_B_URL=http://localhost:8002`.

## First-time setup from a GitHub checkout

The real `.env` file is local-only and is excluded from Git. After cloning, create it from the sample:

```powershell
Copy-Item .env.example .env
```

Open `.env` and set `JWT_SECRET` to a long random value. Both services read this same file. Do not commit `.env` or share its secret. See [PRESENTATION.md](PRESENTATION.md) for a ready-to-read demo script and exact Postman sequence.

## GitHub files

- `.env.example` documents required settings without a real secret.
- `.gitignore` excludes `.env`, the virtual environment, Python caches, and editor/OS files.
- `PRESENTATION.md` explains the demo flow and expected responses.

### =>Project workflow, step by step

Use the project in `E:\ARYAN\NIC\fastapi-jwt-demo`. Its `start_project.bat` starts both apps. App A runs on port `8001`; App B runs on port `8002`.

### 1. Start the apps

Double-click `start_project.bat`. It opens two app windows:

- **App B** waits for requests on port `8002`.
- **App A** waits for requests on port `8001`.

Keep both windows open. You can visit `/docs` for either app to try its API routes in a browser.

### 2. Log in through App A

In Postman, send a `POST` request to:

```text
http://localhost:8001/login
```

Include Alice’s credentials in the JSON body:

```json
{
  "username": "alice",
  "password": "alice123"
}
```

App A checks the username and password. If they match, it creates a signed JWT and returns it as `access_token`.

Think of this token as a temporary pass. It says who logged in and what role they have. Alice’s role is `user`.

### 3. Send Alice’s token with a protected request

In Postman, open **Authorization**, choose **Bearer Token**, and paste Alice’s `access_token` into the Token field.

Now send:

```text
GET http://localhost:8001/aggregate
```

Postman sends Alice’s token along with the request. The token tells App A who is calling.

### 4. App A checks the token

Before running the `/aggregate` route, App A’s authentication code checks the token:

- Is a token present?
- Is its signature valid?
- Has it expired?
- Does it contain a recognized role?

If there’s no valid token, App A responds **401 Unauthorized** and stops there.

### 5. App A gathers data

Once the token passes validation, App A starts three requests at the same time:

1. Fetch a todo from JSONPlaceholder.
2. Fetch a user from JSONPlaceholder.
3. Call App B’s `/protected-data` route.

When calling App B, App A forwards Alice’s same token in the `Authorization` header. App A does this server to server.

### 6. App B checks Alice’s token too

App B independently validates the forwarded token. It doesn’t just assume that App A’s request is allowed.

Alice has the `user` role, which is allowed for `/protected-data`, so App B starts two public API requests of its own:

1. Fetch a post.
2. Fetch a comment.

App B combines those results with Alice’s verified identity and returns them to App A.

### 7. App A combines everything

App A receives App B’s response and combines it with its two JSONPlaceholder results. Postman displays the final JSON response.

In the response body, look for:

```text
app_b → verified_user
```

That section shows that App B checked the token and identified Alice as a `user`.

### 8. See the role check reject Alice

Keep Alice’s token and send:

```text
GET http://localhost:8001/admin-proxy
```

App A sees that Alice is authenticated, but her role is `user`; this route requires `admin`. So App A responds **403 Forbidden** and does not forward the request.

App B also has an admin-only route, `/admin-only`. Alice’s token should get **403** there too.

### 9. Try the admin flow

Log in again through App A, this time with:

```json
{
  "username": "admin",
  "password": "admin123"
}
```

Use the new token in Postman. It has the `admin` role.

Now `/admin-proxy` on App A should succeed. App A forwards the admin token to App B’s `/admin-only` route, App B validates it, and the restricted data comes back through App A. Expect **200 OK**.

### What the status codes mean

- **200** — request succeeded.
- **401** — token is missing, invalid, or expired.
- **403** — token is valid, but its role cannot access that route.
- **502** — an external API call failed.

The main path is:

```text
Postman → App A → App B → App A → Postman
```
