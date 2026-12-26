import unittest
import json
import http.client
import threading
from unittest.mock import patch

import server


class FakeResponse:
    def __init__(self, content, final_url):
        self.content = content
        self.final_url = final_url

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc_value, traceback):
        return False

    def read(self, size=-1):
        return self.content[:size]

    def geturl(self):
        return self.final_url


class FakeOpener:
    def __init__(self, response):
        self.response = response

    def open(self, request, timeout):
        return self.response


class FeedReaderTests(unittest.TestCase):
    def test_host_allowlist_rejects_lookalike_domains(self):
        allowed = ("bbc.co.uk",)
        self.assertTrue(server._host_is_allowed("https://feeds.bbc.co.uk/news.xml", allowed))
        self.assertFalse(server._host_is_allowed("https://bbc.co.uk.attacker.test/news.xml", allowed))
        self.assertFalse(server._host_is_allowed("http://bbc.co.uk/news.xml", allowed))

    def test_read_feed_keeps_only_approved_publisher_links(self):
        feed = b"""<?xml version="1.0"?>
        <rss><channel>
          <item><title>World update</title><link>https://news.example.org/story/1</link>
            <description>Update</description><pubDate>Wed, 23 Dec 2026 10:00:00 GMT</pubDate></item>
          <item><title>Redirect bait</title><link>https://attacker.test/story/2</link>
            <description>Ignored</description><pubDate>Wed, 23 Dec 2026 09:00:00 GMT</pubDate></item>
        </channel></rss>"""
        source = {
            "id": "test",
            "name": "Example News",
            "url": "https://feeds.example.org/rss.xml",
            "hosts": ("example.org",),
        }
        response = FakeResponse(feed, source["url"])

        with patch.object(
            server.urllib.request, "build_opener", return_value=FakeOpener(response)
        ):
            result = server._read_feed(source)

        self.assertEqual(result["status"], "live")
        self.assertEqual(len(result["items"]), 1)
        self.assertEqual(result["items"][0]["title"], "World update")
        self.assertEqual(result["items"][0]["url"], "https://news.example.org/story/1")

    def test_read_feed_rejects_doctype_xml(self):
        feed = b'<?xml version="1.0"?><!DOCTYPE foo><rss><channel></channel></rss>'
        source = {
            "id": "test",
            "name": "Example News",
            "url": "https://feeds.example.org/rss.xml",
            "hosts": ("example.org",),
        }
        response = FakeResponse(feed, source["url"])
        with patch.object(
            server.urllib.request, "build_opener", return_value=FakeOpener(response)
        ):
            with self.assertRaises(ValueError):
                server._read_feed(source)

    def test_feed_redirect_is_rejected_before_requesting_unapproved_host(self):
        redirect_handler = server._ApprovedRedirectHandler(("bbc.co.uk",))
        request = server.urllib.request.Request("https://feeds.bbc.co.uk/news.xml")

        with self.assertRaises(ValueError):
            redirect_handler.redirect_request(
                request,
                None,
                302,
                "Found",
                {},
                "http://127.0.0.1/admin",
            )

    def test_payload_returns_three_newest_matching_headlines(self):
        source = {"id": "fixture", "name": "Fixture News"}
        items = [
            {
                "title": "Ukraine update {}".format(day),
                "url": "https://bbc.co.uk/story/{}".format(day),
                "publishedAt": "2026-12-{:02d}T10:00:00+00:00".format(day),
                "searchText": "ukraine update",
                "source": "BBC News",
            }
            for day in (20, 21, 22, 23)
        ]
        feed = {
            "sourceId": "fixture",
            "name": "Fixture News",
            "status": "live",
            "checkedAt": "2026-12-23T10:00:00+00:00",
            "message": None,
            "items": items,
        }

        with patch.object(server, "FEED_SOURCES", (source,)), patch.object(
            server, "_get_feed", return_value=feed
        ):
            payload = server.build_payload()

        eastern_europe = next(
            conflict for conflict in payload["conflicts"] if conflict["id"] == "eastern-europe"
        )
        self.assertEqual(
            [headline["title"] for headline in eastern_europe["headlines"]],
            ["Ukraine update 23", "Ukraine update 22", "Ukraine update 21"],
        )


