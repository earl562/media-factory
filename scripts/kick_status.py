#!/usr/bin/env python3
"""Check one channel through the official Kick API before starting capture."""

import json
import os
import re
import sys
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen


def check_channel(slug, token, opener=urlopen):
    if not re.fullmatch(r"[a-zA-Z0-9_-]+", slug):
        raise ValueError("Enter a Kick channel slug.")
    request = Request(
        "https://api.kick.com/public/v1/channels?" + urlencode({"slug": slug}),
        headers={"Accept": "application/json", "Authorization": "Bearer " + token},
    )
    with opener(request, timeout=15) as response:
        channels = json.load(response)["data"]
    for channel in channels:
        if channel["slug"].casefold() == slug.casefold():
            live = (channel.get("stream") or {}).get("is_live")
            if not isinstance(live, bool):
                raise ValueError("Kick did not provide a live status for the channel.")
            return live
    raise ValueError("Kick did not return the requested channel.")


def main():
    token = os.getenv("KICK_APP_ACCESS_TOKEN") or os.getenv("KICK_ACCESS_TOKEN")
    if not token:
        print("Configure KICK_APP_ACCESS_TOKEN to check live status.", file=sys.stderr)
        return 2
    slug = sys.argv[1] if len(sys.argv) > 1 else "deenthegreat"
    try:
        live = check_channel(slug, token)
    except HTTPError as error:
        print(f"Kick returned HTTP {error.code}.", file=sys.stderr)
        return 2
    except (URLError, TimeoutError, ValueError, KeyError, TypeError) as error:
        print(f"Kick status unavailable: {error}", file=sys.stderr)
        return 2
    print(f"{slug} is {'live' if live else 'offline'}.", file=sys.stderr)
    return 0 if live else 3


if __name__ == "__main__":
    sys.exit(main())
