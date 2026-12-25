# WarStatus

WarStatus is a standalone web atlas; it does not replace or modify the multiplayer game.

## Run locally

From the repository root:

```powershell
python web\server.py
```

Then open `http://127.0.0.1:8000`. The globe and world country boundaries are loaded from external sources, so the browser needs internet access. The India boundary overlay is a local ~50 KB GeoJSON asset. The page refreshes headlines every 15 minutes while visible; the API caches each approved feed for 15 minutes.

## Deploy to Render

The repository-root `render.yaml` defines a free Render web service. Once this repository is pushed to GitHub and connected to a Render account, create a **New Blueprint Instance** for the repository and deploy the `warstatus` service. Render provides the public `onrender.com` URL after the first build. The service binds to Render's `PORT` and exposes `/health` for deployment health checks.

## Source and data policy

- `web\data\conflicts.json` contains short, source-linked profiles for the six tracked regions. Each profile's parties, reported backers, context and status snapshot are dated and cited. Disputed or unverified state support is explicitly qualified rather than presented as fact.
- Current headlines are fetched from the BBC World RSS feed, UN OCHA, and International Crisis Group. Only matching headline metadata with HTTPS links on each publisher's approved domain is returned; article bodies are not copied.
- Reuters and Associated Press are approved publishers but their feeds are not configured by default. Set `WARSTATUS_REUTERS_RSS_URL` and/or `WARSTATUS_AP_RSS_URL` only to publisher-authorized feeds. The server restricts each URL and article link to the corresponding publisher domains; it does not scrape article pages.
- Unavailable and unconfigured feeds are reported in the UI. A missing headline does not mean a conflict is inactive or verified.
- The initial bloc membership lists are implementation seeds, not an audited snapshot. Review them against each organization's current official membership before publishing the overlay as authoritative.
- `web\data\india-boundary.geojson` adds India's claimed boundary through Aksai Chin and Arunachal Pradesh in saffron over the world basemap. The source dataset describes this as the Survey of India depiction; it is ODbL-licensed, partly manually carried, and attributed in the on-map legend. Other control lines may remain visible beneath it. This is a map view of India's claim, not a statement of international consensus. See `web\data\INDIA-BOUNDARY-LICENSE.txt`.

## Tests

```powershell
python -m unittest discover -s web -p test_*.py
```