class ConflictCatalogTests(unittest.TestCase):
    def test_every_dossier_has_reviewed_parties_context_status_and_sources(self):
        with server.CATALOG_PATH.open(encoding="utf-8") as catalog_file:
            catalog = json.load(catalog_file)

        self.assertGreaterEqual(len(catalog["conflicts"]), 6)
        for conflict in catalog["conflicts"]:
            with self.subTest(conflict=conflict["id"]):
                self.assertEqual(conflict["recordStatus"], "source-reviewed")
                self.assertTrue(conflict["reviewedAt"])
                self.assertTrue(conflict["sideA"]["primary"])
                self.assertTrue(conflict["sideB"]["primary"])
                self.assertTrue(conflict["sideA"]["backers"])
                self.assertTrue(conflict["sideB"]["backers"])
                self.assertGreater(len(conflict["background"]), 80)
                self.assertTrue(conflict["currentStatus"])
                for sources in (
                    conflict["sideA"]["sources"],
                    conflict["sideB"]["sources"],
                    conflict["backgroundSources"],
                    conflict["statusSources"],
                ):
                    self.assertTrue(sources)

class SecurityControlsTests(unittest.TestCase):
    def test_cors_origin_allowlist_is_exact(self):
        with patch.dict(
            server.os.environ,
            {"WARSTATUS_ALLOWED_ORIGINS": "https://warstatus.onrender.com"},
            clear=False,
        ):
            self.assertTrue(server._origin_is_allowed("https://warstatus.onrender.com"))
            self.assertFalse(server._origin_is_allowed("https://warstatus.onrender.com.attacker.test"))
            self.assertFalse(server._origin_is_allowed("null"))

    def test_api_rate_limit_blocks_requests_after_configured_threshold(self):
        client = "198.51.100.7"
        with server._rate_limit_lock:
            server._rate_limits.pop(client, None)
        with patch.object(server, "API_RATE_LIMIT", 2):
            self.assertFalse(server._rate_limited(client))
            self.assertFalse(server._rate_limited(client))
            self.assertTrue(server._rate_limited(client))
        with server._rate_limit_lock:
            server._rate_limits.pop(client, None)

    def test_http_responses_include_security_headers(self):
        http_server = server.BoundedThreadingHTTPServer(("127.0.0.1", 0), server.WarStatusHandler)
        thread = threading.Thread(target=http_server.serve_forever, daemon=True)
        thread.start()
        try:
            connection = http.client.HTTPConnection("127.0.0.1", http_server.server_port, timeout=3)
            connection.request("GET", "/health")
            response = connection.getresponse()
            headers = {name.lower(): value for name, value in response.getheaders()}
            response.read()
            connection.close()
            self.assertEqual(response.status, 200)
            self.assertIn("default-src 'self'", headers["content-security-policy"])
            self.assertEqual(headers["x-frame-options"], "DENY")
            self.assertEqual(headers["x-content-type-options"], "nosniff")
            self.assertIn("camera=()", headers["permissions-policy"])
            self.assertIn("max-age=31536000", headers["strict-transport-security"])

            connection.request(
                "GET",
                "/api/conflicts",
                headers={"Origin": "https://warstatus.onrender.com.attacker.test"},
            )
            rejected = connection.getresponse()
            rejected.read()
            self.assertEqual(rejected.status, 403)
            self.assertIsNone(rejected.getheader("Access-Control-Allow-Origin"))
            connection.close()

            for blocked_path in ("/server.py", "/test_server.py", "/data/", "/data/conflicts.json"):
                connection.request("GET", blocked_path)
                blocked_resp = connection.getresponse()
                blocked_resp.read()
                self.assertEqual(blocked_resp.status, 404, f"Expected 404 for {blocked_path}")
                connection.close()
        finally:
            http_server.shutdown()
            http_server.server_close()
            thread.join(timeout=3)


if __name__ == "__main__":
    unittest.main()
