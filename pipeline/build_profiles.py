"""Phase 2A — Build per-90 tactical player profiles from cached StatsBomb data.

Reads raw matches, lineups, and gzipped event streams under ``data/raw/`` for:
  * FIFA World Cup 2018 (wc2018) & 2022 (wc2022)
  * UEFA Euro 2020 (euro2020) & 2024 (euro2024)
  * 1. Bundesliga 2023/2024 (bundesliga2324)
  * Copa America 2024 (copa2024)

Aggregates each player's open-play / regulation+ET tactical events by unique
``player_id`` (periods 1-4, excluding penalty shootouts in period 5), computes
minutes played per position bucket (CB, FB, DM/CM, AM/W, ST; GK excluded from
outfield profiles), tags multi-tournament ``competitions`` and
``primary_competition`` (most minutes played), and derives the 12-metric per-90
tactical fingerprint + 18-zone pitch heatmap + PAdj defense.

Outputs (git-ignored):
  data/processed/player_profiles.json
  data/processed/player_profiles.csv

Usage:
  python pipeline/build_profiles.py
"""

from __future__ import annotations

import argparse
import gzip
import json
import math
import sys
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path

import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
RAW_DIR = ROOT / "data" / "raw"
PROCESSED_DIR = ROOT / "data" / "processed"

COMP_LABELS = {
    "wc2018": "WC 2018",
    "euro2020": "Euro 2020",
    "wc2022": "WC 2022",
    "bundesliga2324": "Bundesliga 23/24",
    "euro2024": "Euro 2024",
    "copa2024": "Copa 2024",
}
CHRONO_COMP_ORDER = (
    "WC 2018",
    "Euro 2020",
    "WC 2022",
    "Bundesliga 23/24",
    "Euro 2024",
    "Copa 2024",
)

# Safe bounds on team possession share for PAdj = metric * (0.5 / (1 - poss))
# Clamping poss to [0.25, 0.72] bounds the PAdj multiplier cleanly to [0.67, 1.79].
PADJ_POSS_MIN = 0.25
PADJ_POSS_MAX = 0.72

NON_PLAY_ADMIN_EVENTS = frozenset({
    "Starting XI",
    "Half Start",
    "Half End",
    "Substitution",
    "Tactical Shift",
    "Injury Stoppage",
    "Referee Ball-Drop",
    "Player Off",
    "Player On",
    "Bad Behaviour",
})

OUTFIELD_BUCKETS = ("CB", "FB", "DM/CM", "AM/W", "ST")

# Official StatsBomb position names -> clean scouting role buckets.
POSITION_TO_BUCKET: dict[str, str] = {
    "Goalkeeper": "GK",
    # Center Backs
    "Center Back": "CB",
    "Centre Back": "CB",
    "Left Center Back": "CB",
    "Left Centre Back": "CB",
    "Right Center Back": "CB",
    "Right Centre Back": "CB",
    # Fullbacks & Wing-Backs
    "Left Back": "FB",
    "Right Back": "FB",
    "Left Wing Back": "FB",
    "Right Wing Back": "FB",
    # Defensive & Central Midfielders
    "Center Defensive Midfield": "DM/CM",
    "Centre Defensive Midfield": "DM/CM",
    "Left Defensive Midfield": "DM/CM",
    "Right Defensive Midfield": "DM/CM",
    "Center Midfield": "DM/CM",
    "Centre Midfield": "DM/CM",
    "Left Center Midfield": "DM/CM",
    "Left Centre Midfield": "DM/CM",
    "Right Center Midfield": "DM/CM",
    "Right Centre Midfield": "DM/CM",
    # Attacking Midfielders & Wingers
    "Center Attacking Midfield": "AM/W",
    "Centre Attacking Midfield": "AM/W",
    "Left Attacking Midfield": "AM/W",
    "Right Attacking Midfield": "AM/W",
    "Left Wing": "AM/W",
    "Right Wing": "AM/W",
    "Left Midfield": "AM/W",
    "Right Midfield": "AM/W",
    # Strikers / Center Forwards
    "Center Forward": "ST",
    "Centre Forward": "ST",
    "Striker": "ST",
    "Left Center Forward": "ST",
    "Left Centre Forward": "ST",
    "Right Center Forward": "ST",
    "Right Centre Forward": "ST",
    "Secondary Striker": "ST",
}

