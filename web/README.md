# WarStatus

WarStatus is a standalone web atlas; it does not replace or modify the multiplayer game.

## Run locally

From the repository root:

```powershell
python web\server.py
```

Then open `http://127.0.0.1:8000`. The globe uses pinned world country boundaries, so the browser needs internet access. The page refreshes headlines every 15 minutes while visible; the API caches each approved feed for 15 minutes. The simple shaded globe has clean country borders, a dark starfield, reduced-motion-aware conflict pulses, and gently animated ocean swells without terrain imagery.

## Security

- No third-party API keys are embedded in the browser. Optional licensed Reuters/AP feed URLs are read from server environment variables.
- `.env` files and Python caches are ignored by Git. Keep production secrets in Render environment variables, not in source.
- The API is same-origin only (no CORS access for other origins), checks the configured `WARSTATUS_ALLOWED_ORIGINS`, limits each client to 90 API requests per minute, caches assembled responses for one minute and feeds for 15 minutes, and bounds concurrent HTTP workers.
- Render is configured with the official origin and trusted-proxy address handling. If deploying elsewhere, set `WARSTATUS_ALLOWED_ORIGINS` to the exact public origin; enable `WARSTATUS_TRUST_PROXY=1` only when the front proxy overwrites `X-Forwarded-For`.
- Responses include CSP, HSTS, frame, MIME-sniffing, referrer, and permissions-policy headers. The pinned globe script uses Subresource Integrity; the Natural Earth GeoJSON URL is commit-pinned. This is a static frontend with no source-map build output.
- Feed redirects are checked before following them, article links are HTTPS-host-allowlisted, response sizes and item counts are capped, and all publisher text is rendered using text nodes rather than HTML.
- The frontend source remains inspectable by design; hiding browser code does not protect secrets. Put sensitive credentials and privileged operations on the server.

## Deploy to Render

The repository-root `render.yaml` defines a free Render web service. Once this repository is pushed to GitHub and connected to a Render account, create a **New Blueprint Instance** for the repository and deploy the `warstatus` service. Render provides the public `onrender.com` URL after the first build. The service binds to Render's `PORT` and exposes `/health` for deployment health checks.

## Source and data policy

- `web\data\conflicts.json` contains short, source-linked profiles for the six tracked regions. Each profile's parties, reported backers, context and status snapshot are dated and cited. Disputed or unverified state support is explicitly qualified rather than presented as fact.
- Current headlines are fetched from the BBC World RSS feed, UN OCHA, and International Crisis Group. Only matching headline metadata with HTTPS links on each publisher's approved domain is returned; article bodies are not copied.
- Reuters and Associated Press are approved publishers but their feeds are not configured by default. Set `WARSTATUS_REUTERS_RSS_URL` and/or `WARSTATUS_AP_RSS_URL` only to publisher-authorized feeds. The server restricts each URL and article link to the corresponding publisher domains; it does not scrape article pages.
- Unavailable and unconfigured feeds are reported in the UI. A missing headline does not mean a conflict is inactive or verified.
- The initial bloc membership lists are implementation seeds, not an audited snapshot. Review them against each organization's current official membership before publishing the overlay as authoritative.

## Tests

```powershell
python -m unittest discover -s web -p test_*.py
```
