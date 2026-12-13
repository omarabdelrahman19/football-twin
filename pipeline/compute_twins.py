"""Phase 2B — Position-aware similarity engine, percentiles, UMAP 2D & JSON export.

Consumes ``data/processed/player_profiles.json`` (building it automatically if
not yet generated), excludes Goalkeepers, fits ``StandardScaler`` and cosine
``NearestNeighbors`` on reliable outfield profiles (default >= 270 mins),
precomputes 0-99 position-group percentiles, embeds players into a 2D UMAP
"Style Universe", exports ``web/data/players_scouting.json``, and prints a CLI
verification summary for 3 famous players.

Usage:
  python pipeline/compute_twins.py
  python pipeline/compute_twins.py --min-minutes 270
"""

from __future__ import annotations

import argparse
import json
import sys
import unicodedata
import warnings
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
from sklearn.neighbors import NearestNeighbors
from sklearn.preprocessing import StandardScaler

warnings.filterwarnings("ignore", category=FutureWarning)
warnings.filterwarnings("ignore", category=UserWarning, module="umap")

import umap  # noqa: E402

PIPELINE_DIR = Path(__file__).resolve().parent
ROOT = PIPELINE_DIR.parent
if str(PIPELINE_DIR) not in sys.path:
    sys.path.insert(0, str(PIPELINE_DIR))

from build_profiles import (  # noqa: E402
    OUTFIELD_BUCKETS,
    build_all_profiles,
    discover_available_competitions,
)

PROFILES_PATH = ROOT / "data" / "processed" / "player_profiles.json"
WEB_EXPORT_PATH = ROOT / "web" / "data" / "players_scouting.json"

METRICS: list[dict] = [
    # 1. Possession & Progression
    {
        "key": "passes_p90",
        "label": "Passes/90",
        "short_label": "Passes",
        "category": "Possession & Progression",
        "unit": "/90",
        "decimals": 1,
    },
    {
        "key": "pass_completion_pct",
        "label": "Pass Completion %",
        "short_label": "Pass %",
        "category": "Possession & Progression",
        "unit": "%",
        "decimals": 1,
    },
    {
        "key": "progressive_passes_p90",
        "label": "Progressive Passes/90",
        "short_label": "Prog Passes",
        "category": "Possession & Progression",
        "unit": "/90",
        "decimals": 2,
    },
    {
        "key": "progressive_carries_p90",
        "label": "Progressive Carries/90",
        "short_label": "Prog Carries",
        "category": "Possession & Progression",
        "unit": "/90",
        "decimals": 2,
    },
    # 2. Attacking & Creation
    {
        "key": "npxg_p90",
        "label": "npxG/90",
        "short_label": "npxG",
        "category": "Attacking & Creation",
        "unit": "/90",
        "decimals": 2,
    },
    {
        "key": "xa_p90",
        "label": "xA/90",
        "short_label": "xA",
        "category": "Attacking & Creation",
        "unit": "/90",
        "decimals": 2,
    },
    {
        "key": "shots_p90",
        "label": "Shots/90",
        "short_label": "Shots",
        "category": "Attacking & Creation",
        "unit": "/90",
        "decimals": 2,
    },
    {
        "key": "successful_dribbles_p90",
        "label": "Successful Dribbles/90",
        "short_label": "Dribbles",
        "category": "Attacking & Creation",
        "unit": "/90",
        "decimals": 2,
    },
    # 3. Defending & Spatial
    {
        "key": "pressures_p90",
        "label": "Pressures/90",
        "short_label": "Pressures",
        "category": "Defending & Spatial",
        "unit": "/90",
        "decimals": 1,
    },
    {
        "key": "tackles_interceptions_p90",
        "label": "Tackles + Interceptions/90",
        "short_label": "Tkl + Int",
        "category": "Defending & Spatial",
        "unit": "/90",
        "decimals": 2,
    },
    {
        "key": "avg_x",
        "label": "Avg Action Height (X)",
        "short_label": "Height (X)",
        "category": "Defending & Spatial",
        "unit": "yd",
        "decimals": 1,
    },
    {
        "key": "avg_y",
        "label": "Width (Avg Y)",
        "short_label": "Width (Y)",
        "category": "Defending & Spatial",
        "unit": "yd",
        "decimals": 1,
    },
]

METRIC_KEYS = [m["key"] for m in METRICS]
METRIC_SHORT_LABELS = [m["short_label"] for m in METRICS]
METRIC_SHORT_BY_KEY = {m["key"]: m["short_label"] for m in METRICS}