PERIOD_REG_WINDOW: dict[int, tuple[float, float]] = {
    1: (0.0, 45.0),
    2: (45.0, 90.0),
    3: (90.0, 105.0),
    4: (105.0, 120.0),
}

DEAD_BALL_PASS_TYPES = frozenset({"Corner", "Free Kick", "Goal Kick", "Throw-in", "Kick Off"})
RESTART_SPATIAL_EXCLUDED = frozenset({"Corner", "Throw-in", "Goal Kick", "Kick Off"})
EXCLUDED_PASS_OUTCOMES = frozenset({"Unknown", "Injury Clearance"})
LOST_INTERCEPTION_OUTCOMES = frozenset({"Lost", "Lost In Play", "Lost Out"})

ACTIVE_SPATIAL_EVENTS = frozenset({
    "Pass",
    "Carry",
    "Ball Receipt*",
    "Ball Receipt",
    "Shot",
    "Dribble",
    "Pressure",
    "Duel",
    "Interception",
    "Ball Recovery",
    "Clearance",
    "Block",
    "Foul Committed",
    "Foul Won",
    "Miscontrol",
    "Dispossessed",
    "50/50",
    "Shield",
})

ON_BALL_ZONE_EVENTS = ACTIVE_SPATIAL_EVENTS - frozenset({"Pressure", "Foul Committed"})

PITCH_COLS = 6  # 6 length zones across 120 yards (20 yd each, own -> opp goal)
PITCH_ROWS = 3  # 3 width channels across 80 yards (Left, Center, Right)

GOAL_X = 120.0
GOAL_Y = 40.0


