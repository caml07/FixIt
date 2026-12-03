#!/usr/bin/env python3
"""Exercise a deployed FixIt origin with an activated synthetic account."""

from base64 import b64encode
from getpass import getpass
import hashlib
from http.cookiejar import CookieJar
import json
import os
import re
import socket
import ssl
import sys
from urllib.error import HTTPError
from urllib.request import (
    build_opener, HTTPCookieProcessor, HTTPRedirectHandler, Request,
)


class NoRedirects(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def websocket(host, origin, cookie):
    key = b64encode(os.urandom(16)).decode("ascii")
    with socket.create_connection((host, 443), timeout=10) as tcp:
        with ssl.create_default_context().wrap_socket(tcp, server_hostname=host) as tls:
            tls.sendall((
                f"GET /socket.io/?EIO=4&transport=websocket HTTP/1.1\r\nHost: {host}\r\n"
                f"Origin: {origin}\r\nCookie: {cookie.name}={cookie.value}\r\n"
                f"Connection: Upgrade\r\nUpgrade: websocket\r\n"
                f"Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: {key}\r\n\r\n"
            ).encode("ascii"))
            with tls.makefile("rb") as incoming:
                require(incoming.readline(1024).split()[1:2] == [b"101"], "WebSocket upgrade failed")
                headers = {}
                for _ in range(50):
                    line = incoming.readline(4096)
                    if line == b"\r\n":
                        break
                    require(b":" in line, "Invalid WebSocket upgrade headers")
                    name, value = line.split(b":", 1)
                    headers[name.lower()] = value.strip()
                else:
                    raise RuntimeError("Too many WebSocket upgrade headers")
                # RFC 6455 fixes SHA-1 for this handshake, independently of TLS.
                accept = hashlib.sha1((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode()).digest()
                require(headers.get(b"sec-websocket-accept") == b64encode(accept), "Invalid WebSocket accept")

                def receive():
                    prefix = incoming.read(2)
                    require(len(prefix) == 2 and prefix[0] == 0x81 and prefix[1] <= 126,
                            "Expected a final unmasked text frame")
                    length = prefix[1] if prefix[1] != 126 else int.from_bytes(incoming.read(2), "big")
                    require(length <= 8192, "Socket.IO smoke frame too large")
                    return incoming.read(length)

                require(receive().startswith(b"0{"), "Engine.IO handshake failed")
                mask = os.urandom(4)
                tls.sendall(bytes((0x81, 0x82)) + mask + bytes(b ^ mask[i] for i, b in enumerate(b"40")))
                require(receive().startswith(b"40{"), "Chat rejected authenticated Socket.IO connect")


def main():
    import argparse
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("origin", help="Deployed HTTPS viewer origin")
    parser.add_argument("email", help="Activated synthetic user's email")
    args = parser.parse_args()
    match = re.fullmatch(r"https://(d[a-z0-9]+\.cloudfront\.net|[a-z0-9-]+\.trycloudflare\.com|fixit\.runs-at\.dev)", args.origin)
    if not match:
        parser.error("expected a supported deployed HTTPS origin")
    cookies = CookieJar()
    opener = build_opener(NoRedirects(), HTTPCookieProcessor(cookies))

    def request(path, expected=200, body=None, csrf=None):
        headers = {"Origin": args.origin, "Sec-Fetch-Site": "same-origin"}
        if csrf:
            headers["X-CSRF-Token"] = csrf
        if body is not None:
            headers["Content-Type"] = "application/json"
        data = json.dumps(body).encode() if body is not None else None
        req = Request(args.origin + path, data=data, headers=headers)
        try:
            response = opener.open(req, timeout=15)
        except HTTPError as error:
            response = error
        with response:
            require(response.code == expected, f"{path}: expected HTTP {expected}, got {response.code}")
            return response.read(2**20), response.headers

    index, _ = request("/")
    route, _ = request("/tickets")
    require(b'id="root"' in index and route == index, "React shell or SPA route did not load")
    asset = re.search(rb'src="(/assets/[a-zA-Z0-9._/-]+)"', index)
    require(asset, "React entry asset not found")
    _, headers = request(asset[1].decode("ascii"))
    require("immutable" in headers.get("Cache-Control", ""), "Hashed asset lacks immutable cache directive")
    request("/internal/v1", 404)
    request("/api/v1/auth/me", 401)
    require(sys.stdin.isatty(), "Run the password prompt from a private interactive terminal")
    secret = getpass("Synthetic account password: ")
    payload, headers = request("/api/v1/auth/login", body={"email": args.email, "password": secret})
    del secret
    require(json.loads(payload)["data"]["mustChangePassword"] is False,
            "Activate the synthetic account before running smoke")
    cookie = next((c for c in cookies if c.name == "__Host-fixit_session"), None)
    flags = headers.get("Set-Cookie", "").lower().split(";")
    require(cookie and cookie.secure and cookie.path == "/" and not cookie.domain_specified
            and {"httponly", "samesite=strict"} <= {f.strip() for f in flags},
            "Expected a host-only Secure HttpOnly SameSite=Strict session cookie")
    try:
        request("/api/v1/auth/me")
        request("/api/v1/categories")
        request("/api/v1/tickets")
        websocket(match[1], args.origin, cookie)
        request("/api/v1/auth/logout", 403, body={})
    finally:
        payload, _ = request("/api/v1/auth/csrf")
        csrf = json.loads(payload)["data"]["csrfToken"]
        request("/api/v1/auth/logout", expected=204, body={}, csrf=csrf)
    request("/api/v1/auth/me", 401)
    print("PASS: React assets and SPA routing, private paths, login cookie, Tickets reads, authenticated WSS, CSRF and logout.")


if __name__ == "__main__":
    try:
        main()
    except (RuntimeError, OSError, ValueError, KeyError) as exc:
        raise SystemExit(f"Smoke failed: {exc}") from None