POSSESSION_PILLAR_KEYS = (
    "passes_p90",
    "pass_completion_pct",
    "progressive_passes_p90",
    "progressive_carries_p90",
)
ATTACKING_PILLAR_KEYS = (
    "npxg_p90",
    "xa_p90",
    "shots_p90",
    "successful_dribbles_p90",
)
DEFENDING_PILLAR_KEYS = (
    "pressures_p90",
    "tackles_interceptions_p90",
)
# Exclude spatial coordinates (avg_x, avg_y) from performance upgrade/risk trade-offs.
TRADEOFF_METRIC_KEYS = (
    POSSESSION_PILLAR_KEYS + ATTACKING_PILLAR_KEYS + DEFENDING_PILLAR_KEYS
)
TRADEOFF_NOTABLE_DELTA = 5
TRADEOFF_MIN_DELTA = 3
SMALL_SAMPLE_MINUTES = 360.0

FAMOUS_CANDIDATES = [
    "Lionel Messi",
    "Kylian Mbappe",
    "Rodri",
    "Harry Kane",
    "Luka Modric",
    "Jude Bellingham",
    "Toni Kroos",
    "Pedri",
    "Antoine Griezmann",
    "Virgil van Dijk",
]


def log(msg: str) -> None:
    print(f"[twins] {msg}", flush=True)


def _fold_ascii(text: str) -> str:
    norm = unicodedata.normalize("NFKD", text or "")
    return "".join(ch for ch in norm if not unicodedata.combining(ch)).lower().strip()


def _percentile_0_99(ref_values: np.ndarray, value: float) -> int:
    n = len(ref_values)
    if n == 0:
        return 50
    lt = int(np.sum(ref_values < value))
    eq = int(np.sum(ref_values == value))
    rank = ((lt + 0.5 * eq) / n) * 100.0
    return int(np.clip(np.floor(rank), 0, 99))


def _l2_normalize_rows(mat: np.ndarray) -> np.ndarray:
    norms = np.linalg.norm(mat, axis=1, keepdims=True)
    norms = np.maximum(norms, 1e-9)
    return mat / norms


def _cosine_distance_to_score(cosine_dist: float) -> float:
    sim = 1.0 - float(cosine_dist)
    return round(float(np.clip(sim * 100.0, 0.0, 100.0)), 1)


def _top_similarity_drivers(
    raw_a: np.ndarray,
    raw_b: np.ndarray,
    z_a: np.ndarray,
    z_b: np.ndarray,
    u_a: np.ndarray,
    u_b: np.ndarray,
    top_k: int = 3,
) -> list[dict]:
    """Return top-k metrics with smallest standardized cosine deltas."""
    u_deltas = np.abs(u_a - u_b)
    z_deltas = np.abs(z_a - z_b)
    ranked = sorted(
        range(len(METRIC_KEYS)),
        key=lambda k: (
            1 if (raw_a[k] == 0.0 and raw_b[k] == 0.0) else 0,
            float(u_deltas[k]),
            float(z_deltas[k]),
        ),
    )
    drivers = []
    for k in ranked[:top_k]:
        drivers.append({
            "key": METRIC_KEYS[k],
            "label": METRIC_SHORT_LABELS[k],
            "delta": round(float(z_deltas[k]), 3),
        })
    return drivers


def _compute_pillars(pcts: dict[str, int]) -> dict[str, int]:
    """Compute 0-99 average percentile scores for the 3 tactical pillars."""
    poss = round(sum(pcts[k] for k in POSSESSION_PILLAR_KEYS) / len(POSSESSION_PILLAR_KEYS))
    att = round(sum(pcts[k] for k in ATTACKING_PILLAR_KEYS) / len(ATTACKING_PILLAR_KEYS))
    dfd = round(sum(pcts[k] for k in DEFENDING_PILLAR_KEYS) / len(DEFENDING_PILLAR_KEYS))
    return {
        "possession_index": int(np.clip(poss, 0, 99)),
        "attacking_index": int(np.clip(att, 0, 99)),
        "defending_index": int(np.clip(dfd, 0, 99)),
    }


