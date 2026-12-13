"""Phase 1 — Fetch official StatsBomb open data via statsbombpy.

Dynamically discovers and downloads matches, events, and lineups for all complete
modern men's tournaments in StatsBomb Open Data (excluding historical single-match
World Cup archives such as 1958-1990):
  * FIFA World Cup — 2018, 2022
  * UEFA Euro — 2020, 2024
  * Copa America — 2024
  * 1. Bundesliga — 2023/2024

Output layout (git-ignored):
  data/
    competitions.json
    manifest.json
    raw/<key>/matches.json
    raw/<key>/events/match_<match_id>.json.gz   (also recognizes legacy <match_id>.json.gz)
    raw/<key>/lineups/match_<match_id>.json     (also recognizes legacy <match_id>.json)

Usage:
  python pipeline/fetch_data.py                        # fetch all 6 modern competitions (cached)
  python pipeline/fetch_data.py --only wc2018 copa2024 # fetch specific competition keys
  python pipeline/fetch_data.py --force                # re-download cached files
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import time
import unicodedata
import warnings
from datetime import datetime, timezone
from pathlib import Path

import pandas as pd
from statsbombpy import sb

# Open data needs no credentials; silence the "no credentials" notice.
warnings.filterwarnings("ignore", message=".*credentials.*")

ROOT = Path(__file__).resolve().parents[1]
DATA_DIR = ROOT / "data"
RAW_DIR = DATA_DIR / "raw"

TARGETS = [
    {
        "key": "wc2018",
        "label": "WC 2018",
        "competition": "FIFA World Cup",
        "comp_aliases": ("fifa world cup",),
        "season": "2018",
        "season_aliases": ("2018",),
    },
    {
        "key": "euro2020",
        "label": "Euro 2020",
        "competition": "UEFA Euro",
        "comp_aliases": ("uefa euro",),
        "season": "2020",
        "season_aliases": ("2020",),
    },
    {
        "key": "wc2022",
        "label": "WC 2022",
        "competition": "FIFA World Cup",
        "comp_aliases": ("fifa world cup",),
        "season": "2022",
        "season_aliases": ("2022",),
    },
    {
        "key": "bundesliga2324",
        "label": "Bundesliga 23/24",
        "competition": "1. Bundesliga",
        "comp_aliases": ("1. bundesliga", "bundesliga"),
        "season": "2023/2024",
        "season_aliases": ("2023/2024", "2023/24"),
    },
    {
        "key": "euro2024",
        "label": "Euro 2024",
        "competition": "UEFA Euro",
        "comp_aliases": ("uefa euro",),
        "season": "2024",
        "season_aliases": ("2024",),
    },
    {
        "key": "copa2024",
        "label": "Copa 2024",
        "competition": "Copa America",
        "comp_aliases": ("copa america",),
        "season": "2024",
        "season_aliases": ("2024",),
    },
]

SAFE_KEY_RE = re.compile(r"^[a-z0-9_]+$")
MAX_RETRIES = 3
BACKOFF_SECONDS = 2.0


def log(msg: str) -> None:
    print(f"[fetch] {msg}", flush=True)


def _norm_text(val: object) -> str:
    """Fold accents, lowercase, and collapse whitespace for resilient name matching."""
    decomposed = unicodedata.normalize("NFKD", str(val or ""))
    ascii_only = "".join(ch for ch in decomposed if not unicodedata.combining(ch))
    return " ".join(ascii_only.lower().strip().split())


def _sanitize_key(key: str) -> str:
    if not SAFE_KEY_RE.fullmatch(key):
        raise ValueError(f"Unsafe competition key: {key!r}")
    return key


def _sanitize_match_id(raw_id: object) -> int:
    mid = int(raw_id)
    if mid <= 0:
        raise ValueError(f"Invalid non-positive match_id: {raw_id!r}")
    return mid


def _has_valid_cache(*candidates: Path) -> bool:
    for path in candidates:
        try:
            if path.is_file() and path.stat().st_size > 0:
                return True
        except OSError:
            continue
    return False


def with_retry(label: str, fn, *args, **kwargs):
    """Call ``fn`` with exponential backoff on transient network failures."""
    for attempt in range(1, MAX_RETRIES + 1):
        try:
            return fn(*args, **kwargs)
        except Exception as err:
            if attempt == MAX_RETRIES:
                raise RuntimeError(f"{label} failed after {MAX_RETRIES} attempts: {err}") from err
            wait = BACKOFF_SECONDS * (2 ** (attempt - 1))
            log(f"{label}: attempt {attempt} failed ({err}); retrying in {wait:.0f}s")
            time.sleep(wait)
    return None


def write_json(path: Path, payload) -> None:
    """Atomic JSON write (temp file + rename) for crash-safe resumption."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    try:
        tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=1), encoding="utf-8")
        tmp.replace(path)
    finally:
        if tmp.exists():
            tmp.unlink(missing_ok=True)


