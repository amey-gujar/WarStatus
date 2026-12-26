import concurrent.futures
import collections
import datetime as dt
import email.utils
import html
import ipaddress
import json
import os
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


WEB_DIR = Path(__file__).resolve().parent
CATALOG_PATH = WEB_DIR / "data" / "conflicts.json"
PUBLIC_STATIC_FILES = frozenset({
    "/",
    "/index.html",
    "/app.js",
    "/styles.css",
})
CACHE_SECONDS = 900
PAYLOAD_CACHE_SECONDS = 60
MAX_FEED_BYTES = 1_000_000
MAX_FEED_ITEMS = 2_000
API_RATE_LIMIT = 90
API_RATE_WINDOW_SECONDS = 60

FEED_SOURCES = (
    {
        "id": "bbc",
        "name": "BBC News",
        "url": "https://feeds.bbci.co.uk/news/world/rss.xml",
        "hosts": ("bbc.co.uk", "bbc.com", "bbci.co.uk"),
    },
    {
        "id": "ocha",
        "name": "UN OCHA",
        "url": "https://www.unocha.org/rss.xml",
        "hosts": ("unocha.org",),
    },
    {
        "id": "icg",
        "name": "International Crisis Group",
        "url": "https://www.crisisgroup.org/rss.xml",
        "hosts": ("crisisgroup.org",),
    },
    {
        "id": "reuters",
        "name": "Reuters",
        "url": os.environ.get("WARSTATUS_REUTERS_RSS_URL"),
        "hosts": ("reuters.com", "reutersagency.com"),
    },
    {
        "id": "ap",
        "name": "Associated Press",
        "url": os.environ.get("WARSTATUS_AP_RSS_URL"),
        "hosts": ("apnews.com", "ap.org"),
    },
)

_feed_cache = {}
_cache_lock = threading.Lock()
_feed_locks = {source["id"]: threading.Lock() for source in FEED_SOURCES}
_payload_cache = {"cachedAt": 0, "result": None}
_payload_lock = threading.Lock()
_rate_limits = collections.OrderedDict()
_rate_limit_lock = threading.Lock()


def _host_is_allowed(url, allowed_hosts):
    try:
        parsed = urllib.parse.urlparse(url)
        host = (parsed.hostname or "").lower()
        return (
            parsed.scheme == "https"
            and parsed.port in (None, 443)
            and not parsed.username
            and not parsed.password
            and any(host == domain or host.endswith("." + domain) for domain in allowed_hosts)
        )
    except ValueError:
        return False


def _clean_text(value):
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]*>", " ", value or ""))).strip()


def _parse_item_date(value):
    if not value:
        return None
    try:
        parsed = email.utils.parsedate_to_datetime(value)
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=dt.timezone.utc)
        return parsed.astimezone(dt.timezone.utc).isoformat()
    except (TypeError, ValueError, OverflowError):
        return None


def _read_feed(source):
    feed_url = source["url"]
    if not feed_url:
        return {
            "sourceId": source["id"],
            "name": source["name"],
            "status": "not_configured",
            "checkedAt": None,
            "message": "A licensed feed URL has not been configured.",
            "items": [],
        }
    if not _host_is_allowed(feed_url, source["hosts"]):
        return {
            "sourceId": source["id"],
            "name": source["name"],
            "status": "invalid_configuration",
            "checkedAt": None,
            "message": "The configured feed URL is outside the approved publisher domain.",
            "items": [],
        }

    request = urllib.request.Request(
        feed_url,
        headers={"User-Agent": "WarStatus/0.1 (+conflict-news dashboard)"},
    )
    opener = urllib.request.build_opener(_ApprovedRedirectHandler(source["hosts"]))
    with opener.open(request, timeout=12) as response:
        if not _host_is_allowed(response.geturl(), source["hosts"]):
            raise ValueError("Feed redirected outside the approved publisher domain.")
        body = response.read(MAX_FEED_BYTES + 1)
    if len(body) > MAX_FEED_BYTES:
        raise ValueError("Feed response exceeded the size limit.")
    if b"<!DOCTYPE" in body.upper() or b"<!ENTITY" in body.upper():
        raise ValueError("Feed XML contained disallowed document type or entity declarations.")

    root = ET.fromstring(body)
    items = []
    for item in root.findall(".//item")[:MAX_FEED_ITEMS]:
        title = _clean_text(item.findtext("title"))[:500]
        link = _clean_text(item.findtext("link"))[:2048]
        description = _clean_text(item.findtext("description"))[:2000]
        if not title or not _host_is_allowed(link, source["hosts"]):
            continue
        items.append(
            {
                "title": title,
                "url": link,
                "publishedAt": _parse_item_date(item.findtext("pubDate")),
                "searchText": (title + " " + description).casefold(),
                "source": source["name"],
            }
        )

    return {
        "sourceId": source["id"],
        "name": source["name"],
        "status": "live",
        "checkedAt": dt.datetime.now(dt.timezone.utc).isoformat(),
        "message": None,
        "items": items,
    }