def _assign_archetype(
    pos_group: str,
    pcts: dict[str, int],
    npxg_per_shot: float,
) -> str:
    """Assign a rule-based football tactical archetype from bucket + top percentile traits."""
    passes = pcts["passes_p90"]
    pass_pct = pcts["pass_completion_pct"]
    prog_p = pcts["progressive_passes_p90"]
    prog_c = pcts["progressive_carries_p90"]
    npxg = pcts["npxg_p90"]
    xa = pcts["xa_p90"]
    shots = pcts["shots_p90"]
    drib = pcts["successful_dribbles_p90"]
    press = pcts["pressures_p90"]
    tkl_int = pcts["tackles_interceptions_p90"]
    height = pcts["avg_x"]

    if pos_group == "CB":
        if prog_c >= 76 and (drib >= 58 or prog_p >= 60):
            return "Carrying / Wide CB"
        if (passes + prog_p + pass_pct) / 3.0 >= 66.0 or (prog_p >= 72 and passes >= 60):
            return "Ball-Playing CB"
        if tkl_int >= 66 or (press >= 68 and height >= 55):
            return "Front-Foot Stopper"
        scores = {
            "Ball-Playing CB": 0.45 * prog_p + 0.35 * passes + 0.20 * pass_pct,
            "Front-Foot Stopper": 0.55 * tkl_int + 0.45 * press,
            "Carrying / Wide CB": 0.65 * prog_c + 0.35 * drib,
            "Deep Cover Defender": 0.55 * pass_pct + 0.45 * (99 - height),
        }
        return max(scores.items(), key=lambda kv: kv[1])[0]

    if pos_group == "FB":
        if xa >= 72 or (height >= 68 and xa >= 58):
            return "Wing-Back Creator"
        if (prog_c + drib) / 2.0 >= 68.0:
            return "Direct Overlapping FB"
        if (passes + prog_p) / 2.0 >= 65.0:
            return "Inverted/Attacking FB"
        if (tkl_int + press) / 2.0 >= 64.0:
            return "Lockdown Defensive FB"
        scores = {
            "Inverted/Attacking FB": 0.45 * prog_p + 0.40 * passes + 0.15 * pass_pct,
            "Direct Overlapping FB": 0.55 * prog_c + 0.45 * drib,
            "Wing-Back Creator": 0.55 * xa + 0.25 * height + 0.20 * npxg,
            "Lockdown Defensive FB": 0.55 * tkl_int + 0.45 * press,
        }
        return max(scores.items(), key=lambda kv: kv[1])[0]

    if pos_group == "DM/CM":
        if (passes >= 68 and prog_p >= 65) or (passes + prog_p + pass_pct) / 3.0 >= 70.0:
            return "Deep-Lying Progressor"
        if (xa + npxg + shots) / 3.0 >= 68.0 or (xa >= 75 and height >= 60):
            return "Advanced Midfield Creator"
        if (prog_c + drib) / 2.0 >= 70.0:
            return "Press-Resistant Carrier"
        if press >= 68 and (tkl_int >= 50 or prog_c >= 52):
            return "Box-to-Box Presser"
        if tkl_int >= 66:
            return "Ball-Winning Anchor"
        scores = {
            "Deep-Lying Progressor": 0.45 * prog_p + 0.35 * passes + 0.20 * pass_pct,
            "Box-to-Box Presser": 0.50 * press + 0.25 * tkl_int + 0.25 * prog_c,
            "Advanced Midfield Creator": 0.45 * xa + 0.30 * npxg + 0.25 * height,
            "Press-Resistant Carrier": 0.55 * prog_c + 0.45 * drib,
            "Ball-Winning Anchor": 0.65 * tkl_int + 0.35 * press,
        }
        return max(scores.items(), key=lambda kv: kv[1])[0]

    if pos_group == "AM/W":
        if (drib >= 72 and prog_c >= 62) or (drib + prog_c) / 2.0 >= 73.0:
            return "Direct Dribbler"
        if (xa + prog_p) / 2.0 >= 68.0 or xa >= 76:
            return "Half-Space Creator"
        if (npxg + shots) / 2.0 >= 70.0:
            return "Inside Goal Threat"
        if (press + tkl_int) / 2.0 >= 68.0:
            return "High-Pressing Winger"
        scores = {
            "Half-Space Creator": 0.50 * xa + 0.30 * prog_p + 0.20 * passes,
            "Direct Dribbler": 0.55 * drib + 0.45 * prog_c,
            "Inside Goal Threat": 0.55 * npxg + 0.45 * shots,
            "High-Pressing Winger": 0.55 * press + 0.45 * tkl_int,
        }
        return max(scores.items(), key=lambda kv: kv[1])[0]

    # ST
    if npxg >= 64 and (passes < 55 or npxg_per_shot >= 0.13):
        return "Poacher / Box Striker"
    if (passes + prog_p + xa) / 3.0 >= 62.0:
        return "Link-Up Forward"
    if (prog_c + drib) / 2.0 >= 64.0:
        return "Mobile Channel Runner"
    if (press + tkl_int) / 2.0 >= 65.0:
        return "Pressing Forward"
    scores = {
        "Poacher / Box Striker": 0.60 * npxg + 0.40 * shots,
        "Link-Up Forward": 0.40 * xa + 0.35 * passes + 0.25 * prog_p,
        "Mobile Channel Runner": 0.50 * prog_c + 0.50 * drib,
        "Pressing Forward": 0.55 * press + 0.45 * tkl_int,
    }
    return max(scores.items(), key=lambda kv: kv[1])[0]