def df_to_records(df: pd.DataFrame) -> list[dict]:
    """DataFrame -> JSON-safe records (NaN -> null, numpy -> native)."""
    return json.loads(df.to_json(orient="records", date_format="iso"))


def discover_competitions() -> tuple[pd.DataFrame, list[dict]]:
    comps = with_retry("competitions", sb.competitions)
    male_mask = comps["competition_gender"].map(_norm_text) == "male"
    comps = comps[male_mask].copy()
    comps["_norm_comp"] = comps["competition_name"].map(_norm_text)
    comps["_norm_season"] = comps["season_name"].map(_norm_text)

    resolved: list[dict] = []
    for target in TARGETS:
        row = comps[
            comps["_norm_comp"].isin(target["comp_aliases"])
            & comps["_norm_season"].isin(target["season_aliases"])
        ]
        if row.empty:
            log(f"WARNING: {target['competition']} ({target['season']}) not found in StatsBomb open data")
            continue
        r = row.iloc[0]
        resolved.append({
            "key": _sanitize_key(target["key"]),
            "label": target["label"],
            "competition": str(r["competition_name"]),
            "season": str(r["season_name"]),
            "competition_id": int(r["competition_id"]),
            "season_id": int(r["season_id"]),
        })

    clean_comps = comps.drop(columns=["_norm_comp", "_norm_season"])
    return clean_comps, resolved


def prepare_competition_matches(resolved: list[dict]) -> list[dict]:
    """Fetch match lists for all matched competitions and print an upfront discovery table."""
    prepared: list[dict] = []
    for comp in resolved:
        key = _sanitize_key(comp["key"])
        base = RAW_DIR / key
        try:
            matches = with_retry(
                f"matches {key}",
                sb.matches,
                competition_id=comp["competition_id"],
                season_id=comp["season_id"],
            )
            matches = matches.sort_values(["match_date", "match_id"]).reset_index(drop=True)
            records = df_to_records(matches)
            write_json(base / "matches.json", records)
        except Exception as err:
            cached_matches = base / "matches.json"
            if cached_matches.is_file():
                log(f"WARNING: could not refresh matches for {key} ({err}); using cached matches.json")
                records = json.loads(cached_matches.read_text(encoding="utf-8"))
            else:
                log(f"WARNING: skipping {key} — could not fetch match list ({err})")
                continue

        match_ids = [_sanitize_match_id(rec["match_id"]) for rec in records if rec.get("match_id") is not None]
        prepared.append({**comp, "match_ids": match_ids})

    sep = "-" * 78
    print(f"\n{sep}")
    print("MATCHED STATSBOMB OPEN-DATA COMPETITIONS (MALE / MODERN COMPLETE SEASONS)")
    print(sep)
    print(f"{'Key':<16} {'Competition':<20} {'Season':<12} {'Comp ID':>8} {'Season ID':>10} {'Matches':>8}")
    print(sep)
    total_matches = 0
    for item in prepared:
        m_cnt = len(item["match_ids"])
        total_matches += m_cnt
        print(
            f"{item['key']:<16} {item['competition']:<20} {item['season']:<12} "
            f"{item['competition_id']:>8} {item['season_id']:>10} {m_cnt:>8}"
        )
    print(sep)
    print(f"{'TOTAL':<16} {len(prepared)} competitions matched{'':<30} {total_matches:>8}")
    print(f"{sep}\n", flush=True)
    return prepared


def fetch_events(match_id: int, events_dir: Path, force: bool) -> bool:
    prefixed_out = events_dir / f"match_{match_id}.json.gz"
    legacy_out = events_dir / f"{match_id}.json.gz"
    if not force and _has_valid_cache(prefixed_out, legacy_out):
        return False

    events = with_retry(f"events {match_id}", sb.events, match_id=match_id)
    events_dir.mkdir(parents=True, exist_ok=True)
    target_out = legacy_out if (legacy_out.exists() and not prefixed_out.exists()) else prefixed_out
    tmp = target_out.with_suffix(target_out.suffix + ".tmp")
    try:
        events.to_json(tmp, orient="records", date_format="iso", compression="gzip")
        tmp.replace(target_out)
    finally:
        if tmp.exists():
            tmp.unlink(missing_ok=True)
    return True