def _pitch_zone_index(x: float, y: float) -> int:
    """Map StatsBomb (x in 0..120, y in 0..80) to row-major 3x6 index (0..17)."""
    col = min(PITCH_COLS - 1, max(0, int(x // (120.0 / PITCH_COLS))))
    row = min(PITCH_ROWS - 1, max(0, int((y * PITCH_ROWS) // 80.0)))
    return row * PITCH_COLS + col


def log(msg: str) -> None:
    print(f"[profiles] {msg}", flush=True)


def _name(val) -> str | None:
    if val is None:
        return None
    if isinstance(val, dict):
        return val.get("name")
    if isinstance(val, str):
        return val
    return str(val)


def _parse_clock_minutes(clock: str | None) -> float | None:
    if not clock or not isinstance(clock, str):
        return None
    parts = clock.strip().split(":")
    try:
        if len(parts) == 2:
            return int(parts[0]) + int(parts[1]) / 60.0
        if len(parts) == 3:
            return int(parts[0]) * 60.0 + int(parts[1]) + float(parts[2]) / 60.0
    except ValueError:
        return None
    return None


def _in_penalty_box(x: float, y: float) -> bool:
    return x >= 102.0 and 18.0 <= y <= 62.0


def _goal_distance(x: float, y: float) -> float:
    return math.hypot(GOAL_X - x, GOAL_Y - y)


def _is_progressive_move(x0: float, y0: float, x1: float, y1: float, min_box_dist: float = 0.0) -> bool:
    """Progressive action toward (120, 40) on a 120x80 StatsBomb pitch."""
    if x1 < 48.0:
        return False
    gain = _goal_distance(x0, y0) - _goal_distance(x1, y1)
    if gain >= 10.0:
        return True
    if _in_penalty_box(x1, y1) and not _in_penalty_box(x0, y0):
        if min_box_dist <= 0.0 or math.hypot(x1 - x0, y1 - y0) >= min_box_dist:
            return True
    return False


def _stint_minutes(
    stint: dict,
    max_period: int,
    period_actual_end: dict[int, float],
) -> tuple[float, float]:
    """Return (regulation_clamped_minutes, raw_minutes) across periods 1..4."""
    p_start = int(stint.get("from_period") or 1)
    if p_start > 4:
        return 0.0, 0.0
    p_end_raw = stint.get("to_period")
    p_end = min(int(p_end_raw) if p_end_raw is not None else max_period, max_period, 4)
    if p_end < p_start:
        return 0.0, 0.0

    t_from = _parse_clock_minutes(stint.get("from"))
    t_to = _parse_clock_minutes(stint.get("to")) if stint.get("to") is not None else None

    reg_total = 0.0
    raw_total = 0.0
    for p in range(p_start, p_end + 1):
        win_lo, win_hi = PERIOD_REG_WINDOW[p]
        act_hi = max(win_hi, period_actual_end.get(p, win_hi))
        s = t_from if (p == p_start and t_from is not None) else win_lo
        e = t_to if (p == p_end and t_to is not None) else act_hi

        reg_s = min(max(s, win_lo), win_hi)
        reg_e = min(max(e, win_lo), win_hi)
        if reg_e > reg_s:
            reg_total += reg_e - reg_s
        if e > s:
            raw_total += e - s

    return reg_total, raw_total


def _fallback_stints_from_events(
    events: list[dict],
    name_to_pid: dict[tuple[str, str], int],
    max_period: int,
) -> dict[int, list[dict]]:
    """Derive basic playing stints from Starting XI & Substitution events if lineup lacks positions."""
    active: dict[int, dict] = {}
    stints: dict[int, list[dict]] = defaultdict(list)

    for ev in events:
        period = int(ev.get("period") or 1)
        if period > 4:
            continue
        ev_type = _name(ev.get("type"))
        team = _name(ev.get("team")) or ""
        clock = f"{int(ev.get('minute') or 0):02d}:{int(ev.get('second') or 0):02d}"

        if ev_type == "Starting XI":
            lineup = ev.get("tactics_lineup")
            if lineup is None and isinstance(ev.get("tactics"), dict):
                lineup = ev["tactics"].get("lineup")
            for item in lineup or []:
                pl = item.get("player") or {}
                pos = _name(item.get("position")) or ""
                pid = pl.get("id")
                if pid is None and pl.get("name"):
                    pid = name_to_pid.get((team, pl["name"]))
                if pid is not None:
                    active[int(pid)] = {
                        "position": pos,
                        "from": "00:00",
                        "from_period": 1,
                        "to": None,
                        "to_period": None,
                    }

        elif ev_type == "Substitution":
            raw_pid = ev.get("player_id")
            off_pid = int(raw_pid) if raw_pid is not None else None
            off_pos = _name(ev.get("position")) or ""
            if off_pid is not None and off_pid in active:
                cur = active.pop(off_pid)
                cur["to"] = clock
                cur["to_period"] = period
                if not off_pos:
                    off_pos = cur.get("position") or ""
                stints[off_pid].append(cur)

            rep_name = _name(ev.get("substitution_replacement"))
            rep_id = ev.get("substitution_replacement_id")
            on_pid = int(rep_id) if rep_id is not None else (
                name_to_pid.get((team, rep_name)) if rep_name else None
            )
            if on_pid is not None:
                active[on_pid] = {
                    "position": off_pos,
                    "from": clock,
                    "from_period": period,
                    "to": None,
                    "to_period": None,
                }

    for pid, cur in active.items():
        cur["to_period"] = max_period
        stints[pid].append(cur)

    return stints


def _new_player_accumulator() -> dict:
    return {
        "player_id": 0,
        "full_name": "",
        "nickname": "",
        "team_minutes": defaultdict(float),
        "comp_minutes": defaultdict(float),
        "competitions": set(),
        "matches": 0,
        "minutes": 0.0,
        "poss_weighted_sum": 0.0,
        "poss_minutes_sum": 0.0,
        "bucket_minutes": defaultdict(float),
        "raw_pos_minutes": defaultdict(float),
        "event_pos_counts": defaultdict(int),
        # Tactical raw counters
        "passes_attempted": 0,
        "passes_completed": 0,
        "progressive_passes": 0,
        "progressive_carries": 0,
        "box_entries": 0,
        "key_passes": 0,
        "npxg": 0.0,
        "xa": 0.0,
        "shots": 0,
        "successful_dribbles": 0,
        "pressures": 0,
        "tackles_interceptions": 0,
        "sum_x": 0.0,
        "sum_y": 0.0,
        "loc_count": 0,
        "zone_counts": [0] * (PITCH_COLS * PITCH_ROWS),
        "zone_total": 0,
        "spatial_zone_counts": [0] * (PITCH_COLS * PITCH_ROWS),
    }


def _load_events_gz(path: Path) -> list[dict]:
    with gzip.open(path, "rt", encoding="utf-8") as fh:
        return json.load(fh)


def process_match(
    comp_label: str,
    lineup_path: Path,
    events_path: Path,
    players: dict[int, dict],
    team_poss_totals: dict[str, list[float]],
) -> None:
    lineup_records: list[dict] = json.loads(lineup_path.read_text(encoding="utf-8"))
    events: list[dict] = _load_events_gz(events_path)

    # Determine regulation / extra-time periods & match possession-event share per team.
    period_actual_end: dict[int, float] = {}
    match_poss_counts: dict[str, int] = defaultdict(int)
    max_period = 2
    for ev in events:
        p = int(ev.get("period") or 1)
        if p > 4:
            continue
        if p > max_period:
            max_period = p
        ts = int(ev.get("minute") or 0) + int(ev.get("second") or 0) / 60.0
        if ts > period_actual_end.get(p, 0.0):
            period_actual_end[p] = ts

        ev_type = _name(ev.get("type")) or ""
        if ev_type not in NON_PLAY_ADMIN_EVENTS:
            poss_team = (_name(ev.get("possession_team")) or "").strip()
            if poss_team:
                match_poss_counts[poss_team] += 1

    total_poss_events = sum(match_poss_counts.values())
    match_team_poss: dict[str, float] = {}
    if total_poss_events > 0:
        for t_name, cnt in match_poss_counts.items():
            share = cnt / float(total_poss_events)
            match_team_poss[t_name] = share
            team_poss_totals[t_name].append(share)

    name_to_pid: dict[tuple[str, str], int] = {}
    has_any_lineup_positions = False
    for rec in lineup_records:
        pid = rec.get("player_id")
        if pid is None:
            continue
        pid_int = int(pid)
        p_name = rec.get("player_name") or ""
        team = _name(rec.get("team")) or _name(rec.get("country")) or ""
        if p_name:
            name_to_pid[(team, p_name)] = pid_int
        if rec.get("positions"):
            has_any_lineup_positions = True

    fallback_stints = (
        {}
        if has_any_lineup_positions
        else _fallback_stints_from_events(events, name_to_pid, max_period)
    )

    # 1. Process lineups -> metadata, minutes, and position stints.
    appeared_in_match: set[int] = set()
    for rec in lineup_records:
        raw_pid = rec.get("player_id")
        if raw_pid is None:
            continue
        pid = int(raw_pid)
        acc = players[pid]
        acc["player_id"] = pid

        full_name = (rec.get("player_name") or "").strip()
        nickname = (rec.get("player_nickname") or "").strip()
        if full_name:
            acc["full_name"] = full_name
        if nickname:
            acc["nickname"] = nickname

        team = (_name(rec.get("team")) or _name(rec.get("country")) or "").strip()
        stints = rec.get("positions") or fallback_stints.get(pid) or []
        if not stints:
            continue

        match_reg_mins = 0.0
        match_raw_mins = 0.0
        stint_pos_records: list[tuple[str, float]] = []
        for st in stints:
            reg_m, raw_m = _stint_minutes(st, max_period, period_actual_end)
            match_reg_mins += reg_m
            match_raw_mins += raw_m
            pos_name = (_name(st.get("position")) or "").strip()
            stint_pos_records.append((pos_name, reg_m if reg_m > 0 else raw_m))

        # Stoppage-time substitute safeguard: ensure >= 1.0 min if player entered pitch.
        match_mins = match_reg_mins
        if match_mins < 1.0 and (match_raw_mins > 0.0 or len(stints) > 0):
            # Verify stint actually started in periods 1..4
            valid_entry = any(int(s.get("from_period") or 1) <= 4 for s in stints)
            if valid_entry:
                match_mins = max(1.0, min(match_raw_mins, 5.0))

        if match_mins <= 0.0:
            continue

        appeared_in_match.add(pid)
        acc["matches"] += 1
        acc["minutes"] += match_mins
        acc["competitions"].add(comp_label)
        acc["comp_minutes"][comp_label] += match_mins
        if team:
            acc["team_minutes"][team] += match_mins
            t_poss = match_team_poss.get(team)
            if t_poss is not None:
                acc["poss_weighted_sum"] += match_mins * t_poss
                acc["poss_minutes_sum"] += match_mins

        for pos_name, dur in stint_pos_records:
            weight = dur if dur > 0.0 else match_mins / max(len(stint_pos_records), 1)
            if pos_name:
                acc["raw_pos_minutes"][pos_name] += weight
                bucket = POSITION_TO_BUCKET.get(pos_name)
                if bucket:
                    acc["bucket_minutes"][bucket] += weight

    # 2. First pass over events (periods 1..4): index shots & passes for exact xA attribution.
    pass_owner_by_id: dict[str, int] = {}
    shot_xg_by_id: dict[str, float] = {}
    xa_links: set[tuple[str, str]] = set()  # (pass_id, shot_id) pairs to prevent double-counting
    assisted_shot_by_pass: dict[str, str] = {}

    for ev in events:
        period = int(ev.get("period") or 1)
        if period > 4:
            continue
        raw_pid = ev.get("player_id")
        if raw_pid is None:
            continue
        pid = int(raw_pid)
        ev_id = ev.get("id")
        ev_type = _name(ev.get("type"))

        if ev_type == "Pass" and isinstance(ev_id, str):
            pass_owner_by_id[ev_id] = pid
            assisted_shot_id = ev.get("pass_assisted_shot_id")
            if isinstance(assisted_shot_id, str) and assisted_shot_id:
                assisted_shot_by_pass[ev_id] = assisted_shot_id

        elif ev_type == "Shot" and isinstance(ev_id, str):
            xg_val = ev.get("shot_statsbomb_xg")
            xg = float(xg_val) if xg_val is not None and not pd.isna(xg_val) else 0.0
            shot_xg_by_id[ev_id] = xg
            kp_id = ev.get("shot_key_pass_id")
            if isinstance(kp_id, str) and kp_id:
                xa_links.add((kp_id, ev_id))

    for pass_id, shot_id in assisted_shot_by_pass.items():
        if shot_id in shot_xg_by_id:
            xa_links.add((pass_id, shot_id))

    for pass_id, shot_id in xa_links:
        passer_pid = pass_owner_by_id.get(pass_id)
        if passer_pid is not None and shot_id in shot_xg_by_id:
            players[passer_pid]["xa"] += shot_xg_by_id[shot_id]
            players[passer_pid]["key_passes"] += 1

    # 3. Second pass over events (periods 1..4): accumulate tactical & spatial actions.
    for ev in events:
        period = int(ev.get("period") or 1)
        if period > 4:
            continue
        raw_pid = ev.get("player_id")
        if raw_pid is None:
            continue
        pid = int(raw_pid)
        acc = players[pid]
        if not acc["player_id"]:
            acc["player_id"] = pid
            acc["full_name"] = (_name(ev.get("player")) or "").strip()

        ev_type = _name(ev.get("type")) or ""
        pos_name = (_name(ev.get("position")) or "").strip()
        if pos_name:
            acc["event_pos_counts"][pos_name] += 1

        loc = ev.get("location")
        has_loc = (
            isinstance(loc, (list, tuple))
            and len(loc) >= 2
            and loc[0] is not None
            and loc[1] is not None
        )
        x0 = float(loc[0]) if has_loc else 0.0
        y0 = float(loc[1]) if has_loc else 0.0

        # Spatial action coordinates & 18-zone (6x3) pitch heatmap (exclude dead-ball restarts).
        if has_loc and ev_type in ACTIVE_SPATIAL_EVENTS:
            pass_subtype = _name(ev.get("pass_type")) if ev_type == "Pass" else None
            if pass_subtype not in RESTART_SPATIAL_EXCLUDED:
                acc["sum_x"] += x0
                acc["sum_y"] += y0
                acc["loc_count"] += 1
                z_idx = _pitch_zone_index(x0, y0)
                acc["spatial_zone_counts"][z_idx] += 1
                if ev_type in ON_BALL_ZONE_EVENTS:
                    acc["zone_counts"][z_idx] += 1
                    acc["zone_total"] += 1

        # Category 1: Possession & Progression
        if ev_type == "Pass":
            outcome = _name(ev.get("pass_outcome"))
            if outcome not in EXCLUDED_PASS_OUTCOMES:
                acc["passes_attempted"] += 1
                completed = outcome is None
                if completed:
                    acc["passes_completed"] += 1
                    pass_subtype = _name(ev.get("pass_type"))
                    end_loc = ev.get("pass_end_location")
                    if (
                        has_loc
                        and pass_subtype not in DEAD_BALL_PASS_TYPES
                        and isinstance(end_loc, (list, tuple))
                        and len(end_loc) >= 2
                        and end_loc[0] is not None
                        and end_loc[1] is not None
                    ):
                        end_x = float(end_loc[0])
                        end_y = float(end_loc[1])
                        if _is_progressive_move(x0, y0, end_x, end_y):
                            acc["progressive_passes"] += 1
                        if _in_penalty_box(end_x, end_y) and not _in_penalty_box(x0, y0):
                            acc["box_entries"] += 1

        elif ev_type == "Carry":
            end_loc = ev.get("carry_end_location")
            if (
                has_loc
                and isinstance(end_loc, (list, tuple))
                and len(end_loc) >= 2
                and end_loc[0] is not None
                and end_loc[1] is not None
            ):
                end_x = float(end_loc[0])
                end_y = float(end_loc[1])
                if _is_progressive_move(x0, y0, end_x, end_y, min_box_dist=5.0):
                    acc["progressive_carries"] += 1
                if _in_penalty_box(end_x, end_y) and not _in_penalty_box(x0, y0):
                    acc["box_entries"] += 1

        # Category 2: Attacking & Creation (npxG, Shots, Successful Dribbles; xA handled above)
        elif ev_type == "Shot":
            shot_subtype = _name(ev.get("shot_type"))
            if shot_subtype != "Penalty":
                acc["shots"] += 1
                xg_val = ev.get("shot_statsbomb_xg")
                if xg_val is not None and not pd.isna(xg_val):
                    acc["npxg"] += float(xg_val)

        elif ev_type == "Dribble":
            if _name(ev.get("dribble_outcome")) == "Complete":
                acc["successful_dribbles"] += 1

        # Category 3: Defending (Pressures, Tackles + Interceptions)
        elif ev_type == "Pressure":
            acc["pressures"] += 1

        elif ev_type == "Duel":
            if _name(ev.get("duel_type")) == "Tackle":
                acc["tackles_interceptions"] += 1

        elif ev_type == "Interception":
            int_outcome = _name(ev.get("interception_outcome"))
            if int_outcome not in LOST_INTERCEPTION_OUTCOMES:
                acc["tackles_interceptions"] += 1

        # Rare edge case: player appeared in events without lineup stints
        if pid not in appeared_in_match and acc["minutes"] == 0.0 and has_loc:
            team = (_name(ev.get("team")) or "").strip()
            if team and not acc["team_minutes"]:
                acc["team_minutes"][team] += 1.0


def _resolve_positions(acc: dict) -> tuple[str, str]:
    """Return (pos_group, primary_raw_position) weighted by minutes (fallback to event counts)."""
    bucket_mins: dict[str, float] = dict(acc["bucket_minutes"])
    raw_mins: dict[str, float] = dict(acc["raw_pos_minutes"])

    if not bucket_mins and acc["event_pos_counts"]:
        for pos_name, cnt in acc["event_pos_counts"].items():
            raw_mins[pos_name] = float(cnt)
            b = POSITION_TO_BUCKET.get(pos_name)
            if b:
                bucket_mins[b] = bucket_mins.get(b, 0.0) + float(cnt)

    if not bucket_mins:
        return "UNKNOWN", "Unknown"

    pos_group = max(bucket_mins.items(), key=lambda kv: kv[1])[0]
    matching_raw = {
        pos: m for pos, m in raw_mins.items() if POSITION_TO_BUCKET.get(pos) == pos_group
    }
    primary_raw = (
        max(matching_raw.items(), key=lambda kv: kv[1])[0]
        if matching_raw
        else max(raw_mins.items(), key=lambda kv: kv[1])[0]
    )
    return pos_group, primary_raw


def _resolve_match_file(folder: Path, prefixed_name: str, legacy_name: str) -> Path | None:
    """Resolve either match_<id>.* or legacy <id>.* cached file if non-empty."""
    for name in (prefixed_name, legacy_name):
        candidate = folder / name
        try:
            if candidate.is_file() and candidate.stat().st_size > 0:
                return candidate
        except OSError:
            continue
    return None


def discover_available_competitions() -> list[tuple[str, str, Path]]:
    available: list[tuple[str, str, Path]] = []
    for key, label in COMP_LABELS.items():
        comp_dir = RAW_DIR / key
        if (comp_dir / "matches.json").is_file():
            available.append((key, label, comp_dir))
    return available


def build_all_profiles() -> dict:
    available_comps = discover_available_competitions()
    if not available_comps:
        raise FileNotFoundError(
            f"No fetched competition data found under {RAW_DIR}. "
            "Run 'python pipeline/fetch_data.py' first."
        )

    players: dict[int, dict] = defaultdict(_new_player_accumulator)
    team_poss_totals: dict[str, list[float]] = defaultdict(list)
    seen_match_ids: set[int] = set()
    total_matches = 0

    for key, label, comp_dir in available_comps:
        matches = json.loads((comp_dir / "matches.json").read_text(encoding="utf-8"))
        comp_loaded = 0
        for m in matches:
            raw_mid = m.get("match_id")
            if raw_mid is None:
                continue
            mid = int(raw_mid)
            if mid <= 0 or mid in seen_match_ids:
                continue

            lu_path = _resolve_match_file(comp_dir / "lineups", f"match_{mid}.json", f"{mid}.json")
            ev_path = _resolve_match_file(comp_dir / "events", f"match_{mid}.json.gz", f"{mid}.json.gz")
            if lu_path is None or ev_path is None:
                continue

            try:
                process_match(label, lu_path, ev_path, players, team_poss_totals)
                seen_match_ids.add(mid)
                comp_loaded += 1
                total_matches += 1
            except (OSError, EOFError, json.JSONDecodeError, ValueError) as err:
                log(f"WARNING: {label} ({key}) match {mid} skipped due to corrupt cache ({err})")
        log(f"{label:<16} ({key}): processed {comp_loaded} matches")

    team_avg_poss: dict[str, float] = {
        t: (sum(vals) / len(vals)) for t, vals in team_poss_totals.items() if vals
    }
    comp_rank = {c: idx for idx, c in enumerate(CHRONO_COMP_ORDER)}
    outfield_profiles: list[dict] = []
    excluded_gk = 0

    for pid, acc in players.items():
        mins = acc["minutes"]
        if mins <= 0.0:
            continue

        pos_group, primary_pos = _resolve_positions(acc)
        if pos_group == "GK":
            excluded_gk += 1
            continue
        if pos_group not in OUTFIELD_BUCKETS:
            continue
        if acc["loc_count"] == 0:
            continue

        nineties = mins / 90.0
        passes_att = acc["passes_attempted"]
        passes_cmp = acc["passes_completed"]
        pass_pct = (passes_cmp / passes_att * 100.0) if passes_att > 0 else 0.0

        display_name = acc["nickname"] or acc["full_name"] or f"Player {pid}"
        full_name = acc["full_name"] or display_name
        sorted_teams = [
            t for t, _ in sorted(acc["team_minutes"].items(), key=lambda kv: (-kv[1], kv[0]))
        ]
        primary_team = sorted_teams[0] if sorted_teams else "Unknown"
        team = " / ".join(sorted_teams[:2]) if sorted_teams else "Unknown"
        comps = [c for c in CHRONO_COMP_ORDER if c in acc["competitions"]]
        if not comps and acc["competitions"]:
            comps = sorted(acc["competitions"])
        primary_competition = (
            max(comps, key=lambda c: (acc["comp_minutes"].get(c, 0.0), comp_rank.get(c, 0)))
            if comps
            else "Unknown"
        )
        matches_played = int(acc["matches"])
        npxg_per_shot = round(acc["npxg"] / acc["shots"], 3) if acc["shots"] > 0 else 0.0
        small_sample = bool(mins < 360.0)

        # Minute-weighted team match possession share (fallback to primary team average, then 0.50).
        if acc["poss_minutes_sum"] > 0.0:
            team_poss = acc["poss_weighted_sum"] / acc["poss_minutes_sum"]
        else:
            team_poss = team_avg_poss.get(primary_team, 0.5)
        clamped_poss = min(max(team_poss, PADJ_POSS_MIN), PADJ_POSS_MAX)
        padj_multiplier = 0.5 / (1.0 - clamped_poss)

        raw_pressures_p90 = acc["pressures"] / nineties
        raw_tkl_int_p90 = acc["tackles_interceptions"] / nineties
        padj_metrics = {
            "pressures_p90": round(raw_pressures_p90 * padj_multiplier, 2),
            "tackles_interceptions_p90": round(raw_tkl_int_p90 * padj_multiplier, 2),
        }

        # Threat efficiency raw index: xG + shot-creating output converted per progressive/box action.
        prog_passes_p90 = acc["progressive_passes"] / nineties
        prog_carries_p90 = acc["progressive_carries"] / nineties
        box_entries_p90 = acc["box_entries"] / nineties
        npxg_p90_val = acc["npxg"] / nineties
        xa_p90_val = acc["xa"] / nineties
        shots_p90_val = acc["shots"] / nineties
        key_passes_p90_val = acc["key_passes"] / nineties
        threat_output_p90 = npxg_p90_val + xa_p90_val + 0.04 * (shots_p90_val + key_passes_p90_val)
        prog_territory_p90 = prog_passes_p90 + prog_carries_p90 + box_entries_p90
        threat_efficiency_raw = round(threat_output_p90 / (prog_territory_p90 + 2.5), 4)

        if acc["zone_total"] > 0:
            z_tot = float(acc["zone_total"])
            pitch_zones = [round(c / z_tot, 4) for c in acc["zone_counts"]]
        else:
            s_tot = float(acc["loc_count"])
            pitch_zones = [round(c / s_tot, 4) for c in acc["spatial_zone_counts"]]

        outfield_profiles.append({
            "id": pid,
            "name": display_name,
            "full_name": full_name,
            "team": team,
            "competitions": comps,
            "primary_competition": primary_competition,
            "matches": matches_played,
            "matches_played": matches_played,
            "minutes": round(mins, 1),
            "small_sample": small_sample,
            "npxg_per_shot": npxg_per_shot,
            "team_possession": round(team_poss, 4),
            "padj_multiplier": round(padj_multiplier, 4),
            "padj_metrics": padj_metrics,
            "box_entries_p90": round(box_entries_p90, 2),
            "threat_efficiency_raw": threat_efficiency_raw,
            "pos_group": pos_group,
            "primary_position": primary_pos,
            "pitch_zones": pitch_zones,
            "stats": {
                "passes_p90": round(passes_att / nineties, 2),
                "pass_completion_pct": round(pass_pct, 2),
                "progressive_passes_p90": round(prog_passes_p90, 2),
                "progressive_carries_p90": round(prog_carries_p90, 2),
                "npxg_p90": round(npxg_p90_val, 3),
                "xa_p90": round(xa_p90_val, 3),
                "shots_p90": round(shots_p90_val, 2),
                "successful_dribbles_p90": round(acc["successful_dribbles"] / nineties, 2),
                "pressures_p90": round(raw_pressures_p90, 2),
                "tackles_interceptions_p90": round(raw_tkl_int_p90, 2),
                "avg_x": round(acc["sum_x"] / acc["loc_count"], 2),
                "avg_y": round(acc["sum_y"] / acc["loc_count"], 2),
            },
        })

    outfield_profiles.sort(key=lambda p: (-p["minutes"], p["name"]))

    payload = {
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "competitions": [label for _, label, _ in available_comps],
        "matches_processed": total_matches,
        "outfield_players": len(outfield_profiles),
        "goalkeepers_excluded": excluded_gk,
        "players": outfield_profiles,
    }

    PROCESSED_DIR.mkdir(parents=True, exist_ok=True)
    json_out = PROCESSED_DIR / "player_profiles.json"
    tmp_json = json_out.with_suffix(".json.tmp")
    tmp_json.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp_json.replace(json_out)

    # Flat CSV copy for quick analyst inspection
    flat_rows = []
    for p in outfield_profiles:
        row = {
            "id": p["id"],
            "name": p["name"],
            "full_name": p["full_name"],
            "team": p["team"],
            "primary_competition": p["primary_competition"],
            "competitions": " | ".join(p["competitions"]),
            "matches_played": p["matches_played"],
            "minutes": p["minutes"],
            "small_sample": p["small_sample"],
            "team_possession": p["team_possession"],
            "npxg_per_shot": p["npxg_per_shot"],
            "box_entries_p90": p["box_entries_p90"],
            "threat_efficiency_raw": p["threat_efficiency_raw"],
            "padj_pressures_p90": p["padj_metrics"]["pressures_p90"],
            "padj_tackles_interceptions_p90": p["padj_metrics"]["tackles_interceptions_p90"],
            "pos_group": p["pos_group"],
            "primary_position": p["primary_position"],
            **p["stats"],
        }
        flat_rows.append(row)
    pd.DataFrame(flat_rows).to_csv(PROCESSED_DIR / "player_profiles.csv", index=False, encoding="utf-8")

    reliable_270 = sum(1 for p in outfield_profiles if p["minutes"] >= 270.0)
    log(
        f"built {len(outfield_profiles)} outfield profiles "
        f"({reliable_270} with >= 270 mins; {excluded_gk} GKs excluded) -> {json_out}"
    )
    return payload


def main() -> int:
    parser = argparse.ArgumentParser(description="Build per-90 player profiles from StatsBomb events.")
    parser.parse_args()
    build_all_profiles()
    return 0


if __name__ == "__main__":
    sys.exit(main())