def _compute_tradeoffs(
    target_pcts: dict[str, int],
    cand_pcts: dict[str, int],
    top_n: int = 2,
) -> tuple[list[dict], list[dict], float]:
    """Return (upgrades, risks, avg_percentile_gap) comparing candidate vs target percentiles."""
    diffs = [
        (key, int(cand_pcts[key]) - int(target_pcts[key]))
        for key in TRADEOFF_METRIC_KEYS
    ]
    avg_gap = round(sum(d for _, d in diffs) / float(len(diffs)), 1) if diffs else 0.0

    pos_notable = sorted((d for d in diffs if d[1] >= TRADEOFF_NOTABLE_DELTA), key=lambda x: -x[1])
    if len(pos_notable) < top_n:
        pos_notable = sorted((d for d in diffs if d[1] >= TRADEOFF_MIN_DELTA), key=lambda x: -x[1])

    neg_notable = sorted((d for d in diffs if d[1] <= -TRADEOFF_NOTABLE_DELTA), key=lambda x: x[1])
    if len(neg_notable) < top_n:
        neg_notable = sorted((d for d in diffs if d[1] <= -TRADEOFF_MIN_DELTA), key=lambda x: x[1])

    upgrades = [
        {"key": k, "metric": METRIC_SHORT_BY_KEY[k], "delta_pct": delta}
        for k, delta in pos_notable[:top_n]
    ]
    risks = [
        {"key": k, "metric": METRIC_SHORT_BY_KEY[k], "delta_pct": delta}
        for k, delta in neg_notable[:top_n]
    ]
    return upgrades, risks, avg_gap


def _build_twin_entry(
    target_idx: int,
    cand_idx: int,
    cosine_dist: float,
    players: list[dict],
    percentiles_list: list[dict[str, int]],
    threat_eff_pcts: list[int],
    archetypes: list[str],
    X: np.ndarray,
    Z: np.ndarray,
    U: np.ndarray,
) -> dict:
    cand = players[cand_idx]
    score = _cosine_distance_to_score(cosine_dist)
    drivers = _top_similarity_drivers(
        X[target_idx], X[cand_idx],
        Z[target_idx], Z[cand_idx],
        U[target_idx], U[cand_idx],
    )
    upgrades, risks, avg_gap = _compute_tradeoffs(
        percentiles_list[target_idx],
        percentiles_list[cand_idx],
    )
    comps = cand.get("competitions") or []
    return {
        "id": cand["id"],
        "name": cand["name"],
        "team": cand["team"],
        "competitions": comps,
        "primary_competition": cand.get("primary_competition") or (comps[-1] if comps else "Unknown"),
        "pos_group": cand["pos_group"],
        "primary_position": cand["primary_position"],
        "archetype": archetypes[cand_idx],
        "minutes": cand["minutes"],
        "small_sample": bool(float(cand["minutes"]) < SMALL_SAMPLE_MINUTES),
        "threat_efficiency": threat_eff_pcts[cand_idx],
        "avg_percentile_gap": avg_gap,
        "match_score": score,
        "similarity_score": score,
        "drivers": drivers,
        "key_drivers": drivers,
        "upgrades": upgrades,
        "risks": risks,
    }


