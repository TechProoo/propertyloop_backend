# Optional compatibility for the temporary API hostname

The production backend has been restored to:

```text
https://propertyloopbackend-production.up.railway.app
```

Keep that hostname on the existing API service. All new PropertyLoop builds
and clients should use it, with `/api` for HTTP API calls.

This forwarding service is optional: it can keep the temporary migration
hostname reachable for already installed Expo updates until those clients
receive an address correction. It does not duplicate the database, migration
process, credentials, or background workers.

## Railway setup, only if compatibility is needed

1. In the live backend's Railway project and environment, create a service from
   `TechProoo/propertyloop_backend`, branch `main`.
2. Set **Root Directory** to `/compat-proxy` and **Railway Config File** to
   `/compat-proxy/railway.json`. Use Dockerfile detection for build/start; do
   not copy the Nest API's start command.
3. Set `PORT=8080` and `BACKEND_PRIVATE_ORIGIN` to the live backend's private
   HTTP origin and actual listening port, without `/api`:

   ```text
   BACKEND_PRIVATE_ORIGIN=http://<existing-backend-service>.railway.internal:<backend-port>
   ```

   Use Railway reference variables for the actual service's private domain
   and port when available. Do not change the existing API service's port.
   Public upstreams are rejected to avoid loops and an extra public proxy hop.
4. Deploy and verify the `/api` health check reaches the live backend.
5. Generate a public domain on the forwarding service at target port `8080`.
   If available, assign it the temporary label `propertyloop-backend`. Keep
   the production hostname above on the existing backend.

After deployment, the original production address reaches the API directly,
and clients using the temporary hostname reach it through this forwarder.
If the temporary name is unavailable, ask Railway support to recover it.

Caddy preserves POST bodies, multipart uploads, cookies, authorization,
WebSockets, and Railway's forwarded client headers over the private hop.
Request-body access logging is disabled; error logs filter authorization,
cookies, and token query parameters.

## Verification

For each deployed hostname, check `GET /api` returns 200 and unauthenticated
`GET /api/auth/me` returns 401 JSON. Posting `{}` to `/api/auth/signup` should
return 400 validation errors without creating an account. Verify signup,
email verification, login, uploads, and chat from a phone as well.

With Caddy 2.11.8 installed, run this in the backend directory:

```sh
node compat-proxy/smoke.cjs
```

Alternatively set `CADDY_BIN` to the executable path. The test uses a local
fixture backend and checks raw bodies, uploads, tokens/cookies, forwarded
headers, error statuses, WebSockets, and token redaction. It does not connect
to the production database.
