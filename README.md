# HK1980 Join Computation (Hong Kong Land Surveying)

A lightweight, 100% client-side web application for performing **HK1980 Grid Join Computations** (Horizontal Distance & Whole Circle Bearing) in Hong Kong land surveying tasks.

Designed to work **offline out-of-the-box** on desktop PCs, laptops, tablets, and smartphones—either via the modular project files (`index.html`) or the single-file portable `standalone.html`.

[![Build & Deploy Website (GitHub Pages)](https://github.com/Fantasticully/Join-Computation-HK/actions/workflows/deploy-pages.yml/badge.svg)](https://github.com/Fantasticully/Join-Computation-HK/actions/workflows/deploy-pages.yml)

---

## Key Features

- **Live HKSAR CSDI & SMO Geodetic API Sync + Offline Fallback**
  - **Automatic Live API Access on Every Page Open:** Whenever opened with internet access (both via GitHub Pages `https://` and local `file://`), the webpage automatically queries CORS-enabled official HKSAR Government APIs:
    1. **CSDI Geodetic Survey Control Station WFS API (`portal.csdi.gov.hk`)** — live-fetches the latest Trigonometrical (`csdi:Trig_point`), Traverse (`csdi:Traverse_point`), and Bench Mark (`csdi:BM_point`) GeoJSON records (`cache: "no-store"`), plus a manual **↻ Sync API** button in the header.
    2. **SMO Coordinates Transformation API (`www.geodetic.gov.hk/transform/v2/`)** — live-queries official HK1980 Grid → WGS84 geodetic coordinates for plotted map points.
    3. **Lands Department HK Map Service API (`mapapi.hkmapservice.gov.hk`)** — streams live Hong Kong Topographic & Aerial Imagery map tiles with English labels.
  - **Seamless Offline Fallback (6,329 Embedded Stations):** Includes an embedded snapshot of **230** Trigonometrical Stations (`TRIG`), **4,218** Traverse Stations (`TRAV`), **19** SatRef GNSS CORS Stations (`SATREF`), and **1,862** Bench Marks (`BM`) so the app works immediately offline with zero interruption.
  - Search instantly by **Station Number** (e.g., `5125.055`, `5168.006`, `105`, `HKSC`) or **Station Name / Locality** (e.g., `MA TAU WAI`, `ARGYLE STREET`, `KOWLOON PEAK`).
- **Self-Defined / Custom Stations**
  - Switch any Standpoint (`@`) or Target (`-`) row to **Self-Defined** to enter custom station names (e.g., `STN1`, `CP01`, `PEG-A`) and HK1980 Grid coordinates (`Northing`, `Easting`).
  - Remembers custom station coordinates within your job session for 1-click reuse across multiple standpoint groups.
- **Two Official Result Templates**
  1. **Template 1 — SURVEY SECTION — JOINS FOR ORIENTATION (`ESCS Format`)**
     - Station prefix format: `@5125.055` / `-5125.056`
     - Column order: `STATION` | `NORTHING` | `EASTING` | `H.DIST.` | `BRG.` | `REMARKS`
     - Header fields: `COMP FOLDER`, `JOB NO.`, `SURVEYED BY`, `CHECKED BY`, `DATE`, `RUN TIMESTAMP`, `PAGE`
     - Footer marker: `* * *    End    * * *`
  2. **Template 2 — BASIC SURVEY COMPUTATION (`SMO Lands Department Format`)**
     - Station prefix format: `@ 5168.006` / `- 5168.005`
     - Column order: `STATION/POINT` | `BEARING` | `DISTANCE` | `NORTHING` | `EASTING`
     - Header fields: `Organization / Office`, `JOB DIRECTORY`, `DATE OF RUN`, `Page`
- **Multiple Result Views, Interactive Map & Exports**
  - **Formatted Table View** (with optional DMS `DDD° MM′ SS″` and `ΔN / ΔE` check details)
  - **Official `.txt` Format** (exact 78/79-column monospaced printout with **Copy `.txt`** and **Download `.txt`**; all header metadata fields start blank by default for per-job entry)
  - **Interactive Bottom Survey Map** (plots directional join lines, station monuments, HK1980 `(N, E)` coordinates, HP/DMS bearings, and horizontal distances over **Official HK LandsD Topographic Map**, **HK Aerial Imagery**, **OpenStreetMap**, or an **Offline HK1980 Metric Coordinate Grid**), with one-click **Save Map Image (PNG)** export of the current view (basemap, join vectors, labels, **north arrow**, **legend**, scale bar, attribution and timestamp); the map height is adjustable via the **Map size** selector — **16:9** (minimum), **5:3**, **16:10**, **3:2**, or **4:3** (maximum) on desktop, with larger portrait heights on mobile
  - **All Geodetic Control Points Overlay** — plots every embedded/live SMO control station (TRIG/TRAV/SATREF/BM) as survey marks — **aqua** for TRIG/TRAV/SATREF and **magenta/purple** for Bench Marks — viewport-culled for smooth panning and toggled by the **All Control Points** checkbox; station names/numbers appear from **zoom 16** upward (16/17/18 or higher), and beyond the LandsD/OSM tile limits the map automatically falls back to the offline HK1980 grid
  - **Click-to-Assign Station Picker** — click any control-station mark on the map to open a **From / To (Standpoint Group #N)** menu that writes that station's number, Northing and Easting straight into the selected standpoint group
  - **CSV Export** & **Print / Save as PDF** stylesheet

---

## Repository Structure

```text
.
├── .github/
│   ├── actions/build-site/index.js   # Node.js 24 JavaScript action (validate + build site bundle)
│   └── workflows/deploy-pages.yml    # Manual "Run workflow" button + GitHub Pages deployment
├── action.yml        # Repository action metadata (runs.using: node24)
├── index.html        # Modular web app entry point
├── styles.css        # Responsive desktop, mobile & print styles
├── app.js            # Join computation engine, autocomplete & template formatters
├── stations.js       # Embedded HK1980 SMO Geodetic Control Station database (6,329 stations)
├── standalone.html   # All-in-one single HTML file (CSS + JS + 6,329 stations bundled inline)
├── LICENSE           # GNU General Public License v3.0 (GPL-3.0)
└── README.md         # Documentation
```

---

## How to Run (PC, Mobile & GitHub Pages)

No build tools, Node.js, Python server, or internet connection are required.

### 1. Clone and Run on PC (Windows / macOS / Linux)
```bash
git clone <your-github-repo-url>
cd "Join Computation"
```
- Double-click **`index.html`** (or **`standalone.html`**) to open directly in Chrome, Edge, Safari, or Firefox (`file://` protocol is fully supported with zero CORS issues).

### 2. Run on Mobile Devices (iPhone / iPad / Android)
- **Option A (GitHub Pages — Recommended for instant mobile link):**
  1. Push this repository to GitHub.
  2. Go to **Settings → Pages → Build and deployment**, select **Deploy from a branch** (`main` / `/ (root)`), and save — or select **GitHub Actions** as the source to use the one-click deployment workflow described in [Run with GitHub Actions](#run-with-github-actions-one-click-build--deploy).
  3. Open `https://<your-username>.github.io/<repo-name>/` on any phone or tablet (and optionally use *Add to Home Screen*).
- **Option B (Offline Single File):**
  1. Send **`standalone.html`** to your phone/tablet via AirDrop, WhatsApp, Email, Google Drive, or USB.
  2. Open `standalone.html` in mobile Chrome/Safari or an HTML viewer—all 6,329 HK geodetic stations work completely offline in the field.

---

## Run with GitHub Actions (One-Click Build & Deploy)

The repository ships a **repository-level JavaScript action** — `action.yml` → `.github/actions/build-site/index.js`, declared as `runs.using: node24` — plus a Pages workflow (`.github/workflows/deploy-pages.yml`). The workflow adds the **Run workflow** action button in the GitHub **Actions** tab.

### 1. Enable GitHub Pages (one-time)
1. Open **Settings → Pages** (Build and deployment).
2. Under **Source**, choose **GitHub Actions**.

### 2. Press the action button
1. Open the **Actions** tab → **Build & Deploy Website (GitHub Pages)**.
2. Click **Run workflow**, keep the branch `main`, optionally untick `include_standalone`, then **Run workflow**.
3. When the run finishes, the site is published at <https://fantasticully.github.io/Join-Computation-HK/> (also shown in the run summary and the deployment status).

> ℹ️ The repository was renamed from `Join-Computation-Hong-Kong` to `Join-Computation-HK`, so the Pages address above is the current one — the old `/Join-Computation-Hong-Kong/` path now returns **404**. Update any bookmarks or shared links accordingly.

`push` to `main` deploys automatically, while `pull_request` runs the same action in **validate** mode (`app.js` / `stations.js` parse checks, station counts, `standalone.html` integrity) without deploying.

### What the action does

| Step | Detail |
| --- | --- |
| Inputs | `source-dir` (default `.`), `output-dir` (default `dist`), `include-standalone` (default `true`), `mode` (`build` or `validate`) |
| Validation | Parses `app.js` and `stations.js` (compile-only, nothing executed), checks `index.html` references, and verifies the embedded 230 `TRIG` / 4,218 `TRAV` / 19 `SATREF` / 1,862 `BM` stations |
| Build | Copies `index.html`, `styles.css`, `app.js`, `stations.js`, `LICENSE`, `README.md` and optional `standalone.html` into `dist/`, then writes `dist/build-info.json` (commit, run id, station counts, per-file sizes and SHA-256) |
| Outputs | `site-path`, `file-count`, `station-count`, `build-stamp` |

### Use the repository as an action (Node.js 24)

```yaml
- uses: actions/checkout@v7
  with:
    repository: Fantasticully/Join-Computation-HK
    path: join-app
- uses: Fantasticully/Join-Computation-HK@main
  with:
    source-dir: join-app
    output-dir: site
```

The action runs on the GitHub-hosted **Node.js 24** runtime (`runs.using: node24`), needs no `npm install`, no build tooling and no network access.

---

## Join Computation Formula & Bearing Convention

Given Standpoint `@` $(N_1, E_1)$ and Target `-` $(N_2, E_2)$ in **HK1980 Grid** metres:

$$\Delta N = N_2 - N_1, \qquad \Delta E = E_2 - E_1$$

$$\text{Horizontal Distance} = \sqrt{\Delta N^2 + \Delta E^2} \quad (\text{rounded to } 0.001\text{ m})$$

$$\text{Whole Circle Bearing } \theta = \operatorname{atan2}(\Delta E, \Delta N) \bmod 360^\circ \quad (\text{rounded to } 1'' )$$

Bearings in official `.txt` and table outputs follow standard Hong Kong surveying **HP packed DMS notation (`DDD.MMSS`)**:
- `188.0319` = `188° 03′ 19″`
- `57.0943` = `57° 09′ 43″`

---

## Data Source & Attribution

Geodetic control station coordinates are compiled from open data published by the **Geodetic Survey Section, Survey and Mapping Office (SMO), Lands Department, HKSAR** ([geodetic.gov.hk](https://www.geodetic.gov.hk/en/gi/geod-data.htm) / [CSDI Portal](https://portal.csdi.gov.hk/)). For statutory land boundary or engineering control surveys, always verify station status and latest coordinates against official SMO Station Summary sheets.

---

## License

Copyright (C) 2026 Fantasticully.

This project's source code is licensed under the **GNU General Public License v3.0 (GPL-3.0)** — see the [LICENSE](LICENSE) file for details. Embedded and live-synced geodetic station data remain subject to the open data terms of the Survey and Mapping Office (SMO), Lands Department, HKSAR and the Common Spatial Data Infrastructure (CSDI) Portal.
