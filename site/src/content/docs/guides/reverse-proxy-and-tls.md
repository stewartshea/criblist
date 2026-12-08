---
title: Reverse proxy & TLS
description: Put CribList behind a domain with Caddy, Traefik or nginx.
---

CribList speaks plain HTTP on ports `3010` (API) and `3011` (web). Terminating
TLS is the job of a reverse proxy in front of it.

## What to set

Three values, and getting them wrong is the usual reason a proxied CribList
appears to work but cannot sign in.

| Variable | Value behind a proxy |
| --- | --- |
| `ALLOWED_HOSTS` | Your public hostname, e.g. `criblist.example.com`. Defaults to `localhost`; bare IPs are always allowed. |
| `API_PROXY_TARGET` | Where the **web container** forwards `/api`. Inside Compose: `http://api:3010`. |
| `PUBLIC_URL` | The public origin, e.g. `https://criblist.example.com` — **not** localhost. Used to build verification and reset links. |

`PUBLIC_URL` is the one that quietly breaks onboarding. Set to `localhost` and a
household member's invitation email contains a link that only works on the
server.

## The single-origin setup (recommended)

Point the proxy at the **web** service only. The browser calls the API
same-origin at `/api/v1`, and the web container proxies it to the API. No CORS,
one certificate, one hostname.

```text
criblist.example.com {
	reverse_proxy 127.0.0.1:3011
}
```

That's the whole configuration. Caddy obtains and renews the certificate
automatically.

:::note[Why single-origin is easier]
Splitting web and API onto two hostnames works, but it means configuring CORS on
the API, a second certificate, and `PUBLIC_API_URL` pointing at the API origin.
The extra moving parts buy nothing here.
:::

## Traefik

```yaml
labels:
  - traefik.enable=true
  - traefik.http.routers.criblist.rule=Host(`criblist.example.com`)
  - traefik.http.routers.criblist.tls.certresolver=letsencrypt
  - traefik.http.services.criblist.loadbalancer.server.port=3011
```

## nginx

```nginx
server {
	listen 443 ssl http2;
	server_name criblist.example.com;

	ssl_certificate     /etc/letsencrypt/live/criblist.example.com/fullchain.pem;
	ssl_certificate_key /etc/letsencrypt/live/criblist.example.com/privkey.pem;

	location / {
		proxy_pass http://127.0.0.1:3011;
		proxy_set_header Host              $host;
		proxy_set_header X-Real-IP         $remote_addr;
		proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
		proxy_set_header X-Forwarded-Proto $scheme;
	}

	# the API accepts JSON bodies; the default 1m is a common surprise
	client_max_body_size 5m;
}
```

The `Host` header matters — it is what `ALLOWED_HOSTS` is checked against.

## Split origins (if you must)

```text
criblist.example.com {
	reverse_proxy 127.0.0.1:3011
}

api.criblist.example.com {
	reverse_proxy 127.0.0.1:3010
}
```

Then set `PUBLIC_API_URL=https://api.criblist.example.com` and configure CORS on
the API. Only choose this if you need the API reachable independently.

## Exposing it to the internet

CribList is designed to be self-hosted, not to be hardened for the open
internet. If you put it on a public hostname:

- **Use a real domain and TLS.** CribList handles session JWTs; do not put it
  behind plain HTTP.
- **Turn off open registration.** `SIGNUP_ENABLED=false`.
- **Do not expose port `3010` publicly.** It is only reachable internally under
  the single-origin setup. In Compose, bind it to localhost if you must:
  `127.0.0.1:3010:3010`.
- **Consider a VPN instead.** Tailscale or WireGuard removes the public attack
  surface entirely and is a better fit for a family server than hardening every
  route for hostile traffic.
- **Keep it patched.**

## Running beside CribTracker

If you also run [CribTracker](https://github.com/stewartshea/cribtracker), give
each its own hostname and point each at its own web port:

```text
lists.example.com {
	reverse_proxy 127.0.0.1:3011   # CribList web
}

care.example.com {
	reverse_proxy 127.0.0.1:3001   # CribTracker web
}
```

## Health check

```bash
curl -fsS http://localhost:3010/health
curl -fsS http://localhost:3011/ | head -1
```

Worth wiring the first into your monitoring — the API exits rather than serving
traffic when its secrets are misconfigured, so a silent API is the expected
failure mode of a bad `.env`.