def _compute_umap_2d(Z: np.ndarray, rel_indices: list[int], sub_indices: list[int]) -> np.ndarray:
    """Fit 2D cosine UMAP on reliable players and project remaining exported players."""
    n_rel = len(rel_indices)
    coords = np.zeros((len(Z), 2), dtype=np.float64)
    if n_rel < 4:
        return coords

    n_neighbors = max(2, min(15, n_rel - 1))
    reducer = umap.UMAP(
        n_components=2,
        n_neighbors=n_neighbors,
        min_dist=0.18,
        metric="cosine",
        random_state=42,
    )
    rel_coords = reducer.fit_transform(Z[rel_indices])
    coords[rel_indices] = rel_coords

    if sub_indices:
        try:
            coords[sub_indices] = reducer.transform(Z[sub_indices])
        except Exception:
            # Fallback for tiny test datasets where UMAP transform graph is too sparse:
            # place sub-threshold player at cosine-nearest reliable neighbor with tiny offset.
            nn = NearestNeighbors(n_neighbors=1, metric="cosine").fit(Z[rel_indices])
            _, idx = nn.kneighbors(Z[sub_indices])
            coords[sub_indices] = rel_coords[idx[:, 0]]

    # Normalize coordinates to [-1.0, 1.0] anchored on the reliable cohort's bounding box.
    for axis in (0, 1):
        lo = float(np.min(rel_coords[:, axis]))
        hi = float(np.max(rel_coords[:, axis]))
        span = max(hi - lo, 1e-6)
        mid = 0.5 * (hi + lo)
        coords[:, axis] = np.clip((coords[:, axis] - mid) / (0.5 * span), -1.12, 1.12)

    return coords