def _get_feed(source, force_refresh=False):
    source_id = source["id"]
    with _cache_lock:
        source_lock = _feed_locks.setdefault(source_id, threading.Lock())
    with source_lock:
        now = time.monotonic()
        with _cache_lock:
            cached = _feed_cache.get(source_id)
            if cached and not force_refresh and now - cached["cachedAt"] < CACHE_SECONDS:
                return cached["result"]

        try:
            result = _read_feed(source)
        except (urllib.error.URLError, TimeoutError, OSError, ET.ParseError, ValueError) as exc:
            result = {
                "sourceId": source_id,
                "name": source["name"],
                "status": "unavailable",
                "checkedAt": dt.datetime.now(dt.timezone.utc).isoformat(),
                "message": str(exc) if isinstance(exc, ValueError) else "The source could not be reached.",
                "items": [],
            }

        with _cache_lock:
            _feed_cache[source_id] = {"cachedAt": now, "result": result}
        return result


class _ApprovedRedirectHandler(urllib.request.HTTPRedirectHandler):
    def __init__(self, allowed_hosts):
        super().__init__()
        self.allowed_hosts = allowed_hosts

    def redirect_request(self, request, file_pointer, code, message, headers, new_url):
        if not _host_is_allowed(new_url, self.allowed_hosts):
            raise ValueError("Feed redirect destination is outside the approved publisher domain.")
        return super().redirect_request(request, file_pointer, code, message, headers, new_url)


def _cached_payload():
    with _payload_lock:
        now = time.monotonic()
        if (
            _payload_cache["result"] is not None
            and now - _payload_cache["cachedAt"] < PAYLOAD_CACHE_SECONDS
        ):
            return _payload_cache["result"]
        result = build_payload()
        _payload_cache.update(cachedAt=now, result=result)
        return result


def _allowed_origins():
    configured = os.environ.get("WARSTATUS_ALLOWED_ORIGINS")
    if configured is None:
        configured = "https://warstatus.onrender.com,http://127.0.0.1:8000,http://localhost:8000"
    return {origin.strip().rstrip("/") for origin in configured.split(",") if origin.strip()}


def _origin_is_allowed(origin):
    return origin in _allowed_origins()


def _client_address(handler):
    if os.environ.get("WARSTATUS_TRUST_PROXY") == "1":
        forwarded = handler.headers.get("X-Forwarded-For", "")
        for candidate in reversed(forwarded.split(",")):
            try:
                return str(ipaddress.ip_address(candidate.strip()))
            except ValueError:
                continue
    return handler.client_address[0]


def _rate_limited(client):
    now = time.monotonic()
    cutoff = now - API_RATE_WINDOW_SECONDS
    with _rate_limit_lock:
        requests = _rate_limits.get(client)
        if requests is None:
            requests = collections.deque()
            _rate_limits[client] = requests
        else:
            _rate_limits.move_to_end(client)
        while len(_rate_limits) > 5_000:
            _rate_limits.popitem(last=False)
        while requests and requests[0] <= cutoff:
            requests.popleft()
        if len(requests) >= API_RATE_LIMIT:
            return True
        requests.append(now)
        return False


