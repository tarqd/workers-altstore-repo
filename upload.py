#!/usr/bin/env python3
"""Inspect a local IPA, or send it straight to a signed upload URL."""
import json
import plistlib
import re
import sys
import urllib.request
import zipfile
from pathlib import Path


def inspect(path):
    with zipfile.ZipFile(path) as archive:
        matches = [n for n in archive.namelist() if re.fullmatch(r"Payload/[^/]+\.app/Info.plist", n)]
        if len(matches) != 1 or archive.getinfo(matches[0]).file_size > 4 * 1024**2:
            raise ValueError("Expected a single top-level app Info.plist under 4 MiB")
        info = plistlib.loads(archive.read(matches[0]))
    return dict(size=path.stat().st_size, name=info.get("CFBundleDisplayName") or info.get("CFBundleName"),
                bundleIdentifier=info["CFBundleIdentifier"], version=str(info["CFBundleShortVersionString"]),
                buildVersion=str(info["CFBundleVersion"]), minOSVersion=info.get("MinimumOSVersion"))


def send(url, data, headers, method="PUT"):
    if not url.startswith("https://"):
        raise ValueError("An HTTPS upload URL is required")
    req = urllib.request.Request(url, data=data, method=method, headers={"User-Agent":"FeatherPublisher/1.0",**headers})
    with urllib.request.urlopen(req, timeout=600) as res:
        return res.read(32768)


def upload(path, ticket):
    if path.stat().st_size != ticket["size"]:
        raise ValueError("File size changed. Request a new upload")
    url = ticket["url"]
    with path.open("rb") as src:
        if "partSize" in ticket:
            parts = []
            while chunk := src.read(ticket["partSize"]):
                parts.append(json.loads(send(f"{url}?partNumber={len(parts)+1}", chunk, {})))
            send(url, json.dumps(parts).encode(), {"Content-Type":"application/json"}, "POST")
        else:
            send(url, src, {**ticket["headers"], "Content-Length":str(ticket["size"])})


if __name__ == "__main__":
    if len(sys.argv) not in (2, 3):
        sys.exit("Usage: python3 upload.py App.ipa [ticket.json or - for stdin]")
    path = Path(sys.argv[1])
    result = inspect(path)
    if len(sys.argv) == 3:
        ticket = json.load(sys.stdin) if sys.argv[2] == "-" else json.loads(Path(sys.argv[2]).read_text())
        upload(path, ticket)
        result["uploadId"] = ticket["uploadId"]
    print(json.dumps(result))