def fetch_lineups(match_id: int, lineups_dir: Path, force: bool) -> bool:
    prefixed_out = lineups_dir / f"match_{match_id}.json"
    legacy_out = lineups_dir / f"{match_id}.json"
    if not force and _has_valid_cache(prefixed_out, legacy_out):
        return False

    lineups = with_retry(f"lineups {match_id}", sb.lineups, match_id=match_id)
    records = []
    for team, df in lineups.items():
        for rec in df_to_records(df):
            rec["team"] = team
            records.append(rec)

    target_out = legacy_out if (legacy_out.exists() and not prefixed_out.exists()) else prefixed_out
    write_json(target_out, records)
    return True


def fetch_competition(comp: dict, force: bool, pause: float) -> dict:
    key = _sanitize_key(comp["key"])
    base = RAW_DIR / key
    events_dir = base / "events"
    lineups_dir = base / "lineups"
    match_ids: list[int] = comp["match_ids"]

    log(f"== {comp['competition']} {comp['season']} ({key}) — {len(match_ids)} matches ==")

    total = len(match_ids)
    downloaded = 0
    cached = 0
    failed = 0

    for i, match_id in enumerate(match_ids, start=1):
        try:
            got_ev = fetch_events(match_id, events_dir, force)
            got_lu = fetch_lineups(match_id, lineups_dir, force)
            if got_ev or got_lu:
                downloaded += 1
                log(f"{key}: {i}/{total} match {match_id} downloaded")
                if pause > 0:
                    time.sleep(pause)
            else:
                cached += 1
                if i == 1 or i == total or i % 15 == 0:
                    log(f"{key}: {i}/{total} match {match_id} cached (skipped)")
        except Exception as err:
            failed += 1
            log(f"WARNING: {key}: {i}/{total} match {match_id} skipped after error — {err}")

    return {
        "key": key,
        "label": comp["label"],
        "competition": comp["competition"],
        "season": comp["season"],
        "competition_id": comp["competition_id"],
        "season_id": comp["season_id"],
        "matches": total,
        "cached": cached,
        "downloaded_this_run": downloaded,
        "failed": failed,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Fetch modern StatsBomb open data for Football Twin.")
    parser.add_argument(
        "--only",
        nargs="*",
        choices=[t["key"] for t in TARGETS],
        help="Fetch only these competition keys.",
    )
    parser.add_argument("--force", action="store_true", help="Re-download cached files.")
    parser.add_argument(
        "--pause",
        type=float,
        default=0.2,
        help="Seconds to pause between newly downloaded matches (default: 0.2).",
    )
    args = parser.parse_args()

    RAW_DIR.mkdir(parents=True, exist_ok=True)
    comps_df, resolved = discover_competitions()
    write_json(DATA_DIR / "competitions.json", df_to_records(comps_df))

    if args.only:
        only_set = set(args.only)
        resolved = [c for c in resolved if c["key"] in only_set]
    if not resolved:
        log("No target competitions resolved; nothing to do.")
        return 1

    prepared = prepare_competition_matches(resolved)
    if not prepared:
        log("No competition match lists available; nothing to do.")
        return 1

    summary = [fetch_competition(c, args.force, args.pause) for c in prepared]

    # Merge into manifest.json so --only runs preserve previously fetched competition records.
    manifest_path = DATA_DIR / "manifest.json"
    existing_by_key: dict[str, dict] = {}
    if manifest_path.is_file():
        try:
            prev = json.loads(manifest_path.read_text(encoding="utf-8"))
            for item in prev.get("competitions") or []:
                if isinstance(item, dict) and item.get("key"):
                    existing_by_key[str(item["key"])] = item
        except (OSError, json.JSONDecodeError):
            existing_by_key = {}

    for s in summary:
        existing_by_key[s["key"]] = s

    ordered_keys = [t["key"] for t in TARGETS if t["key"] in existing_by_key]
    write_json(manifest_path, {
        "source": "StatsBomb Open Data via statsbombpy",
        "fetched_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "competitions": [existing_by_key[k] for k in ordered_keys],
    })

    log("fetch run complete:")
    for s in summary:
        log(
            f"  {s['key']:<16} total={s['matches']:<3} "
            f"cached={s['cached']:<3} new={s['downloaded_this_run']:<3} failed={s['failed']}"
        )
    return 0


if __name__ == "__main__":
    sys.exit(main())
