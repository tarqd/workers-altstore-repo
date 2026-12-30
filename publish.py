#!/usr/bin/env python3
"""Publish a local IPA using Feather Publisher's MCP server. Python 3.9+."""
import argparse
import json
import os
import sys
import urllib.request
from pathlib import Path
from upload import inspect, upload


def call(tool_name, **args):
    token = os.environ.get("FEATHER_TOKEN")
    if not token:
        sys.exit("Set FEATHER_TOKEN to your private MCP bearer token.")
    endpoint = os.getenv("FEATHER_MCP_URL", "https://alt-publisher.tarq.workers.dev/mcp")
    if not endpoint.startswith("https://"):
        sys.exit("HTTPS required")
    body = dict(jsonrpc="2.0", id=1, method="tools/call", params=dict(name=tool_name, arguments=args))
    headers = {"Content-Type": "application/json", "Authorization": "Bearer " + token,
               "User-Agent": "FeatherPublisher/1.0", "Accept": "application/json, text/event-stream"}
    request = urllib.request.Request(endpoint, data=json.dumps(body).encode(), headers=headers)
    with urllib.request.urlopen(request, timeout=60) as response:
        result = json.load(response)["result"]
    if result.get("isError"):
        sys.exit(result["content"][0]["text"])
    return result["structuredContent"]


def publish(path, notes=None, icon=None):
    meta = inspect(path)
    app = dict(bundleIdentifier=meta["bundleIdentifier"])
    apps = call("get_repository")["apps"]
    current = next((a for a in apps if a["bundleIdentifier"] == meta["bundleIdentifier"]), None)
    if current is None:
        if icon:
            app["iconURL"] = icon
        call("create_app", **app, name=meta["name"] or path.stem)
        app.pop("iconURL", None)
    else:
        if any(all(r[k] == meta[k] for k in ("version", "buildVersion")) for r in current["releases"]):
            sys.exit("This version and build already exist. Increment the build number.")
        if current.get("hidden"):
            print("This app is hidden. Publishing will keep it hidden.", file=sys.stderr)
        if icon:
            call("update_app", **app, iconURL=icon)
    ticket = call("prepare_upload", **app, size=meta["size"])
    upload(path, ticket)
    release = {k: meta[k] for k in ("version", "buildVersion", "minOSVersion") if meta[k]}
    if notes:
        release["localizedDescription"] = notes
    return call("publish_release", **app, **release, uploadId=ticket["uploadId"])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("ipa", type=Path)
    parser.add_argument("--notes")
    parser.add_argument("--icon", help="HTTPS app icon URL")
    args = parser.parse_args()
    print(json.dumps(publish(args.ipa, args.notes, args.icon), indent=2))
