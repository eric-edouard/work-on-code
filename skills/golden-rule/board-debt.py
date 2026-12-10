#!/usr/bin/env python3
"""File a debt item on board.madworks.ai when this repo is a board project.

  board-debt.py                  print the board project key; exit 1 when this repo is not on the board
  board-debt.py --url ISSUE_KEY  print the board.madworks.ai deep-link for ISSUE_KEY
  board-debt.py TITLE BODY       file it in Backlog with the `debt` label and print its link

Board projects come from the board runner's config: each entry maps a local clone to its project key.
"""
import json
import os
import subprocess
import sys
import urllib.request

CONFIG = os.path.expanduser("~/.config/madworks-runner/itsaplan-runner.json")


def call(url, key, tool, args):
    payload = {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": tool, "arguments": args}}
    headers = {"Authorization": f"Bearer {key}", "Content-Type": "application/json", "Accept": "application/json, text/event-stream"}
    body = urllib.request.urlopen(urllib.request.Request(f"{url}/mcp", json.dumps(payload).encode(), headers), timeout=30).read().decode()
    result = json.loads(next(line[6:] for line in body.splitlines() if line.startswith("data: ")), strict=False)["result"]
    text = result["content"][0]["text"]
    if result.get("isError"):
        sys.exit(f"board {tool} failed: {text}")
    return json.loads(text, strict=False)


def main():
    try:
        with open(CONFIG) as f:
            cfg = json.load(f)
    except OSError:
        sys.exit(1)
    common = subprocess.run(["git", "rev-parse", "--path-format=absolute", "--git-common-dir"], capture_output=True, text=True, check=True).stdout.strip()
    key = next((a["apiKey"] for a in cfg["agents"] if a["cwd"] == os.path.dirname(common)), None)
    projects = call(cfg["url"], key, "list_projects", {}) if key else []
    if not projects:
        sys.exit(1)
    project, team = projects[0]["key"], projects[0]["teamRef"]
    if len(sys.argv) == 3 and sys.argv[1] == "--url":
        print(f"https://board.madworks.ai/{team}/issue/{sys.argv[2]}")
        return
    if len(sys.argv) < 3:
        print(project)
        return
    p = call(cfg["url"], key, "get_project", {"projectKey": project})
    issue = call(cfg["url"], key, "create_issue", {
        "projectKey": project,
        "title": sys.argv[1],
        "description": sys.argv[2],
        "columnId": next(c["id"] for c in p["columns"] if c["name"] == "Backlog"),
        "labelIds": [label["id"] for label in p["labels"] if label["name"] == "debt"],
    })
    print(f"https://board.madworks.ai/{team}/issue/{issue['identifier']}")


main()