def compute_and_export(
    default_min_minutes: float = 270.0,
    export_min_minutes: float = 90.0,
    top_k: int = 5,
) -> dict:
    disk_comp_labels = [label for _, label, _ in discover_available_competitions()]
    if PROFILES_PATH.exists():
        raw_payload = json.loads(PROFILES_PATH.read_text(encoding="utf-8"))
        sample_players = raw_payload.get("players") or []
        cached_comps = raw_payload.get("competitions") or []
        required_fields = (
            "pitch_zones",
            "npxg_per_shot",
            "padj_metrics",
            "primary_competition",
            "threat_efficiency_raw",
        )
        if (
            not sample_players
            or any(f not in sample_players[0] for f in required_fields)
            or (disk_comp_labels and cached_comps != disk_comp_labels)
        ):
            log("rebuilding cached player_profiles.json to include all fetched competitions & metrics...")
            raw_payload = build_all_profiles()
    else:
        log("player_profiles.json not found; running build_profiles first...")
        raw_payload = build_all_profiles()

    all_outfield = [
        p for p in raw_payload.get("players", [])
        if p.get("pos_group") in OUTFIELD_BUCKETS
    ]
    if not all_outfield:
        raise RuntimeError("No outfield players found in player_profiles.json.")

    export_cut = min(export_min_minutes, default_min_minutes)
    players = [p for p in all_outfield if float(p["minutes"]) >= export_cut]
    if len(players) < 6:
        players = list(all_outfield)

    rel_indices = [i for i, p in enumerate(players) if float(p["minutes"]) >= default_min_minutes]
    if len(rel_indices) < 6:
        log(
            f"WARNING: only {len(rel_indices)} players meet >= {default_min_minutes:.0f} mins; "
            "falling back to all exported outfield players as reference pool."
        )
        rel_indices = list(range(len(players)))

    rel_set = set(rel_indices)
    sub_indices = [i for i in range(len(players)) if i not in rel_set]

    X = np.array(
        [[float(p["stats"][k]) for k in METRIC_KEYS] for p in players],
        dtype=np.float64,
    )

    # 1. Standardize features on reliable cohort.
    scaler = StandardScaler()
    scaler.fit(X[rel_indices])
    Z = scaler.transform(X)
    if sub_indices:
        Z[sub_indices] = np.clip(Z[sub_indices], -4.5, 4.5)
    U = _l2_normalize_rows(Z)

    # 2. Precompute 0-99 position-group percentiles (Raw, PAdj defense, and Threat Efficiency).
    X_padj = np.array(
        [
            [
                float(p["padj_metrics"]["pressures_p90"]),
                float(p["padj_metrics"]["tackles_interceptions_p90"]),
            ]
            for p in players
        ],
        dtype=np.float64,
    )
    threat_raw_arr = np.array(
        [float(p.get("threat_efficiency_raw", 0.0)) for p in players],
        dtype=np.float64,
    )

    ref_by_bucket: dict[str, np.ndarray] = {}
    ref_padj_by_bucket: dict[str, np.ndarray] = {}
    ref_threat_by_bucket: dict[str, np.ndarray] = {}
    for bucket in OUTFIELD_BUCKETS:
        b_idx = [i for i in rel_indices if players[i]["pos_group"] == bucket]
        if not b_idx:
            b_idx = [i for i in range(len(players)) if players[i]["pos_group"] == bucket]
        use_idx = b_idx if b_idx else rel_indices
        ref_by_bucket[bucket] = X[use_idx]
        ref_padj_by_bucket[bucket] = X_padj[use_idx]
        ref_threat_by_bucket[bucket] = threat_raw_arr[use_idx]

    percentiles_list: list[dict[str, int]] = []
    padj_percentiles_list: list[dict[str, int]] = []
    threat_eff_pcts: list[int] = []
    pillars_list: list[dict[str, int]] = []
    archetypes: list[str] = []
    for i, p in enumerate(players):
        bucket = p["pos_group"]
        ref_mat = ref_by_bucket[bucket]
        pcts = {
            key: _percentile_0_99(ref_mat[:, col_i], float(X[i, col_i]))
            for col_i, key in enumerate(METRIC_KEYS)
        }
        percentiles_list.append(pcts)

        ref_padj = ref_padj_by_bucket[bucket]
        p_press = _percentile_0_99(ref_padj[:, 0], float(X_padj[i, 0]))
        p_tkl = _percentile_0_99(ref_padj[:, 1], float(X_padj[i, 1]))
        padj_def_idx = int(np.clip(round(0.5 * (p_press + p_tkl)), 0, 99))
        padj_percentiles_list.append({
            "pressures_p90": p_press,
            "tackles_interceptions_p90": p_tkl,
            "defending_index": padj_def_idx,
        })

        threat_eff_pcts.append(
            _percentile_0_99(ref_threat_by_bucket[bucket], float(threat_raw_arr[i]))
        )
        pillars_list.append(_compute_pillars(pcts))
        archetypes.append(
            _assign_archetype(bucket, pcts, float(p.get("npxg_per_shot", 0.0)))
        )

    # 3. Cosine NearestNeighbors — All Outfield (against reliable cohort).
    k_all = min(top_k + 1, len(rel_indices))
    nn_all = NearestNeighbors(n_neighbors=k_all, metric="cosine")
    nn_all.fit(Z[rel_indices])
    dists_all, neigh_all = nn_all.kneighbors(Z)

    twins_all_by_player: list[list[dict]] = []
    for i in range(len(players)):
        entries: list[dict] = []
        for dist_val, rel_pos in zip(dists_all[i], neigh_all[i]):
            cand_idx = rel_indices[int(rel_pos)]
            if cand_idx == i:
                continue
            entries.append(
                _build_twin_entry(
                    i, cand_idx, float(dist_val),
                    players, percentiles_list, threat_eff_pcts, archetypes, X, Z, U,
                )
            )
            if len(entries) == top_k:
                break
        twins_all_by_player.append(entries)

    # 4. Cosine NearestNeighbors — Within Same Position Group (against reliable bucket cohort).
    twins_pos_by_player: list[list[dict]] = [[] for _ in players]
    for bucket in OUTFIELD_BUCKETS:
        target_bucket_idx = [i for i, p in enumerate(players) if p["pos_group"] == bucket]
        if not target_bucket_idx:
            continue
        rel_bucket_idx = [i for i in rel_indices if players[i]["pos_group"] == bucket]
        if len(rel_bucket_idx) < 2:
            rel_bucket_idx = target_bucket_idx
        if len(rel_bucket_idx) < 2:
            continue

        k_pos = min(top_k + 1, len(rel_bucket_idx))
        nn_pos = NearestNeighbors(n_neighbors=k_pos, metric="cosine")
        nn_pos.fit(Z[rel_bucket_idx])
        dists_pos, neigh_pos = nn_pos.kneighbors(Z[target_bucket_idx])

        for row_pos, target_idx in enumerate(target_bucket_idx):
            entries = []
            for dist_val, rel_pos in zip(dists_pos[row_pos], neigh_pos[row_pos]):
                cand_idx = rel_bucket_idx[int(rel_pos)]
                if cand_idx == target_idx:
                    continue
                entries.append(
                    _build_twin_entry(
                        target_idx, cand_idx, float(dist_val),
                        players, percentiles_list, threat_eff_pcts, archetypes, X, Z, U,
                    )
                )
                if len(entries) == top_k:
                    break
            twins_pos_by_player[target_idx] = entries

    # 5. UMAP 2D Style Universe projection.
    log(f"fitting 2D cosine UMAP on {len(rel_indices)} reliable outfield players...")
    umap_coords = _compute_umap_2d(Z, rel_indices, sub_indices)

    # 6. Assemble final web JSON payload (no fabricated ages or birthdates).
    enriched_players: list[dict] = []
    for i, p in enumerate(players):
        matches_played = int(p.get("matches_played", p.get("matches", 0)))
        mins_val = float(p["minutes"])
        pillars = pillars_list[i]
        padj_pcts = padj_percentiles_list[i]
        comps = p.get("competitions") or []
        enriched_players.append({
            "id": p["id"],
            "name": p["name"],
            "full_name": p["full_name"],
            "team": p["team"],
            "competitions": comps,
            "primary_competition": p.get("primary_competition") or (comps[-1] if comps else "Unknown"),
            "matches": matches_played,
            "matches_played": matches_played,
            "minutes": p["minutes"],
            "small_sample": bool(mins_val < SMALL_SAMPLE_MINUTES),
            "team_possession": round(float(p.get("team_possession", 0.5)), 4),
            "padj_multiplier": round(float(p.get("padj_multiplier", 1.0)), 4),
            "npxg_per_shot": round(float(p.get("npxg_per_shot", 0.0)), 3),
            "box_entries_p90": round(float(p.get("box_entries_p90", 0.0)), 2),
            "threat_efficiency": threat_eff_pcts[i],
            "threat_efficiency_raw": round(float(p.get("threat_efficiency_raw", 0.0)), 4),
            "pos_group": p["pos_group"],
            "primary_position": p["primary_position"],
            "archetype": archetypes[i],
            "possession_index": pillars["possession_index"],
            "attacking_index": pillars["attacking_index"],
            "defending_index": pillars["defending_index"],
            "padj_defending_index": padj_pcts["defending_index"],
            "pillars": pillars,
            "pitch_zones": p.get("pitch_zones", [0.0] * 18),
            "stats": p["stats"],
            "padj_metrics": p["padj_metrics"],
            "percentiles": percentiles_list[i],
            "padj_percentiles": padj_pcts,
            "z": [round(float(val), 4) for val in Z[i]],
            "umap": {
                "x": round(float(umap_coords[i, 0]), 4),
                "y": round(float(umap_coords[i, 1]), 4),
            },
            "twins_pos": twins_pos_by_player[i],
            "twins_all": twins_all_by_player[i],
        })

    bucket_counts = {
        b: sum(1 for i in rel_indices if players[i]["pos_group"] == b)
        for b in OUTFIELD_BUCKETS
    }

    scouting_payload = {
        "meta": {
            "app": "Football Twin",
            "source": "StatsBomb Open Data",
            "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "competitions": raw_payload.get("competitions", []),
            "matches_processed": raw_payload.get("matches_processed", 0),
            "default_min_minutes": int(default_min_minutes),
            "export_min_minutes": int(export_cut),
            "small_sample_minutes": int(SMALL_SAMPLE_MINUTES),
            "min_minutes_options": [90, 180, 270, 360, 450, 900],
            "position_groups": list(OUTFIELD_BUCKETS),
            "reliable_counts_by_group": bucket_counts,
            "total_exported_players": len(enriched_players),
            "total_reliable_players": len(rel_indices),
            "pitch_grid": {
                "cols": 6,
                "rows": 3,
                "order": "row_major_y3_x6",
                "rows_labels": ["Left", "Center", "Right"],
                "attack_direction": "left_to_right",
            },
            "padj_metric_keys": list(DEFENDING_PILLAR_KEYS),
            "metrics": METRICS,
            "scaler": {
                "mean": [round(float(v), 5) for v in scaler.mean_],
                "scale": [round(float(v), 5) for v in scaler.scale_],
            },
        },
        "players": enriched_players,
    }

    WEB_EXPORT_PATH.parent.mkdir(parents=True, exist_ok=True)
    tmp_out = WEB_EXPORT_PATH.with_suffix(".json.tmp")
    tmp_out.write_text(
        json.dumps(scouting_payload, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )
    tmp_out.replace(WEB_EXPORT_PATH)

    size_kb = WEB_EXPORT_PATH.stat().st_size / 1024.0
    log(
        f"exported {len(enriched_players)} players "
        f"({len(rel_indices)} reliable >= {default_min_minutes:.0f}m) -> "
        f"{WEB_EXPORT_PATH} ({size_kb:.1f} KB)"
    )
    return scouting_payload


def _find_player(players: list[dict], query: str, min_minutes: float) -> dict | None:
    q = _fold_ascii(query)
    reliable = [p for p in players if float(p["minutes"]) >= min_minutes]
    pools = (reliable, players)

    for pool in pools:
        # 1. Exact folded display name or full name
        for p in pool:
            if _fold_ascii(p["name"]) == q or _fold_ascii(p["full_name"]) == q:
                return p
        # 2. Substring match ordered by minutes played
        matches = [
            p for p in pool
            if q in _fold_ascii(p["name"]) or q in _fold_ascii(p["full_name"])
        ]
        if matches:
            return max(matches, key=lambda p: float(p["minutes"]))
    return None


def print_cli_summary(payload: dict, requested_names: list[str] | None = None) -> None:
    players = payload["players"]
    min_mins = float(payload["meta"]["default_min_minutes"])

    selected: list[dict] = []
    seen_ids: set[int] = set()
    queries = requested_names if requested_names else FAMOUS_CANDIDATES

    for name in queries:
        found = _find_player(players, name, min_mins)
        if found and found["id"] not in seen_ids:
            selected.append(found)
            seen_ids.add(found["id"])
        if len(selected) == 3:
            break

    # Fallback if fewer than 3 famous names matched (e.g. partial tournament download)
    if len(selected) < 3:
        for p in players:
            if p["id"] not in seen_ids:
                selected.append(p)
                seen_ids.add(p["id"])
            if len(selected) == 3:
                break

    line = "=" * 86
    print(f"\n{line}")
    print("FOOTBALL TWIN — CLI SCOUTING VERIFICATION (TOP 5 TACTICAL TWINS)")
    print(
        f"Competitions: {', '.join(payload['meta']['competitions'])} | "
        f"Reliable Pool (>={int(min_mins)}m): {payload['meta']['total_reliable_players']} outfield players"
    )
    print(line)

    for p in selected:
        comps = ", ".join(p["competitions"])
        sample_tag = " [SMALL SAMPLE <360m]" if p["small_sample"] else ""
        print(
            f"\n>> {p['name']} ({p['team']}) — [{p['pos_group']}] {p['archetype']} "
            f"| Primary: {p['primary_competition']} ({comps}) | {p['minutes']:.0f}m, {p['matches_played']} matches{sample_tag}\n"
            f"   Pillars: POSS {p['possession_index']} | ATT {p['attacking_index']} | "
            f"DEF {p['defending_index']} (PAdj DEF {p['padj_defending_index']}, Team Poss {p['team_possession']*100:.1f}%)  "
            f"||  npxG/Shot: {p['npxg_per_shot']:.3f} | Threat Eff: P{p['threat_efficiency']}"
        )

        for mode_label, key in (
            (f"Within Position Group ({p['pos_group']})", "twins_pos"),
            ("All Outfield", "twins_all"),
        ):
            print(f"   {mode_label}:")
            twins = p.get(key) or []
            if not twins:
                print("     (no twins available in pool)")
                continue
            for rank, tw in enumerate(twins, start=1):
                drv = ", ".join(f"{d['label']} (d={d['delta']:.2f})" for d in tw["key_drivers"])
                up_txt = ", ".join(f"{u['metric']} (+{u['delta_pct']})" for u in tw["upgrades"]) or "—"
                rk_txt = ", ".join(f"{r['metric']} ({r['delta_pct']})" for r in tw["risks"]) or "—"
                gap = tw["avg_percentile_gap"]
                gap_str = f"{gap:+.1f} pctl"
                print(
                    f"     {rank}. {tw['name']:<24} {tw['team']:<14} "
                    f"[{tw['pos_group']:<5}] {tw['similarity_score']:>5.1f}% (Gap {gap_str:>9}) | Drivers: {drv}\n"
                    f"        Upgrades: {up_txt}  |  Risks: {rk_txt}"
                )
    print(f"\n{line}\n")


def main() -> int:
    parser = argparse.ArgumentParser(description="Compute tactical twins, percentiles, and 2D UMAP.")
    parser.add_argument(
        "--min-minutes",
        type=float,
        default=270.0,
        help="Default reliability threshold in minutes (default: 270).",
    )
    parser.add_argument(
        "--export-min-minutes",
        type=float,
        default=90.0,
        help="Minimum minutes to include in web JSON for UI filtering (default: 90).",
    )
    parser.add_argument(
        "--players",
        nargs="*",
        default=None,
        help="Optional custom player names for the CLI summary.",
    )
    args = parser.parse_args()

    payload = compute_and_export(
        default_min_minutes=args.min_minutes,
        export_min_minutes=args.export_min_minutes,
    )
    print_cli_summary(payload, args.players)
    return 0


if __name__ == "__main__":
    sys.exit(main())
