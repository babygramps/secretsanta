# Secret Santa

A self-contained, zero-backend Secret Santa organizer and private reveal page hosted at <https://bigdogflip.com/secretsanta>.

## Deployment

Production runs on Serverdude under Coolify using the `Dockerfile` in this repository (`nginxinc/nginx-unprivileged:1.27-alpine`, port `3000`).

- Serves `index.html` at `/secretsanta`, `/secretsanta/`, and `/`
- Serves `200 ok` at `/healthz` (`127.0.0.1:3000`) for Coolify health checks
- Runs on destination network `app-bigdog` with network alias `secretsanta`
- Routed via the `bigdogflip-serverdude` Cloudflare tunnel (`bigdogflip.com/secretsanta*` -> `http://secretsanta:3000`)
