# Restore the old API hostname

This service forwards the old Railway hostname to the existing backend over
Railway's private network. The existing backend and its current public hostname
keep running. No database, credentials, migration process, or background workers
are duplicated here.

Railway permits one generated hostname per service. Renaming the current API
hostname alone would disconnect clients that already use it. Use this separate
forwarding service to keep both addresses working.

## Railway setup

1. In the same Railway project and environment as the live backend, create a
   service from `TechProoo/propertyloop_backend`, branch `main`.
2. Set its **Root Directory** to `/compat-proxy` and its **Railway Config File**
   to `/compat-proxy/railway.json`. Dockerfile detection provides the build and
   start command; do not copy the Nest API's start command.
3. Set `PORT=8080` and `BACKEND_PRIVATE_ORIGIN` to the existing backend's private
   HTTP origin, including the port on which Nest actually listens. For example:

   ```text
   BACKEND_PRIVATE_ORIGIN=http://<existing-backend-service>.railway.internal:<backend-port>
   ```

   Use Railway reference variables for the real service's private domain and
   `PORT` when available. Check its current listening/target port instead of
   changing the backend's port. Do not include `/api` in this origin; the proxy
   preserves the original request path. A public upstream is deliberately
   rejected so there is no routing loop or second public proxy hop.
4. Deploy. The `/api` health check must reach the existing backend successfully.
5. Generate a public domain on **this forwarding service**, using target port
   `8080`, and edit its domain
   label to `propertyloopbackend-production`, if Railway makes that name
   available. Keep `propertyloop-backend.up.railway.app` on the existing backend.
   If Railway reports that the old hostname is unavailable, ask Railway support
   to recover it; we cannot edit DNS for `up.railway.app` ourselves.

This makes both addresses reach the same backend and database:

```text
propertyloopbackend-production.up.railway.app -> forwarding service -> live API
propertyloop-backend.up.railway.app --------------------------------> live API
```

Caddy forwards POST bodies, multipart uploads, cookies, authorization headers,
and WebSocket upgrades. The proxy preserves Railway's forwarded client headers
over the private hop so the backend's client IP rate limits remain meaningful.
No request-body access logging is enabled. Error logs filter authorization,
cookies, and token query parameters used by chat connections.

## Verify before declaring recovery complete

Check both hostnames:

- `GET /api` returns HTTP 200 from the existing backend.
- `GET /api/auth/me` without credentials returns HTTP 401 JSON.
- `POST /api/auth/signup` with `{}` returns HTTP 400 validation errors and
  creates no account.
- Verify real signup/email verification, login, uploads, and chat from a phone.

Keep both published hostnames for as long as installed clients depend on them.
After the old address is live, it can remain the preferred address for future
builds; coordinate that configuration change with the mobile release check.
Restoring it also repairs fresh installations of store binaries that embed it.

## Local verification

With Caddy 2.11.8 installed:

```sh
node compat-proxy/smoke.cjs
```

Or set `CADDY_BIN` to the Caddy executable path. The smoke test uses a local
fixture backend; it checks raw POST bodies, tokens/cookies, forwarded client
headers, error status preservation, a WebSocket exchange, and token redaction. It does not
connect to the production database.
