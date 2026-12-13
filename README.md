# Football Twin

Editorial tactical style-fingerprint and player similarity workbench built from official **StatsBomb Open Data** across six modern men's competitions: **FIFA World Cup (2018, 2022)**, **UEFA Euro (2020, 2024)**, **Copa America (2024)**, and **1. Bundesliga (2023/2024)**.

## Key Capabilities

- **Position-Aware Twin Engine**: Standardizes 12 per-90 tactical metrics (`StandardScaler`) and computes cosine similarity both **Within Same Position Group** (`CB`, `FB`, `DM/CM`, `AM/W`, `ST`) and across **All Outfield** players, returning the Top 5 Twins with a `0–100%` Match Score, Top 3 **Key Similarity Drivers**, **Avg Percentile Gap**, and **Upgrades vs. Trade-Offs**.
- **Scouting Lab (Live Weights)**: Adjust **Possession**, **Attacking**, and **Defending** pillar weights (`0.5×–2.0×`) to re-score and FLIP-reorder Twins live in the browser.
- **Raw & PAdj Defensive Metrics**: Toggle between raw defensive output and possession-adjusted (`PAdj = metric × 0.5 / (1 − team_possession)`) values for Pressures/90 and Tackles + Interceptions/90.
- **Tactical Archetypes & 3 Pillar Scores**: Rule-based football role labels (e.g., *Deep-Lying Progressor*, *Half-Space Creator*, *Inverted/Attacking FB*) alongside `0–99` **Possession**, **Attacking**, and **Defending** index scores.
- **Multi-View Analytical Stage**:
  - **Scouting Report**: Grouped head-to-head table with `0–99` percentile bars, signed deltas, and bidirectional table ↔ radar axis highlighting.
  - **Percentile Radar**: Spring-interpolated 12-axis SVG overlay comparing Target vs. Twin.
  - **18-Zone Pitch Heatmap**: `6 × 3` StatsBomb pitch action-density view (`Target`, `Twin`, or `Side-by-Side`) with interactive zone inspection.
  - **UMAP Style Universe**: High-DPI HTML5 Canvas 2D cosine UMAP projection with cluster regions, Bezier similarity arcs, collision-free smart labels, cursor-anchored zoom, and `Position` / `Archetype` color modes.
- **Analyst Workflow**: Instant search (`/`), view shortcuts (`1–4`), `S` to save to a local **Shortlist Drawer** with scouting notes (`localStorage`), **Booth / Paper** theme switcher, `1`-click Twin-to-Target promotion (`⇄`), and formula-safe **CSV Export**.

## Analyst Methodology

- **Position Buckets**: Outfield players are assigned by minutes played to five scouting roles (`CB`, `FB`, `DM/CM`, `AM/W`, `ST`). Goalkeepers (`GK`) and period-5 penalty shootouts are excluded.
- **12-Metric Per-90 Tactical Fingerprint**:
  1. *Possession & Progression*: Passes/90, Pass Completion %, Progressive Passes/90, Progressive Carries/90.
  2. *Attacking & Creation*: Non-penalty xG (npxG)/90, xA/90, Shots/90, Successful Dribbles/90.
  3. *Defending & Spatial*: Pressures/90, Tackles + Interceptions/90, Avg Action Height (X), Width (Avg Y).
- **Reliability**: Default baseline threshold is `270+` minutes (configurable in Filters), with players under `360` minutes flagged as *Small Sample*.

## Setup & Usage (Windows PowerShell)

1. Create and activate a local virtual environment (Python 3.10–3.12), then install pinned dependencies and audit:
   ```powershell
   python -m venv venv
   .\venv\Scripts\Activate.ps1
   python -m pip install -r requirements.txt
   python -m pip list
   ```
2. Fetch StatsBomb open data (cached idempotently in `data/`) and build the scouting dataset:
   ```powershell
   python pipeline/fetch_data.py
   python pipeline/build_profiles.py
   python pipeline/compute_twins.py
   ```
3. Serve the web app strictly on localhost (`127.0.0.1`):
   ```powershell
   python -m http.server 8000 --bind 127.0.0.1 --directory web
   ```
   Open `http://127.0.0.1:8000` in your browser.

## Security & Privacy Guarantees

- **Official Data & Allowlisted Python Stack**: Fetches exclusively via `statsbombpy` from official StatsBomb Open Data, with 5 pinned PyPI dependencies only (`statsbombpy`, `pandas`, `numpy`, `scikit-learn`, `umap-learn`).
- **Zero External Front-End Dependencies**: Pure Vanilla HTML5, CSS3, and ES6 JavaScript—no Node.js, no npm, no CDN scripts/fonts, and no analytics or trackers.
- **Hardened Browser Surface**: Enforces a strict Content Security Policy (`default-src 'self'`), renders all dynamic UI strictly via `textContent`, `createElement`, and `createElementNS` (zero `innerHTML`), sanitizes CSV exports against formula injection (`=`, `+`, `-`, `@`), and binds only to `127.0.0.1`.
