#!/usr/bin/env python3
"""Normalize ADMIN_PRINCIPAL_ARNS (plain ARN, comma-separated, or JSON list) to valid JSON list."""
import json
import os

raw = (os.environ.get("RAW_ADMIN_ARNS") or "").strip().strip("'")
if not raw or raw == "[]":
    print("[]")
elif raw.startswith("["):
    parsed = json.loads(raw)
    print(json.dumps([str(x).strip() for x in parsed if str(x).strip()]))
else:
    items = [item.strip().strip('"').strip("'") for item in raw.split(",") if item.strip()]
    print(json.dumps(items))