def build_payload(force_refresh=False):
    with concurrent.futures.ThreadPoolExecutor(max_workers=len(FEED_SOURCES)) as pool:
        feed_results = list(pool.map(lambda source: _get_feed(source, force_refresh), FEED_SOURCES))

    with CATALOG_PATH.open(encoding="utf-8") as catalog_file:
        catalog = json.load(catalog_file)

    conflicts = []
    for entry in catalog["conflicts"]:
        keywords = [word.casefold() for word in entry["keywords"]]
        matched = []
        for feed in feed_results:
            for item in feed["items"]:
                if any(word in item["searchText"] for word in keywords):
                    headline = {key: value for key, value in item.items() if key != "searchText"}
                    matched.append(headline)
        matched.sort(key=lambda item: item["publishedAt"] or "", reverse=True)
        deduped = []
        seen_urls = set()
        for item in matched:
            if item["url"] not in seen_urls:
                seen_urls.add(item["url"])
                deduped.append(item)
        conflicts.append(
            {
                **entry,
                "headlines": deduped[:3],
            }
        )

    return {
        "generatedAt": dt.datetime.now(dt.timezone.utc).isoformat(),
        "catalogNote": catalog["catalogNote"],
        "conflicts": conflicts,
        "feeds": [
            {key: value for key, value in feed.items() if key != "items"}
            for feed in feed_results
        ],
    }


class WarStatusHandler(SimpleHTTPRequestHandler):
    server_version = "WarStatus"
    sys_version = ""
    timeout = 10

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(WEB_DIR), **kwargs)

    def end_headers(self):
        self.send_header(
            "Content-Security-Policy",
            "default-src 'self'; script-src 'self' https://unpkg.com; "
            "style-src 'self' 'unsafe-inline'; style-src-elem 'self'; "
            "img-src 'self' data: blob: https://unpkg.com; "
            "connect-src 'self' https://raw.githubusercontent.com; font-src 'self' data:; "
            "object-src 'none'; base-uri 'self'; frame-ancestors 'none'; "
            "form-action 'self'; worker-src 'self' blob:",
        )
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "strict-origin-when-cross-origin")
        self.send_header("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
        self.send_header("Cross-Origin-Opener-Policy", "same-origin")
        self.send_header("X-Permitted-Cross-Domain-Policies", "none")
        self.send_header("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
        super().end_headers()

    def list_directory(self, path):
        self.send_error(403, "Directory listing is disabled.")
        return None

    def do_GET(self):
        if len(self.path) > 2048:
            self.send_error(414, "Request-URI Too Long.")
            return
        path = urllib.parse.urlparse(self.path).path
        origin = self.headers.get("Origin")
        if path == "/api/conflicts":
            if origin and not _origin_is_allowed(origin):
                self.send_error(403, "Origin is not allowed.")
                return
        if path in ("/api/conflicts", "/health"):
            if _rate_limited(_client_address(self)):
                response = b'{"error":"Too many requests. Try again shortly."}'
                self.send_response(429)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Retry-After", str(API_RATE_WINDOW_SECONDS))
                self.send_header("Content-Length", str(len(response)))
                self.end_headers()
                self.wfile.write(response)
                return
        if path == "/health":
            response = b'{"status":"ok"}'
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(response)))
            self.end_headers()
            self.wfile.write(response)
            return
        if path != "/api/conflicts":
            if path not in PUBLIC_STATIC_FILES:
                self.send_error(404, "File not found.")
                return
            return super().do_GET()
        try:
            payload = _cached_payload()
            response = json.dumps(payload, ensure_ascii=True).encode("utf-8")
        except (OSError, json.JSONDecodeError, KeyError, TypeError) as exc:
            self.log_error("WarStatus API failed: %s", exc)
            self.send_error(500, "Conflict data could not be loaded.")
            return
        self.send_response(200)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        if origin and _origin_is_allowed(origin):
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
        self.send_header("Content-Length", str(len(response)))
        self.end_headers()
        self.wfile.write(response)


class BoundedThreadingHTTPServer(ThreadingHTTPServer):
    request_queue_size = 64
    daemon_threads = True

    def __init__(self, *args, **kwargs):
        self._request_slots = threading.BoundedSemaphore(32)
        super().__init__(*args, **kwargs)

    def process_request(self, request, client_address):
        if not self._request_slots.acquire(blocking=False):
            self.shutdown_request(request)
            return
        try:
            super().process_request(request, client_address)
        except Exception:
            self._request_slots.release()
            raise

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self._request_slots.release()


def main():
    host = os.environ.get("WARSTATUS_HOST", "0.0.0.0")
    port = int(os.environ.get("PORT", os.environ.get("WARSTATUS_PORT", "8000")))
    server = BoundedThreadingHTTPServer((host, port), WarStatusHandler)
    print("WarStatus available at http://{}:{}".format(host, port))
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopping WarStatus.")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
