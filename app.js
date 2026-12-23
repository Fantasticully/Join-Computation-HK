/**
 * HK1980 Join Computation — Application Logic (v3)
 * - Automatic Live API Sync on every page open (HKSAR CSDI WFS GeoJSON API + SMO Coordinate Transformation API + LandsD Map Tiles API)
 * - Seamless Offline Fallback to embedded 6,329 SMO station database when internet is unavailable
 * - Unified Step 1 panel design with completely blank metadata fields (zero placeholder examples)
 * - Interactive Bottom Survey Map visualizing join lines, coordinates, bearings, and distances
 */
(function () {
  "use strict";

  const STORAGE_KEY = "hk1980_join_comp_stations_v3";
  const MAP_SIZE_STORAGE_KEY = "hk1980_map_size_v1";
  const MAP_SIZE_VALUES = ["16x9", "5x3", "16x10", "3x2", "4x3"];
  const DEFAULT_MAP_SIZE = "16x9";

  // Official HKSAR Government CORS-enabled Geodetic APIs
  const CSDI_WFS_BASE =
    "https://portal.csdi.gov.hk/server/services/common/landsd_rcd_1637226129981_91080/MapServer/WFSServer" +
    "?service=WFS&version=2.0.0&request=GetFeature&outputFormat=GEOJSON";
  const SMO_TRANSFORM_API = "https://www.geodetic.gov.hk/transform/v2/";

  // Station Registry (initialized immediately from embedded offline backup, then live-refreshed via CSDI API on every page open)
  const stationMap = new Map();
  let stationList = [];
  // Cached WGS84 positions for every control station (lazily built, invalidated on re-ingest)
  let allStationsWgs = null;

  function ingestStationArray(records) {
    stationMap.clear();
    stationList = [];
    allStationsWgs = null;
    for (let i = 0; i < records.length; i++) {
      const r = records[i];
      const obj = {
        id: String(r[0]),
        idUpper: String(r[0]).toUpperCase(),
        nStr: String(r[1]),
        eStr: String(r[2]),
        n: parseFloat(r[1]),
        e: parseFloat(r[2]),
        type: r[3] || "TRAV",
        name: r[4] || "",
        nameUpper: String(r[4] || "").toUpperCase(),
        monument: r[5] || "",
        accuracy: r[6] || ""
      };
      stationMap.set(obj.idUpper, obj);
      stationList.push(obj);
    }
  }

  // Load embedded offline fallback first so UI works instantaneously with 0ms delay
  ingestStationArray(Array.isArray(window.HK_GEODETIC_STATIONS) ? window.HK_GEODETIC_STATIONS : []);

  // Cache of official SMO Transformation API WGS84 lookups ("N,E" -> { lat, lon })
  const liveWgs84Cache = new Map();

  const TYPE_RANK = { TRIG: 1, TRAV: 2, SATREF: 3, BM: 4 };
  const LINE_COLORS = ["#0284c7", "#059669", "#d97706", "#7c3aed", "#dc2626", "#0d9488", "#2563eb", "#be185d"];

  const customStationCache = new Map();

  let uidCounter = 1;
  function nextUid() {
    uidCounter += 1;
    return "row_" + Date.now().toString(36) + "_" + uidCounter;
  }

  function makeBlankMeta1() {
    return {
      compFolder: "",
      jobNo: "",
      surveyedBy: "",
      checkedBy: "",
      date: "",
      checkDate: "",
      timestamp: "",
      page: ""
    };
  }

  function makeBlankMeta2() {
    return {
      unit: "",
      jobDir: "",
      runDate: "",
      page: ""
    };
  }

  function makeGeodeticPoint(id, fallbackN, fallbackE, remark) {
    const found = stationMap.get(String(id).toUpperCase());
    return {
      uid: nextUid(),
      mode: "geodetic",
      station: found ? found.id : id,
      northing: found ? found.nStr : fallbackN,
      easting: found ? found.eStr : fallbackE,
      remark: remark || ""
    };
  }

  function makeEmptyPoint(defaultMode) {
    return {
      uid: nextUid(),
      mode: defaultMode || "geodetic",
      station: "",
      northing: "",
      easting: "",
      remark: ""
    };
  }

  function getInitialBlankState() {
    return {
      template: "survey_section",
      meta1: makeBlankMeta1(),
      meta2: makeBlankMeta2(),
      groups: [
        {
          uid: nextUid(),
          from: makeEmptyPoint("geodetic"),
          targets: [makeEmptyPoint("geodetic")]
        }
      ]
    };
  }

  function getSample1Groups() {
    return [
      {
        uid: nextUid(),
        from: makeGeodeticPoint("5125.055", "819970.458", "837382.095", ""),
        targets: [
          makeGeodeticPoint("5125.056", "819810.076", "837359.397", ""),
          makeGeodeticPoint("5125.007", "820108.542", "837368.591", "")
        ]
      },
      {
        uid: nextUid(),
        from: makeGeodeticPoint("5103.002", "820717.470", "837288.800", ""),
        targets: [
          makeGeodeticPoint("5103.003", "820655.176", "837163.829", ""),
          makeGeodeticPoint("5103.001", "820805.751", "837425.585", "")
        ]
      }
    ];
  }

  function getSample2Groups() {
    return [
      {
        uid: nextUid(),
        from: makeGeodeticPoint("5168.006", "821140.573", "838831.049", ""),
        targets: [
          makeGeodeticPoint("5168.005", "821094.177", "838763.155", ""),
          makeGeodeticPoint("5168.007", "821030.979", "838920.853", "")
        ]
      },
      {
        uid: nextUid(),
        from: makeGeodeticPoint("5168.007", "821030.979", "838920.853", ""),
        targets: [
          makeGeodeticPoint("5168.006", "821140.573", "838831.049", ""),
          makeGeodeticPoint("5168.008", "821086.377", "838976.853", "")
        ]
      }
    ];
  }

  let state = loadSavedState() || getInitialBlankState();

  // =========================================================================
  // Live HKSAR CSDI & SMO Geodetic APIs Integration (Runs on Every Page Open)
  // =========================================================================

  function normalizeCsdiStationId(rawStnNo) {
    if (rawStnNo == null) return "";
    if (typeof rawStnNo === "number") {
      return Number.isInteger(rawStnNo) ? String(rawStnNo) : String(rawStnNo);
    }
    const s = String(rawStnNo).trim();
    // Preserve string traverse IDs like "5125.050" or "1001.10" verbatim;
    // only strip 8-decimal float padding like "60.00000000" from numeric WFS fields
    if (/^\d+\.0{6,}$/.test(s)) {
      return s.split(".")[0];
    }
    if (/^\d+\.\d+?0{5,}$/.test(s)) {
      return String(parseFloat(s));
    }
    return s;
  }

  function parseCsdiGeoJsonFeatures(geojson, typeCode) {
    const parsed = [];
    if (!geojson || !Array.isArray(geojson.features)) return parsed;

    for (let i = 0; i < geojson.features.length; i++) {
      const feat = geojson.features[i];
      const p = (feat && feat.properties) || {};
      const stnNo = normalizeCsdiStationId(p.STN_NO);
      const nNum = Number(p.Northing_m);
      const eNum = Number(p.Easting_m);
      if (!stnNo || !Number.isFinite(nNum) || !Number.isFinite(eNum)) continue;

      const nStr = typeCode === "BM" ? String(Math.round(nNum)) : nNum.toFixed(3);
      const eStr = typeCode === "BM" ? String(Math.round(eNum)) : eNum.toFixed(3);
      const stnName = p.STN_NAME ? String(p.STN_NAME).trim() : "";
      const loc = p.LOCALITY ? String(p.LOCALITY).trim() : "";
      const label = stnName && loc && stnName !== loc ? stnName + " (" + loc + ")" : stnName || loc;
      const monu = p.MONU_TYPE ? String(p.MONU_TYPE).trim() : "";
      const acc = p.CLA_ACURCY ? String(p.CLA_ACURCY).trim() : "";

      parsed.push([stnNo, nStr, eStr, typeCode, label, monu, acc]);
    }
    return parsed;
  }

  /**
   * Fetches live Trig, Traverse, and Bench Mark stations directly from the
   * official HKSAR CSDI WFS GeoJSON API every time the webpage is opened online.
   * Preserves SatRef CORS stations and falls back cleanly to embedded stations if offline.
   */
  async function syncLiveCsdiGeodeticApi(showToastOnFinish) {
    if (typeof fetch !== "function") {
      setApiBadgeState("offline", "Offline Mode · " + stationList.length.toLocaleString() + " Embedded Stations");
      return;
    }

    setApiBadgeState("syncing", "⟳ Syncing HK CSDI Live API…");
    if (els.btnSyncApi) els.btnSyncApi.disabled = true;

    try {
      const bust = "&_t=" + Date.now();
      const [trigRes, travRes, bmRes] = await Promise.all([
        fetch(CSDI_WFS_BASE + "&typeNames=csdi:Trig_point" + bust, { cache: "no-store" }),
        fetch(CSDI_WFS_BASE + "&typeNames=csdi:Traverse_point" + bust, { cache: "no-store" }),
        fetch(CSDI_WFS_BASE + "&typeNames=csdi:BM_point" + bust, { cache: "no-store" })
      ]);

      if (!trigRes.ok || !travRes.ok || !bmRes.ok) {
        throw new Error("CSDI WFS HTTP status error");
      }

      const [trigJson, travJson, bmJson] = await Promise.all([
        trigRes.json(),
        travRes.json(),
        bmRes.json()
      ]);

      const trigs = parseCsdiGeoJsonFeatures(trigJson, "TRIG");
      const travs = parseCsdiGeoJsonFeatures(travJson, "TRAV");
      const bms = parseCsdiGeoJsonFeatures(bmJson, "BM");

      if (trigs.length === 0 || travs.length === 0) {
        throw new Error("Unexpected empty CSDI feature collection");
      }

      // Keep embedded SatRef CORS stations (not published in WFS layers)
      const satrefs = (Array.isArray(window.HK_GEODETIC_STATIONS) ? window.HK_GEODETIC_STATIONS : []).filter(
        function (r) {
          return r[3] === "SATREF";
        }
      );

      const seen = new Set();
      const merged = [];
      [trigs, travs, satrefs, bms].forEach(function (group) {
        for (let i = 0; i < group.length; i++) {
          const rec = group[i];
          const key = String(rec[0]).toUpperCase();
          if (!seen.has(key)) {
            seen.add(key);
            merged.push(rec);
          }
        }
      });

      ingestStationArray(merged);

      // Refresh any already-selected geodetic stations in the current form with latest live coordinates
      let coordsRefreshed = false;
      state.groups.forEach(function (g) {
        [g.from].concat(g.targets).forEach(function (pt) {
          if (pt.mode === "geodetic" && pt.station) {
            const liveStn = stationMap.get(pt.station.toUpperCase());
            if (liveStn && (pt.northing !== liveStn.nStr || pt.easting !== liveStn.eStr)) {
              pt.northing = liveStn.nStr;
              pt.easting = liveStn.eStr;
              coordsRefreshed = true;
            }
          }
        });
      });

      const nowTime = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
      setApiBadgeState(
        "online",
        "● Live CSDI API · " + stationList.length.toLocaleString() + " HK Stations",
        "Synced live from portal.csdi.gov.hk at " + nowTime
      );

      if (coordsRefreshed) {
        renderGroupsEditor();
      }
      updateOutputs(false);

      if (showToastOnFinish) {
        showToast("Synced " + stationList.length.toLocaleString() + " live stations from HK CSDI API");
      }
    } catch (_) {
      setApiBadgeState(
        "offline",
        "○ Offline Fallback · " + stationList.length.toLocaleString() + " HK Stations",
        "Could not reach live CSDI API; using embedded SMO station database"
      );
      if (showToastOnFinish) {
        showToast("Live API unreachable — using embedded offline SMO database");
      }
    } finally {
      if (els.btnSyncApi) els.btnSyncApi.disabled = false;
    }
  }

  /**
   * Queries official SMO Coordinates Transformation API (geodetic.gov.hk/transform/v2)
   * when online to refine/verify WGS84 map coordinates for active HK1980 points.
   */
  function queryLiveSmoTransformApi(n, e) {
    if (typeof fetch !== "function" || !Number.isFinite(n) || !Number.isFinite(e)) return;
    const key = n.toFixed(3) + "," + e.toFixed(3);
    if (liveWgs84Cache.has(key)) return;
    liveWgs84Cache.set(key, "pending");

    const url =
      SMO_TRANSFORM_API +
      "?inSys=hkgrid&e=" +
      encodeURIComponent(e.toFixed(3)) +
      "&n=" +
      encodeURIComponent(n.toFixed(3));

    fetch(url, { cache: "no-store" })
      .then(function (res) {
        return res.ok ? res.json() : null;
      })
      .then(function (data) {
        if (data && Number.isFinite(Number(data.wgsLat)) && Number.isFinite(Number(data.wgsLong))) {
          liveWgs84Cache.set(key, {
            lat: Number(data.wgsLat),
            lon: Number(data.wgsLong)
          });
          allStationsWgs = null;
          if (latestModel) {
            latestModel = buildComputedModel();
            mapController.setModel(latestModel, false);
          }
        } else {
          liveWgs84Cache.delete(key);
        }
      })
      .catch(function () {
        liveWgs84Cache.delete(key);
      });
  }

  // =========================================================================
  // Core Surveying Join Mathematics & HK1980 <-> WGS84 Geodetic Projection
  // =========================================================================

  function computeJoin(n1, e1, n2, e2) {
    if (!Number.isFinite(n1) || !Number.isFinite(e1) || !Number.isFinite(n2) || !Number.isFinite(e2)) {
      return null;
    }

    const dN = Number((n2 - n1).toFixed(6));
    const dE = Number((e2 - e1).toFixed(6));
    const dist = Math.hypot(dN, dE);

    if (dN === 0 && dE === 0) {
      return {
        dN: 0,
        dE: 0,
        dist: 0,
        distStr: "0.000",
        deg: 0,
        min: 0,
        sec: 0,
        hpBrg: "0.0000",
        dmsBrg: "0° 00′ 00″",
        azimuthDeg: 0,
        identical: true
      };
    }

    let rad = Math.atan2(dE, dN);
    if (rad < 0) {
      rad += 2 * Math.PI;
    }
    const degFloat = (rad * 180) / Math.PI;

    let totalSec = Math.round(degFloat * 3600);
    if (totalSec >= 360 * 3600) {
      totalSec -= 360 * 3600;
    }

    const deg = Math.floor(totalSec / 3600);
    const min = Math.floor((totalSec % 3600) / 60);
    const sec = totalSec % 60;

    const mm = String(min).padStart(2, "0");
    const ss = String(sec).padStart(2, "0");

    return {
      dN: dN,
      dE: dE,
      dist: dist,
      distStr: dist.toFixed(3),
      deg: deg,
      min: min,
      sec: sec,
      hpBrg: deg + "." + mm + ss,
      dmsBrg: deg + "° " + mm + "′ " + ss + "″",
      azimuthDeg: totalSec / 3600,
      identical: false
    };
  }

  const HK80_PROJ = (function () {
    const a = 6378388.0;
    const f = 1.0 / 297.0;
    const e2 = 2 * f - f * f;
    const e4 = e2 * e2;
    const e6 = e4 * e2;
    const N0 = 819069.8;
    const E0 = 836694.05;
    const k0 = 1.0;
    const lat0 = ((22 + 18 / 60 + 43.68 / 3600) * Math.PI) / 180;
    const lon0 = ((114 + 10 / 60 + 42.8 / 3600) * Math.PI) / 180;

    const A0 = 1.0 - e2 / 4.0 - (3.0 * e4) / 64.0 - (5.0 * e6) / 256.0;
    const A2 = (3.0 / 8.0) * (e2 + e4 / 4.0 + (15.0 * e6) / 128.0);
    const A4 = (15.0 / 256.0) * (e4 + (3.0 * e6) / 4.0);
    const A6 = (35.0 * e6) / 3072.0;

    function meridianArc(phi) {
      return a * (A0 * phi - A2 * Math.sin(2 * phi) + A4 * Math.sin(4 * phi) - A6 * Math.sin(6 * phi));
    }

    const M0 = meridianArc(lat0);

    function hk80ToWgs84Local(N, E) {
      const M = M0 + (N - N0) / k0;
      let phiP = M / (a * A0);
      for (let i = 0; i < 7; i++) {
        const dM = meridianArc(phiP) - M;
        const dMdPhi =
          a *
          (A0 -
            2 * A2 * Math.cos(2 * phiP) +
            4 * A4 * Math.cos(4 * phiP) -
            6 * A6 * Math.cos(6 * phiP));
        phiP -= dM / dMdPhi;
      }

      const sinP = Math.sin(phiP);
      const cosP = Math.cos(phiP);
      const tanP = Math.tan(phiP);
      const t2 = tanP * tanP;
      const t4 = t2 * t2;
      const nuP = a / Math.sqrt(1.0 - e2 * sinP * sinP);
      const rhoP = (a * (1.0 - e2)) / Math.pow(1.0 - e2 * sinP * sinP, 1.5);
      const psiP = nuP / rhoP;

      const dE = E - E0;
      const x = dE / (k0 * nuP);

      const latHk =
        phiP -
        (tanP / (k0 * rhoP)) * ((dE * x) / 2.0) +
        (tanP / (k0 * rhoP)) *
          ((dE * Math.pow(x, 3)) / 24.0) *
          (-4 * psiP * psiP + 9 * psiP * (1 - t2) + 12 * t2);

      const lonHk =
        lon0 +
        x / cosP -
        (Math.pow(x, 3) / (6.0 * cosP)) * (psiP + 2 * t2) +
        (Math.pow(x, 5) / (120.0 * cosP)) *
          (-4 * Math.pow(psiP, 3) * (1 - 6 * t2) +
            psiP * psiP * (9 - 68 * t2) +
            72 * psiP * t2 +
            24 * t4);

      const sinLat = Math.sin(latHk);
      const cosLat = Math.cos(latHk);
      const sinLon = Math.sin(lonHk);
      const cosLon = Math.cos(lonHk);
      const nu = a / Math.sqrt(1.0 - e2 * sinLat * sinLat);
      const X = nu * cosLat * cosLon;
      const Y = nu * cosLat * sinLon;
      const Z = nu * (1.0 - e2) * sinLat;

      const dx = -162.619;
      const dy = -276.959;
      const dz = -161.764;
      const rx = (-0.067753 / 3600.0) * (Math.PI / 180.0);
      const ry = (2.243648 / 3600.0) * (Math.PI / 180.0);
      const rz = (1.158828 / 3600.0) * (Math.PI / 180.0);
      const s = 1.0 - 1.094246e-6;

      const X2 = dx + s * (X + rz * Y - ry * Z);
      const Y2 = dy + s * (-rz * X + Y + rx * Z);
      const Z2 = dz + s * (ry * X - rx * Y + Z);

      const aW = 6378137.0;
      const fW = 1.0 / 298.257223563;
      const e2W = 2 * fW - fW * fW;
      const p = Math.hypot(X2, Y2);
      const lonW = Math.atan2(Y2, X2);
      let latW = Math.atan2(Z2, p * (1.0 - e2W));
      for (let j = 0; j < 5; j++) {
        const nuW = aW / Math.sqrt(1.0 - e2W * Math.sin(latW) * Math.sin(latW));
        latW = Math.atan2(Z2 + e2W * nuW * Math.sin(latW), p);
      }

      return {
        lat: (latW * 180.0) / Math.PI,
        lon: (lonW * 180.0) / Math.PI
      };
    }

    function hk80ToWgs84(N, E) {
      const key = N.toFixed(3) + "," + E.toFixed(3);
      const cached = liveWgs84Cache.get(key);
      if (cached && cached !== "pending") {
        return cached;
      }
      // Trigger non-blocking official SMO Transformation API lookup when online
      queryLiveSmoTransformApi(N, E);
      return hk80ToWgs84Local(N, E);
    }

    function wgs84ToHk80Approx(latDeg, lonDeg) {
      const lat = (latDeg * Math.PI) / 180.0;
      const lon = (lonDeg * Math.PI) / 180.0;
      const latHk = lat - (5.5 / 3600.0) * (Math.PI / 180.0);
      const lonHk = lon + (8.8 / 3600.0) * (Math.PI / 180.0);
      const sinP = Math.sin(latHk);
      const cosP = Math.cos(latHk);
      const nu = a / Math.sqrt(1.0 - e2 * sinP * sinP);
      const dLon = lonHk - lon0;
      const M = meridianArc(latHk);
      const N = N0 + k0 * (M - M0 + (nu * sinP * cosP * dLon * dLon) / 2.0);
      const E = E0 + k0 * nu * cosP * dLon;
      return { n: N, e: E };
    }

    return {
      hk80ToWgs84: hk80ToWgs84,
      hk80ToWgs84Local: hk80ToWgs84Local,
      wgs84ToHk80Approx: wgs84ToHk80Approx
    };
  })();

  function formatCoord(val) {
    const num = parseFloat(val);
    if (!Number.isFinite(num)) return "";
    return num.toFixed(3);
  }

  /**
   * Lazily projects every embedded/live geodetic control station to WGS84 once
   * so the "all control points" map layer can be culled and drawn on each
   * pan/zoom frame without re-projecting thousands of stations.
   * Uses the official SMO transform result when it is already cached;
   * otherwise the local HK1980 -> WGS84 projection (no network requests).
   */
  function getAllStationsWgs() {
    if (allStationsWgs) return allStationsWgs;

    allStationsWgs = stationList
      .filter(function (s) {
        return Number.isFinite(s.n) && Number.isFinite(s.e);
      })
      .map(function (s) {
        const key = s.n.toFixed(3) + "," + s.e.toFixed(3);
        const cached = liveWgs84Cache.get(key);
        const wgs = cached && cached !== "pending" ? cached : HK80_PROJ.hk80ToWgs84Local(s.n, s.e);
        return {
          id: s.id,
          type: s.type,
          name: s.name,
          nStr: s.nStr,
          eStr: s.eStr,
          lat: wgs.lat,
          lon: wgs.lon,
          rank: TYPE_RANK[s.type] || 9
        };
      });

    return allStationsWgs;
  }

  // =========================================================================
  // Official .txt Template Generators
  // =========================================================================

  function padRight(str, len) {
    const s = String(str || "");
    return s.length >= len ? s + " " : s.padEnd(len, " ");
  }

  function padLeft(str, len) {
    const s = String(str || "");
    return s.length >= len ? " " + s : s.padStart(len, " ");
  }

  function generateTemplate1Txt(computedGroups, meta) {
    const lines = [];
    const pageVal = (meta.page || "").trim();
    const pageToken = pageVal ? "PAGE: " + pageVal : "PAGE....";

    lines.push(" ".repeat(33) + "SURVEY SECTION".padEnd(29, " ") + pageToken);
    lines.push("");
    lines.push(" ".repeat(29) + "JOINS FOR ORIENTATION");
    lines.push("");

    const left1 = ("COMP FOLDER: " + (meta.compFolder || "")).padEnd(39, " ");
    const mid1 = ("SURVEYED BY: " + (meta.surveyedBy || "")).padEnd(23, " ");
    const dateVal = (meta.date || "").trim();
    const right1 = dateVal ? "DATE: " + dateVal : "DATE.......";
    lines.push((left1 + mid1 + right1).trimEnd());

    const left2 = ("JOB NO. : " + (meta.jobNo || "")).padEnd(39, " ");
    const mid2 = ("CHECKED BY: " + (meta.checkedBy || "")).padEnd(23, " ");
    const chkDate = (meta.checkDate || "").trim();
    const right2 = chkDate ? "DATE: " + chkDate : "DATE.......";
    lines.push((left2 + mid2 + right2).trimEnd());

    lines.push((meta.timestamp || "").trim());
    lines.push("");
    lines.push("");
    lines.push("");

    const hdr =
      "STATION".padEnd(13, " ") +
      "NORTHING".padStart(12, " ") +
      "EASTING".padStart(14, " ") +
      "H.DIST.".padStart(12, " ") +
      "BRG.".padStart(13, " ") +
      "REMARKS".padStart(15, " ");
    lines.push(hdr);
    lines.push("-".repeat(79));
    lines.push("");

    computedGroups.forEach(function (grp, idx) {
      if (idx > 0) lines.push("");
      const atLabel = "@" + (grp.from.station || "---");
      let atLine =
        padRight(atLabel, 13) +
        padLeft(grp.from.nFormatted, 12) +
        padLeft(grp.from.eFormatted, 14);
      if (grp.from.remark) {
        atLine += " ".repeat(25) + padLeft(grp.from.remark, 15);
      }
      lines.push(atLine.trimEnd());

      grp.targets.forEach(function (t) {
        const toLabel = "-" + (t.station || "---");
        const distTxt = t.join ? t.join.distStr : "";
        const brgTxt = t.join ? t.join.hpBrg : "";
        let toLine =
          padRight(toLabel, 13) +
          padLeft(t.nFormatted, 12) +
          padLeft(t.eFormatted, 14) +
          padLeft(distTxt, 12) +
          padLeft(brgTxt, 13);
        if (t.remark) {
          toLine += t.remark.length <= 12 ? padLeft(t.remark, 15) : "   " + t.remark;
        }
        lines.push(toLine.trimEnd());
      });
    });

    lines.push("");
    lines.push("");
    lines.push(" ".repeat(29) + "* * *    End    * * *");

    return lines.join("\n") + "\n";
  }

  function generateTemplate2Txt(computedGroups, meta) {
    const lines = [];
    const titleStr = "BASIC SURVEY COMPUTATION";
    const pageRaw = (meta.page || "").trim();
    const pageDisplay = pageRaw ? "Page " + pageRaw : "Page ___ / ___";
    const titleGap = Math.max(2, 78 - titleStr.length - pageDisplay.length);

    lines.push("=".repeat(78));
    lines.push((titleStr + " ".repeat(titleGap) + pageDisplay).trimEnd());
    lines.push("=".repeat(78));

    const unitStr = (meta.unit || "").trim();
    const dateToken = "DATE OF RUN : " + (meta.runDate || "").trim();
    const gap = Math.max(2, 78 - unitStr.length - dateToken.length);
    lines.push((unitStr + " ".repeat(gap) + dateToken).trimEnd());
    lines.push("JOB DIRECTORY: " + (meta.jobDir || "").trim());
    lines.push("");
    lines.push("JOIN COMPUTATION");
    lines.push("-".repeat(77));
    lines.push(
      (
        "  STATION/POINT".padEnd(20, " ") +
        "BEARING".padStart(9, " ") +
        "DISTANCE".padStart(14, " ") +
        "NORTHING ".padStart(14, " ") +
        "EASTING ".padStart(14, " ")
      ).trimEnd()
    );
    lines.push("-".repeat(77));
    lines.push("");

    computedGroups.forEach(function (grp, idx) {
      if (idx > 0) lines.push("");
      const atLabel = "@ " + (grp.from.station || "---");
      let atLine =
        padRight(atLabel, 20) +
        " ".repeat(9) +
        " ".repeat(14) +
        padLeft(grp.from.nFormatted, 14) +
        padLeft(grp.from.eFormatted, 14);
      if (grp.from.remark) {
        atLine += "  " + grp.from.remark;
      }
      lines.push(atLine.trimEnd());

      grp.targets.forEach(function (t) {
        const toLabel = "- " + (t.station || "---");
        const brgTxt = t.join ? t.join.hpBrg : "";
        const distTxt = t.join ? t.join.distStr : "";
        let toLine =
          padRight(toLabel, 20) +
          padLeft(brgTxt, 9) +
          padLeft(distTxt, 14) +
          padLeft(t.nFormatted, 14) +
          padLeft(t.eFormatted, 14);
        if (t.remark) {
          toLine += "  " + t.remark;
        }
        lines.push(toLine.trimEnd());
      });
    });

    return lines.join("\n") + "\n";
  }

  // =========================================================================
  // Search & Autocomplete Helpers
  // =========================================================================

  function rebuildCustomCache() {
    customStationCache.clear();
    state.groups.forEach(function (g) {
      [g.from].concat(g.targets).forEach(function (pt) {
        const id = (pt.station || "").trim();
        const n = parseFloat(pt.northing);
        const e = parseFloat(pt.easting);
        if (pt.mode === "custom" && id && Number.isFinite(n) && Number.isFinite(e)) {
          customStationCache.set(id.toUpperCase(), {
            id: id,
            nStr: n.toFixed(3),
            eStr: e.toFixed(3)
          });
        }
      });
    });
  }

  function searchGeodeticStations(query, limit) {
    const q = String(query || "").trim().toUpperCase();
    const maxItems = limit || 24;
    if (!q) {
      return stationList.slice(0, 12);
    }

    const exact = [];
    const prefixId = [];
    const containsId = [];
    const containsName = [];

    for (let i = 0; i < stationList.length; i++) {
      const s = stationList[i];
      if (s.idUpper === q) {
        exact.push(s);
      } else if (s.idUpper.startsWith(q)) {
        prefixId.push(s);
      } else if (s.idUpper.includes(q)) {
        containsId.push(s);
      } else if (s.nameUpper.includes(q)) {
        containsName.push(s);
      }
    }

    const sortByRank = function (a, b) {
      const ra = TYPE_RANK[a.type] || 9;
      const rb = TYPE_RANK[b.type] || 9;
      if (ra !== rb) return ra - rb;
      return a.id.localeCompare(b.id, undefined, { numeric: true });
    };

    prefixId.sort(sortByRank);
    containsId.sort(sortByRank);
    containsName.sort(sortByRank);

    return exact.concat(prefixId, containsId, containsName).slice(0, maxItems);
  }

  // =========================================================================
  // DOM References & Persistence
  // =========================================================================

  const els = {
    dbStatusBadge: document.getElementById("dbStatusBadge"),
    btnSyncApi: document.getElementById("btnSyncApi"),
    tplCard1: document.getElementById("tplCard1"),
    tplCard2: document.getElementById("tplCard2"),
    metaSurveySection: document.getElementById("metaSurveySection"),
    metaBasicSurvey: document.getElementById("metaBasicSurvey"),
    groupsContainer: document.getElementById("groupsContainer"),
    btnAddGroup: document.getElementById("btnAddGroup"),
    btnComputeNow: document.getElementById("btnComputeNow"),
    btnLoadSample1: document.getElementById("btnLoadSample1"),
    btnLoadSample2: document.getElementById("btnLoadSample2"),
    btnClearMeta: document.getElementById("btnClearMeta"),
    btnClearAll: document.getElementById("btnClearAll"),
    chkShowExtraDetails: document.getElementById("chkShowExtraDetails"),
    summaryStats: document.getElementById("summaryStats"),
    tableHeaderPreview: document.getElementById("tableHeaderPreview"),
    resultTableHead: document.getElementById("resultTableHead"),
    resultTableBody: document.getElementById("resultTableBody"),
    txtOutputPre: document.getElementById("txtOutputPre"),
    txtFilenamePreview: document.getElementById("txtFilenamePreview"),
    txtPreviewWrap: document.getElementById("txtPreviewWrap"),
    btnPaperTheme: document.getElementById("btnPaperTheme"),
    btnTerminalTheme: document.getElementById("btnTerminalTheme"),
    btnCopyTxt: document.getElementById("btnCopyTxt"),
    btnDownloadTxt: document.getElementById("btnDownloadTxt"),
    btnDownloadCsv: document.getElementById("btnDownloadCsv"),
    btnPrint: document.getElementById("btnPrint"),
    resultsSection: document.getElementById("resultsSection"),
    toast: document.getElementById("toast"),

    // Metadata inputs (always blank on page open, no placeholder examples)
    t1CompFolder: document.getElementById("t1CompFolder"),
    t1JobNo: document.getElementById("t1JobNo"),
    t1SurveyedBy: document.getElementById("t1SurveyedBy"),
    t1CheckedBy: document.getElementById("t1CheckedBy"),
    t1Date: document.getElementById("t1Date"),
    t1CheckDate: document.getElementById("t1CheckDate"),
    t1Timestamp: document.getElementById("t1Timestamp"),
    t1Page: document.getElementById("t1Page"),
    btnT1Today: document.getElementById("btnT1Today"),
    btnT1Now: document.getElementById("btnT1Now"),

    t2Unit: document.getElementById("t2Unit"),
    t2JobDir: document.getElementById("t2JobDir"),
    t2RunDate: document.getElementById("t2RunDate"),
    t2Page: document.getElementById("t2Page"),
    btnT2Today: document.getElementById("btnT2Today"),

    // Bottom Map Elements
    mapSection: document.getElementById("mapSection"),
    mapViewport: document.getElementById("mapViewport"),
    mapTilesLayer: document.getElementById("mapTilesLayer"),
    mapVectorSvg: document.getElementById("mapVectorSvg"),
    mapInspector: document.getElementById("mapInspector"),
    mapStationPicker: document.getElementById("mapStationPicker"),
    mapEmptyNotice: document.getElementById("mapEmptyNotice"),
    mapScaleLine: document.getElementById("mapScaleLine"),
    mapScaleText: document.getElementById("mapScaleText"),
    mapCursorReadout: document.getElementById("mapCursorReadout"),
    mapAttribution: document.getElementById("mapAttribution"),
    mapJoinLegend: document.getElementById("mapJoinLegend"),
    chkMapLineLabels: document.getElementById("chkMapLineLabels"),
    chkMapCoords: document.getElementById("chkMapCoords"),
    chkShowAllStations: document.getElementById("chkShowAllStations"),
    btnMapFit: document.getElementById("btnMapFit"),
    btnMapSavePng: document.getElementById("btnMapSavePng"),
    selMapSize: document.getElementById("selMapSize"),
    btnZoomIn: document.getElementById("btnZoomIn"),
    btnZoomOut: document.getElementById("btnZoomOut")
  };

  function setApiBadgeState(mode, text, tooltip) {
    if (!els.dbStatusBadge) return;
    els.dbStatusBadge.classList.remove("syncing", "online", "offline");
    els.dbStatusBadge.classList.add(mode);
    els.dbStatusBadge.textContent = text;
    if (tooltip) {
      els.dbStatusBadge.setAttribute("title", tooltip);
    }
  }

  // Persist only template & station groups — leave header metadata blank every time the page opens
  function saveState() {
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          template: state.template,
          groups: state.groups
        })
      );
    } catch (_) {}
  }

  function loadSavedState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.groups) && parsed.groups.length > 0) {
        const savedTpl =
          parsed.template === "basic_v34" ? "basic_survey" : parsed.template || "survey_section";
        return {
          template: savedTpl,
          meta1: makeBlankMeta1(),
          meta2: makeBlankMeta2(),
          groups: parsed.groups
        };
      }
    } catch (_) {
      return null;
    }
    return null;
  }

  function normalizeMapSize(value) {
    return MAP_SIZE_VALUES.indexOf(value) >= 0 ? value : DEFAULT_MAP_SIZE;
  }

  function loadSavedMapSize() {
    try {
      return normalizeMapSize(localStorage.getItem(MAP_SIZE_STORAGE_KEY));
    } catch (_) {
      return DEFAULT_MAP_SIZE;
    }
  }

  // Applies the chosen map viewport size (16:9 / 3:2 / 4:3); optional persistence.
  function applyMapSize(value, persist) {
    const size = normalizeMapSize(value);
    if (els.mapViewport) els.mapViewport.setAttribute("data-map-size", size);
    if (els.selMapSize && els.selMapSize.value !== size) els.selMapSize.value = size;
    if (persist) {
      try {
        localStorage.setItem(MAP_SIZE_STORAGE_KEY, size);
      } catch (_) {}
    }
  }

  function showToast(msg) {
    els.toast.textContent = msg;
    els.toast.classList.remove("hidden");
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(function () {
      els.toast.classList.add("hidden");
    }, 2400);
  }

  function escapeHtml(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  const MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  function formatDateSurveySection(d) {
    const dd = String(d.getDate()).padStart(2, "0");
    const mmm = MONTHS_SHORT[d.getMonth()].toUpperCase();
    return dd + "/" + mmm + "/" + d.getFullYear();
  }
  function formatTimestampSurveySection(d) {
    const dd = String(d.getDate()).padStart(2, "0");
    const mmm = MONTHS_SHORT[d.getMonth()];
    const hh = String(d.getHours()).padStart(2, "0");
    const mi = String(d.getMinutes()).padStart(2, "0");
    const ss = String(d.getSeconds()).padStart(2, "0");
    return dd + "-" + mmm + "-" + d.getFullYear() + " " + hh + ":" + mi + ":" + ss;
  }
  function formatDateSlash(d) {
    const dd = String(d.getDate()).padStart(2, "0");
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    return dd + "/" + mm + "/" + d.getFullYear();
  }

  // =========================================================================
  // UI Rendering — Metadata & Station Input Groups
  // =========================================================================

  function syncMetaInputsFromState() {
    const radios = document.querySelectorAll('input[name="templateType"]');
    radios.forEach(function (r) {
      r.checked = r.value === state.template;
    });
    const isT1 = state.template === "survey_section";
    els.tplCard1.classList.toggle("active", isT1);
    els.tplCard2.classList.toggle("active", !isT1);
    els.metaSurveySection.classList.toggle("hidden", !isT1);
    els.metaBasicSurvey.classList.toggle("hidden", isT1);

    els.t1CompFolder.value = state.meta1.compFolder || "";
    els.t1JobNo.value = state.meta1.jobNo || "";
    els.t1SurveyedBy.value = state.meta1.surveyedBy || "";
    els.t1CheckedBy.value = state.meta1.checkedBy || "";
    els.t1Date.value = state.meta1.date || "";
    els.t1CheckDate.value = state.meta1.checkDate || "";
    els.t1Timestamp.value = state.meta1.timestamp || "";
    els.t1Page.value = state.meta1.page || "";

    els.t2Unit.value = state.meta2.unit || "";
    els.t2JobDir.value = state.meta2.jobDir || "";
    els.t2RunDate.value = state.meta2.runDate || "";
    els.t2Page.value = state.meta2.page || "";
  }

  function readMetaFromInputs() {
    state.meta1 = {
      compFolder: els.t1CompFolder.value,
      jobNo: els.t1JobNo.value,
      surveyedBy: els.t1SurveyedBy.value,
      checkedBy: els.t1CheckedBy.value,
      date: els.t1Date.value,
      checkDate: els.t1CheckDate.value,
      timestamp: els.t1Timestamp.value,
      page: els.t1Page.value
    };
    state.meta2 = {
      unit: els.t2Unit.value,
      jobDir: els.t2JobDir.value,
      runDate: els.t2RunDate.value,
      page: els.t2Page.value
    };
  }

  function renderGroupsEditor() {
    rebuildCustomCache();
    els.groupsContainer.innerHTML = "";

    state.groups.forEach(function (grp, gIndex) {
      const box = document.createElement("div");
      box.className = "group-box";

      const header = document.createElement("div");
      header.className = "group-box-header";
      header.innerHTML = '<div class="group-title">Standpoint Group #' + (gIndex + 1) + "</div>";

      const hdrBtns = document.createElement("div");
      hdrBtns.className = "group-header-btns";

      if (state.groups.length > 1) {
        const delGrpBtn = document.createElement("button");
        delGrpBtn.type = "button";
        delGrpBtn.className = "icon-btn delete-btn";
        delGrpBtn.textContent = "Remove Group";
        delGrpBtn.addEventListener("click", function () {
          state.groups.splice(gIndex, 1);
          renderGroupsEditor();
          updateOutputs(true);
        });
        hdrBtns.appendChild(delGrpBtn);
      }
      header.appendChild(hdrBtns);
      box.appendChild(header);

      box.appendChild(createStationEntryEl(grp, grp.from, true, gIndex, -1));

      const targetsWrap = document.createElement("div");
      targetsWrap.className = "targets-list";
      grp.targets.forEach(function (targetPt, tIndex) {
        targetsWrap.appendChild(createStationEntryEl(grp, targetPt, false, gIndex, tIndex));
      });
      box.appendChild(targetsWrap);

      const footer = document.createElement("div");
      footer.className = "group-box-footer";
      const addTargetBtn = document.createElement("button");
      addTargetBtn.type = "button";
      addTargetBtn.className = "btn btn-ghost btn-sm";
      addTargetBtn.innerHTML = "+ Add Target Station (<code>-</code>)";
      addTargetBtn.addEventListener("click", function () {
        grp.targets.push(makeEmptyPoint("geodetic"));
        renderGroupsEditor();
        updateOutputs(false);
      });
      footer.appendChild(addTargetBtn);
      box.appendChild(footer);

      els.groupsContainer.appendChild(box);
    });
  }

  function createStationEntryEl(grp, pt, isAt, gIndex, tIndex) {
    const entry = document.createElement("div");
    entry.className = "station-entry " + (isAt ? "at-entry" : "to-entry");

    const topBar = document.createElement("div");
    topBar.className = "station-top-bar";

    const roleDiv = document.createElement("div");
    roleDiv.className = "role-label";
    roleDiv.innerHTML =
      '<span class="symbol-pill ' +
      (isAt ? "symbol-at" : "symbol-to") +
      '">' +
      (isAt ? "@" : "-") +
      "</span>" +
      "<span>" +
      (isAt ? "From / Standpoint Station" : "To / Target Station #" + (tIndex + 1)) +
      "</span>";
    topBar.appendChild(roleDiv);

    const rightControls = document.createElement("div");
    rightControls.className = "row-tools";

    const modeToggle = document.createElement("div");
    modeToggle.className = "mode-toggle";

    const btnGeo = document.createElement("button");
    btnGeo.type = "button";
    btnGeo.className = "mode-btn" + (pt.mode === "geodetic" ? " active" : "");
    btnGeo.textContent = "HK Geodetic";
    btnGeo.addEventListener("click", function () {
      if (pt.mode !== "geodetic") {
        pt.mode = "geodetic";
        const match = stationMap.get((pt.station || "").trim().toUpperCase());
        if (match) {
          pt.station = match.id;
          pt.northing = match.nStr;
          pt.easting = match.eStr;
        }
        renderGroupsEditor();
        updateOutputs(true);
      }
    });

    const btnCustom = document.createElement("button");
    btnCustom.type = "button";
    btnCustom.className = "mode-btn" + (pt.mode === "custom" ? " active" : "");
    btnCustom.textContent = "Self-Defined";
    btnCustom.addEventListener("click", function () {
      if (pt.mode !== "custom") {
        pt.mode = "custom";
        renderGroupsEditor();
        updateOutputs(false);
      }
    });

    modeToggle.appendChild(btnGeo);
    modeToggle.appendChild(btnCustom);
    rightControls.appendChild(modeToggle);

    if (!isAt) {
      const makeAtBtn = document.createElement("button");
      makeAtBtn.type = "button";
      makeAtBtn.className = "icon-btn";
      makeAtBtn.title = "Create a new @ Standpoint Group from this station";
      makeAtBtn.textContent = "↳ New @";
      makeAtBtn.addEventListener("click", function () {
        const newFrom = {
          uid: nextUid(),
          mode: pt.mode,
          station: pt.station,
          northing: pt.northing,
          easting: pt.easting,
          remark: ""
        };
        const backsight = {
          uid: nextUid(),
          mode: grp.from.mode,
          station: grp.from.station,
          northing: grp.from.northing,
          easting: grp.from.easting,
          remark: ""
        };
        state.groups.splice(gIndex + 1, 0, {
          uid: nextUid(),
          from: newFrom,
          targets: [backsight, makeEmptyPoint("geodetic")]
        });
        renderGroupsEditor();
        updateOutputs(true);
        showToast("Added new @ group for " + (pt.station || "station"));
      });
      rightControls.appendChild(makeAtBtn);

      if (grp.targets.length > 1) {
        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "icon-btn delete-btn";
        delBtn.title = "Remove target station";
        delBtn.textContent = "✕";
        delBtn.addEventListener("click", function () {
          grp.targets.splice(tIndex, 1);
          renderGroupsEditor();
          updateOutputs(true);
        });
        rightControls.appendChild(delBtn);
      }
    }

    topBar.appendChild(rightControls);
    entry.appendChild(topBar);

    const fieldsGrid = document.createElement("div");
    fieldsGrid.className = "station-fields";

    const stnField = document.createElement("div");
    stnField.className = "field stn-name-col autocomplete-wrap";
    const stnLabel = document.createElement("label");
    stnLabel.textContent = pt.mode === "geodetic" ? "HK Geodetic Station (No. or Locality)" : "Self-Defined Station Name";
    const stnInput = document.createElement("input");
    stnInput.type = "text";
    stnInput.className = "mono-input";
    stnInput.value = pt.station || "";
    stnInput.placeholder = pt.mode === "geodetic" ? "Search station or locality…" : "Station name";
    stnInput.autocomplete = "off";

    const dropdown = document.createElement("div");
    dropdown.className = "ac-dropdown hidden";

    stnField.appendChild(stnLabel);
    stnField.appendChild(stnInput);
    stnField.appendChild(dropdown);

    const nField = document.createElement("div");
    nField.className = "field";
    const nLabel = document.createElement("label");
    nLabel.textContent = "Northing N (m)";
    const nInput = document.createElement("input");
    nInput.type = "text";
    nInput.inputMode = "decimal";
    nInput.className = "mono-input";
    nInput.value = pt.northing || "";
    nField.appendChild(nLabel);
    nField.appendChild(nInput);

    const eField = document.createElement("div");
    eField.className = "field";
    const eLabel = document.createElement("label");
    eLabel.textContent = "Easting E (m)";
    const eInput = document.createElement("input");
    eInput.type = "text";
    eInput.inputMode = "decimal";
    eInput.className = "mono-input";
    eInput.value = pt.easting || "";
    eField.appendChild(eLabel);
    eField.appendChild(eInput);

    const remField = document.createElement("div");
    remField.className = "field stn-rem-col";
    const remLabel = document.createElement("label");
    remLabel.textContent = "Remarks";
    const remInput = document.createElement("input");
    remInput.type = "text";
    remInput.value = pt.remark || "";
    remField.appendChild(remLabel);
    remField.appendChild(remInput);

    fieldsGrid.appendChild(stnField);
    fieldsGrid.appendChild(nField);
    fieldsGrid.appendChild(eField);
    fieldsGrid.appendChild(remField);
    entry.appendChild(fieldsGrid);

    const metaStrip = document.createElement("div");
    metaStrip.className = "station-meta-strip";
    entry.appendChild(metaStrip);

    function refreshRowMeta() {
      metaStrip.innerHTML = "";
      const code = (pt.station || "").trim().toUpperCase();
      const matched = pt.mode === "geodetic" ? stationMap.get(code) : null;

      const leftSpan = document.createElement("div");
      if (matched) {
        if (matched.type === "BM") {
          leftSpan.innerHTML =
            '<span class="stn-warn-badge">⚠ BM Vertical Control (' +
            escapeHtml(matched.name) +
            ") — SMO N/E rounded to 1m</span>";
        } else {
          const details = [matched.type, matched.name, matched.monument, matched.accuracy]
            .filter(Boolean)
            .join(" · ");
          leftSpan.innerHTML =
            '<span class="stn-info-badge">✓ ' +
            escapeHtml(details) +
            ' · <a class="geoinfo-link" href="https://www.map.gov.hk/gm/s/gss/' +
            encodeURIComponent(matched.id) +
            '/?lg=en" target="_blank" rel="noopener">GeoInfo Map ↗</a></span>';
        }
      } else if (pt.mode === "geodetic" && code) {
        leftSpan.innerHTML =
          '<span class="stn-warn-badge">Station "' +
          escapeHtml(pt.station) +
          '" not in SMO DB — enter N/E or switch to Self-Defined</span>';
      } else if (pt.mode === "custom" && code) {
        leftSpan.innerHTML = '<span class="stn-info-badge">Self-Defined Station</span>';
      }
      metaStrip.appendChild(leftSpan);

      if (!isAt) {
        const j = computeJoin(
          parseFloat(grp.from.northing),
          parseFloat(grp.from.easting),
          parseFloat(pt.northing),
          parseFloat(pt.easting)
        );
        if (j) {
          const chip = document.createElement("span");
          chip.className = "inline-join-chip";
          chip.textContent = "Dist: " + j.distStr + " m | Brg: " + j.hpBrg + " (" + j.dmsBrg + ")";
          metaStrip.appendChild(chip);
        }
      }
    }

    let activeIdx = -1;
    let currentSuggestions = [];

    function openAutocomplete() {
      dropdown.innerHTML = "";
      activeIdx = -1;
      currentSuggestions = [];

      if (pt.mode === "geodetic") {
        const matches = searchGeodeticStations(stnInput.value, 24);
        currentSuggestions = matches.map(function (m) {
          return { kind: "geodetic", data: m };
        });
        const typed = stnInput.value.trim();
        if (typed && !stationMap.has(typed.toUpperCase())) {
          currentSuggestions.push({ kind: "switch_custom", id: typed });
        }
      } else {
        rebuildCustomCache();
        const q = stnInput.value.trim().toUpperCase();
        customStationCache.forEach(function (c) {
          if (!q || c.id.toUpperCase().includes(q)) {
            currentSuggestions.push({ kind: "custom_reuse", data: c });
          }
        });
      }

      if (currentSuggestions.length === 0) {
        dropdown.classList.add("hidden");
        return;
      }

      currentSuggestions.forEach(function (item, idx) {
        const div = document.createElement("div");
        div.className = "ac-item";
        if (item.kind === "geodetic") {
          const s = item.data;
          div.innerHTML =
            '<div class="ac-item-top">' +
            '<span class="ac-stn-no">' +
            escapeHtml(s.id) +
            "</span>" +
            '<span class="ac-type-tag tag-' +
            escapeHtml(s.type) +
            '">' +
            escapeHtml(s.type) +
            (s.accuracy ? " · " + escapeHtml(s.accuracy) : "") +
            "</span>" +
            "</div>" +
            '<div class="ac-item-sub">' +
            "<span>" +
            escapeHtml(s.name || s.monument || "HK Control Station") +
            "</span>" +
            '<span class="ac-coords">N ' +
            escapeHtml(s.nStr) +
            " · E " +
            escapeHtml(s.eStr) +
            "</span>" +
            "</div>";
        } else if (item.kind === "custom_reuse") {
          const c = item.data;
          div.innerHTML =
            '<div class="ac-item-top">' +
            '<span class="ac-stn-no">' +
            escapeHtml(c.id) +
            "</span>" +
            '<span class="ac-type-tag tag-CUSTOM">SAVED CUSTOM</span>' +
            "</div>" +
            '<div class="ac-item-sub">' +
            "<span>Reuse job coordinates</span>" +
            '<span class="ac-coords">N ' +
            escapeHtml(c.nStr) +
            " · E " +
            escapeHtml(c.eStr) +
            "</span>" +
            "</div>";
        } else if (item.kind === "switch_custom") {
          div.innerHTML =
            '<div class="ac-item-top">' +
            '<span class="ac-stn-no">+ Use "' +
            escapeHtml(item.id) +
            '" as Self-Defined Station</span>' +
            '<span class="ac-type-tag tag-CUSTOM">CUSTOM</span>' +
            "</div>" +
            '<div class="ac-item-sub"><span>Enter custom HK1980 Northing &amp; Easting manually</span></div>';
        }

        div.addEventListener("mousedown", function (ev) {
          ev.preventDefault();
          applySuggestion(idx);
        });
        dropdown.appendChild(div);
      });

      dropdown.classList.remove("hidden");
    }

    function highlightItem(newIdx) {
      const children = dropdown.querySelectorAll(".ac-item");
      if (!children.length) return;
      activeIdx = ((newIdx % children.length) + children.length) % children.length;
      children.forEach(function (el, i) {
        el.classList.toggle("highlighted", i === activeIdx);
      });
      if (children[activeIdx]) {
        children[activeIdx].scrollIntoView({ block: "nearest" });
      }
    }

    function applySuggestion(idx) {
      const item = currentSuggestions[idx];
      if (!item) return;
      if (item.kind === "geodetic" || item.kind === "custom_reuse") {
        pt.station = item.data.id;
        pt.northing = item.data.nStr;
        pt.easting = item.data.eStr;
        stnInput.value = pt.station;
        nInput.value = pt.northing;
        eInput.value = pt.easting;
        dropdown.classList.add("hidden");
        if (isAt) renderGroupsEditor();
        else refreshRowMeta();
        updateOutputs(true);
      } else if (item.kind === "switch_custom") {
        pt.mode = "custom";
        pt.station = item.id;
        dropdown.classList.add("hidden");
        renderGroupsEditor();
        updateOutputs(false);
      }
    }

    stnInput.addEventListener("focus", openAutocomplete);
    stnInput.addEventListener("input", function () {
      pt.station = stnInput.value.trim();
      let matchedExact = false;
      if (pt.mode === "geodetic") {
        const exact = stationMap.get(pt.station.toUpperCase());
        if (exact) {
          pt.station = exact.id;
          pt.northing = exact.nStr;
          pt.easting = exact.eStr;
          nInput.value = pt.northing;
          eInput.value = pt.easting;
          matchedExact = true;
        }
      }
      openAutocomplete();
      refreshRowMeta();
      updateOutputs(matchedExact);
    });

    stnInput.addEventListener("keydown", function (ev) {
      if (dropdown.classList.contains("hidden")) return;
      if (ev.key === "ArrowDown") {
        ev.preventDefault();
        highlightItem(activeIdx + 1);
      } else if (ev.key === "ArrowUp") {
        ev.preventDefault();
        highlightItem(activeIdx - 1);
      } else if (ev.key === "Enter") {
        if (activeIdx >= 0) {
          ev.preventDefault();
          applySuggestion(activeIdx);
        } else if (currentSuggestions.length > 0 && currentSuggestions[0].kind === "geodetic") {
          ev.preventDefault();
          applySuggestion(0);
        }
      } else if (ev.key === "Escape") {
        dropdown.classList.add("hidden");
      }
    });

    stnInput.addEventListener("blur", function () {
      setTimeout(function () {
        dropdown.classList.add("hidden");
        if (isAt) renderGroupsEditor();
      }, 150);
    });

    nInput.addEventListener("input", function () {
      pt.northing = nInput.value.trim();
      refreshRowMeta();
      updateOutputs(false);
    });
    nInput.addEventListener("blur", function () {
      if (isAt) renderGroupsEditor();
      mapController.fitToModel();
    });

    eInput.addEventListener("input", function () {
      pt.easting = eInput.value.trim();
      refreshRowMeta();
      updateOutputs(false);
    });
    eInput.addEventListener("blur", function () {
      if (isAt) renderGroupsEditor();
      mapController.fitToModel();
    });

    remInput.addEventListener("input", function () {
      pt.remark = remInput.value;
      updateOutputs(false);
    });

    refreshRowMeta();
    return entry;
  }

  // =========================================================================
  // Compute Model & Render Table + Official .txt
  // =========================================================================

  function buildComputedModel() {
    readMetaFromInputs();
    let totalJoins = 0;
    let joinIndex = 0;

    const computedGroups = state.groups.map(function (grp, gIdx) {
      const n1 = parseFloat(grp.from.northing);
      const e1 = parseFloat(grp.from.easting);
      const fromValid = Number.isFinite(n1) && Number.isFinite(e1);
      const fromWgs = fromValid ? HK80_PROJ.hk80ToWgs84(n1, e1) : null;
      const fromMeta = stationMap.get((grp.from.station || "").toUpperCase());

      const targets = grp.targets.map(function (t) {
        const n2 = parseFloat(t.northing);
        const e2 = parseFloat(t.easting);
        const toValid = Number.isFinite(n2) && Number.isFinite(e2);
        const toWgs = toValid ? HK80_PROJ.hk80ToWgs84(n2, e2) : null;
        const join = computeJoin(n1, e1, n2, e2);
        const color = LINE_COLORS[joinIndex % LINE_COLORS.length];
        if (join) {
          totalJoins += 1;
          joinIndex += 1;
        }
        const toMeta = stationMap.get((t.station || "").toUpperCase());
        return {
          station: (t.station || "").trim(),
          mode: t.mode,
          n: n2,
          e: e2,
          valid: toValid,
          wgs: toWgs,
          nFormatted: formatCoord(t.northing),
          eFormatted: formatCoord(t.easting),
          remark: (t.remark || "").trim(),
          join: join,
          color: color,
          groupIndex: gIdx,
          geodeticInfo: t.mode === "geodetic" ? toMeta : null
        };
      });

      return {
        from: {
          station: (grp.from.station || "").trim(),
          mode: grp.from.mode,
          n: n1,
          e: e1,
          valid: fromValid,
          wgs: fromWgs,
          nFormatted: formatCoord(grp.from.northing),
          eFormatted: formatCoord(grp.from.easting),
          remark: (grp.from.remark || "").trim(),
          geodeticInfo: grp.from.mode === "geodetic" ? fromMeta : null
        },
        targets: targets
      };
    });

    return {
      groups: computedGroups,
      totalJoins: totalJoins
    };
  }

  let latestModel = null;

  function updateOutputs(autoFitMap) {
    latestModel = buildComputedModel();
    saveState();

    els.summaryStats.textContent =
      latestModel.groups.length +
      " standpoint group" +
      (latestModel.groups.length === 1 ? "" : "s") +
      " · " +
      latestModel.totalJoins +
      " computed join line" +
      (latestModel.totalJoins === 1 ? "" : "s");

    renderFormattedTable(latestModel);
    renderOfficialTxt(latestModel);
    mapController.setModel(latestModel, Boolean(autoFitMap));
  }

  function renderFormattedTable(model) {
    const showDetails = els.chkShowExtraDetails.checked;
    const isT1 = state.template === "survey_section";

    const hasAnyStation = model.groups.some(function (g) {
      return (
        g.from.station ||
        g.from.valid ||
        g.targets.some(function (t) {
          return t.station || t.valid;
        })
      );
    });

    if (isT1) {
      const m = state.meta1;
      els.tableHeaderPreview.innerHTML =
        '<div class="meta-title-banner">SURVEY SECTION — JOINS FOR ORIENTATION</div>' +
        '<div class="meta-kv-grid">' +
        "<div><strong>COMP FOLDER:</strong> " +
        escapeHtml(m.compFolder || "—") +
        "</div>" +
        "<div><strong>SURVEYED BY:</strong> " +
        escapeHtml(m.surveyedBy || "—") +
        "</div>" +
        "<div><strong>DATE:</strong> " +
        escapeHtml(m.date || "—") +
        "</div>" +
        "<div><strong>JOB NO. :</strong> " +
        escapeHtml(m.jobNo || "—") +
        "</div>" +
        "<div><strong>CHECKED BY:</strong> " +
        escapeHtml(m.checkedBy || "—") +
        "</div>" +
        "<div><strong>RUN:</strong> " +
        escapeHtml(m.timestamp || "—") +
        "</div>" +
        "</div>";

      els.resultTableHead.innerHTML =
        "<tr>" +
        '<th class="col-left">STATION</th>' +
        "<th>NORTHING</th>" +
        "<th>EASTING</th>" +
        "<th>H.DIST.</th>" +
        "<th>BRG.</th>" +
        '<th class="col-left">REMARKS</th>' +
        "</tr>";

      if (!hasAnyStation) {
        els.resultTableBody.innerHTML =
          '<tr><td colspan="6" class="empty-table-cell">Enter HK Geodetic or Self-Defined stations in Step 2 to compute join results.</td></tr>';
        return;
      }

      const rowsHtml = [];
      model.groups.forEach(function (g, gIdx) {
        const atSub =
          showDetails && g.from.geodeticInfo
            ? '<span class="sub-detail">' +
              escapeHtml(g.from.geodeticInfo.type + " · " + g.from.geodeticInfo.name) +
              "</span>"
            : "";

        rowsHtml.push(
          '<tr class="row-at' +
            (gIdx === 0 ? " row-group-first" : "") +
            '">' +
            '<td class="col-left">@' +
            escapeHtml(g.from.station || "---") +
            atSub +
            "</td>" +
            "<td>" +
            escapeHtml(g.from.nFormatted || "—") +
            "</td>" +
            "<td>" +
            escapeHtml(g.from.eFormatted || "—") +
            "</td>" +
            "<td></td>" +
            "<td></td>" +
            '<td class="col-left">' +
            escapeHtml(g.from.remark) +
            "</td>" +
            "</tr>"
        );

        g.targets.forEach(function (t) {
          const j = t.join;
          const stnSub =
            showDetails && t.geodeticInfo
              ? '<span class="sub-detail">' +
                escapeHtml(t.geodeticInfo.type + " · " + t.geodeticInfo.name) +
                "</span>"
              : "";
          const dNSub =
            showDetails && j
              ? '<span class="sub-detail">ΔN ' + (j.dN >= 0 ? "+" : "") + j.dN.toFixed(3) + "</span>"
              : "";
          const dESub =
            showDetails && j
              ? '<span class="sub-detail">ΔE ' + (j.dE >= 0 ? "+" : "") + j.dE.toFixed(3) + "</span>"
              : "";
          const dmsSub =
            showDetails && j ? '<span class="sub-detail">' + escapeHtml(j.dmsBrg) + "</span>" : "";

          rowsHtml.push(
            '<tr class="row-to">' +
              '<td class="col-left">-' +
              escapeHtml(t.station || "---") +
              stnSub +
              "</td>" +
              "<td>" +
              escapeHtml(t.nFormatted || "—") +
              dNSub +
              "</td>" +
              "<td>" +
              escapeHtml(t.eFormatted || "—") +
              dESub +
              "</td>" +
              "<td>" +
              (j ? escapeHtml(j.distStr) : "—") +
              "</td>" +
              "<td>" +
              (j ? escapeHtml(j.hpBrg) : "—") +
              dmsSub +
              "</td>" +
              '<td class="col-left">' +
              escapeHtml(t.remark) +
              "</td>" +
              "</tr>"
          );
        });
      });

      els.resultTableBody.innerHTML = rowsHtml.join("");
    } else {
      const m = state.meta2;
      els.tableHeaderPreview.innerHTML =
        '<div class="meta-title-banner">BASIC SURVEY COMPUTATION — JOIN COMPUTATION</div>' +
        '<div class="meta-kv-grid">' +
        "<div><strong>OFFICE / UNIT:</strong> " +
        escapeHtml(m.unit || "—") +
        "</div>" +
        "<div><strong>JOB DIRECTORY:</strong> " +
        escapeHtml(m.jobDir || "—") +
        "</div>" +
        "<div><strong>DATE OF RUN:</strong> " +
        escapeHtml(m.runDate || "—") +
        "</div>" +
        "</div>";

      const colCount = showDetails ? 6 : 5;
      els.resultTableHead.innerHTML =
        "<tr>" +
        '<th class="col-left">STATION/POINT</th>' +
        "<th>BEARING</th>" +
        "<th>DISTANCE</th>" +
        "<th>NORTHING</th>" +
        "<th>EASTING</th>" +
        (showDetails ? '<th class="col-left">REMARKS</th>' : "") +
        "</tr>";

      if (!hasAnyStation) {
        els.resultTableBody.innerHTML =
          '<tr><td colspan="' +
          colCount +
          '" class="empty-table-cell">Enter HK Geodetic or Self-Defined stations in Step 2 to compute join results.</td></tr>';
        return;
      }

      const rowsHtml = [];
      model.groups.forEach(function (g, gIdx) {
        const atSub =
          showDetails && g.from.geodeticInfo
            ? '<span class="sub-detail">' +
              escapeHtml(g.from.geodeticInfo.type + " · " + g.from.geodeticInfo.name) +
              "</span>"
            : "";

        rowsHtml.push(
          '<tr class="row-at' +
            (gIdx === 0 ? " row-group-first" : "") +
            '">' +
            '<td class="col-left">@ ' +
            escapeHtml(g.from.station || "---") +
            atSub +
            "</td>" +
            "<td></td>" +
            "<td></td>" +
            "<td>" +
            escapeHtml(g.from.nFormatted || "—") +
            "</td>" +
            "<td>" +
            escapeHtml(g.from.eFormatted || "—") +
            "</td>" +
            (showDetails ? '<td class="col-left">' + escapeHtml(g.from.remark) + "</td>" : "") +
            "</tr>"
        );

        g.targets.forEach(function (t) {
          const j = t.join;
          const stnSub =
            showDetails && t.geodeticInfo
              ? '<span class="sub-detail">' +
                escapeHtml(t.geodeticInfo.type + " · " + t.geodeticInfo.name) +
                "</span>"
              : "";
          const dmsSub =
            showDetails && j ? '<span class="sub-detail">' + escapeHtml(j.dmsBrg) + "</span>" : "";
          const dNSub =
            showDetails && j
              ? '<span class="sub-detail">ΔN ' + (j.dN >= 0 ? "+" : "") + j.dN.toFixed(3) + "</span>"
              : "";
          const dESub =
            showDetails && j
              ? '<span class="sub-detail">ΔE ' + (j.dE >= 0 ? "+" : "") + j.dE.toFixed(3) + "</span>"
              : "";

          rowsHtml.push(
            '<tr class="row-to">' +
              '<td class="col-left">- ' +
              escapeHtml(t.station || "---") +
              stnSub +
              "</td>" +
              "<td>" +
              (j ? escapeHtml(j.hpBrg) : "—") +
              dmsSub +
              "</td>" +
              "<td>" +
              (j ? escapeHtml(j.distStr) : "—") +
              "</td>" +
              "<td>" +
              escapeHtml(t.nFormatted || "—") +
              dNSub +
              "</td>" +
              "<td>" +
              escapeHtml(t.eFormatted || "—") +
              dESub +
              "</td>" +
              (showDetails ? '<td class="col-left">' + escapeHtml(t.remark) + "</td>" : "") +
              "</tr>"
          );
        });
      });

      els.resultTableBody.innerHTML = rowsHtml.join("");
    }
  }

  function getSuggestedBaseFilename() {
    if (state.template === "survey_section") {
      const parts = [state.meta1.compFolder, state.meta1.jobNo, "JOIN"]
        .map(function (s) {
          return String(s || "")
            .trim()
            .replace(/[^A-Za-z0-9_-]+/g, "_");
        })
        .filter(Boolean);
      return parts.length > 1 ? parts.join("_") : "HK1980_JOIN";
    }
    const dir = String(state.meta2.jobDir || "")
      .trim()
      .replace(/[^A-Za-z0-9_-]+/g, "_");
    return dir ? dir + "_JOIN" : "HK1980_BSC_JOIN";
  }

  function renderOfficialTxt(model) {
    const txt =
      state.template === "survey_section"
        ? generateTemplate1Txt(model.groups, state.meta1)
        : generateTemplate2Txt(model.groups, state.meta2);

    els.txtOutputPre.textContent = txt;
    els.txtFilenamePreview.textContent = getSuggestedBaseFilename() + ".txt";
  }

  // =========================================================================
  // Map control-station picker — assign a clicked station to a standpoint group
  // =========================================================================

  let pickedStation = null;

  function onStationPickerOutside(ev) {
    if (!els.mapStationPicker || els.mapStationPicker.classList.contains("hidden")) return;
    if (ev.target === els.mapStationPicker || els.mapStationPicker.contains(ev.target)) return;
    closeStationPicker();
  }

  function onStationPickerKey(ev) {
    if (ev.key === "Escape") closeStationPicker();
  }

  function closeStationPicker() {
    if (!els.mapStationPicker) return;
    els.mapStationPicker.classList.add("hidden");
    els.mapStationPicker.innerHTML = "";
    els.mapStationPicker.style.left = "";
    els.mapStationPicker.style.top = "";
    document.removeEventListener("mousedown", onStationPickerOutside, true);
    document.removeEventListener("keydown", onStationPickerKey, true);
    pickedStation = null;
  }

  function openStationPicker(stationNo, clientX, clientY) {
    if (!els.mapStationPicker || !els.mapViewport) return;
    const stn = stationMap.get(String(stationNo || "").toUpperCase());
    if (!stn) return;

    closeStationPicker();
    pickedStation = stn;

    const options = state.groups
      .map(function (_grp, idx) {
        const groupNo = idx + 1;
        return (
          '<button type="button" class="map-station-picker-btn" data-role="from" data-group="' +
          idx +
          '"><span class="picker-role-symbol">@</span> From (Standpoint Group #' +
          groupNo +
          ")</button>" +
          '<button type="button" class="map-station-picker-btn" data-role="to" data-group="' +
          idx +
          '"><span class="picker-role-symbol picker-role-to">-</span> To (Standpoint Group #' +
          groupNo +
          ")</button>"
        );
      })
      .join("");

    els.mapStationPicker.innerHTML =
      '<div class="map-station-picker-head"><span>' +
      escapeHtml(stn.type + " " + stn.id + (stn.name ? " · " + stn.name : "")) +
      '</span><button type="button" class="map-inspector-close" id="btnCloseStationPicker" title="Close">✕</button></div>' +
      '<div class="map-station-picker-coords">N ' +
      escapeHtml(stn.nStr) +
      " · E " +
      escapeHtml(stn.eStr) +
      '</div><div class="map-station-picker-list">' +
      options +
      "</div>";

    els.mapStationPicker.classList.remove("hidden");

    const rect = els.mapViewport.getBoundingClientRect();
    const pickerW = els.mapStationPicker.offsetWidth || 300;
    const pickerH = els.mapStationPicker.offsetHeight || 160;
    const left = Math.max(8, Math.min(rect.width - pickerW - 8, clientX - rect.left + 14));
    const top = Math.max(8, Math.min(rect.height - pickerH - 8, clientY - rect.top + 14));
    els.mapStationPicker.style.left = left + "px";
    els.mapStationPicker.style.top = top + "px";

    els.mapStationPicker.querySelectorAll("[data-role]").forEach(function (btn) {
      btn.addEventListener("mousedown", function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
      });
      btn.addEventListener("click", function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        if (pickedStation) {
          applyPickedStation(btn.getAttribute("data-role"), parseInt(btn.getAttribute("data-group"), 10), pickedStation);
        }
      });
    });

    const closeBtn = els.mapStationPicker.querySelector("#btnCloseStationPicker");
    if (closeBtn) closeBtn.addEventListener("click", closeStationPicker);

    document.addEventListener("mousedown", onStationPickerOutside, true);
    document.addEventListener("keydown", onStationPickerKey, true);
  }

  function applyPickedStation(role, groupIndex, stn) {
    const grp = state.groups[groupIndex];
    if (!grp || !stn) return;

    if (role === "from") {
      grp.from.mode = "geodetic";
      grp.from.station = stn.id;
      grp.from.northing = stn.nStr;
      grp.from.easting = stn.eStr;
    } else {
      let target = null;
      for (let i = 0; i < grp.targets.length; i++) {
        const t = grp.targets[i];
        if (!t.station && !t.northing && !t.easting) {
          target = t;
          break;
        }
      }
      if (!target) {
        target = makeEmptyPoint("geodetic");
        grp.targets.push(target);
      }
      target.mode = "geodetic";
      target.station = stn.id;
      target.northing = stn.nStr;
      target.easting = stn.eStr;
    }

    closeStationPicker();
    renderGroupsEditor();
    updateOutputs(false);

    const box = els.groupsContainer.children[groupIndex];
    if (box && box.scrollIntoView) box.scrollIntoView({ behavior: "smooth", block: "nearest" });

    showToast(
      stn.type +
        " " +
        stn.id +
        " → " +
        (role === "from" ? "From" : "To") +
        " of Standpoint Group #" +
        (groupIndex + 1)
    );
  }

  // =========================================================================
  // Interactive Slippy Tile + HK1980 Survey Vector Map Engine
  // =========================================================================

  const mapController = (function () {
    let centerLat = 22.312133;
    let centerLon = 114.178556;
    let zoom = 12;
    let basemap = "hk_topo";
    let currentModel = null;
    let selectedFeature = null;
    let hasFittedOnce = false;
    let exporting = false;

    const MIN_ZOOM = 10;
    const MAX_ZOOM = 22;
    // Basemap tile services stop earlier: LandsD layers at z20, OpenStreetMap at z19.
    const LANDSD_TILE_MAX_ZOOM = 20;
    const OSM_TILE_MAX_ZOOM = 19;

    // All-geodetic-control-points layer tuning
    const MAX_ALL_STATION_MARKERS = 1200;
    // Station / BM name tags appear from zoom level 16 upward (16/17/18/...)
    const MIN_ALL_STATION_LABEL_ZOOM = 16;
    // 0.0254 m / 96 dpi: converts metres-per-pixel into a map-ratio denominator.
    const MAP_METRE_PER_SCREEN_METRE = 0.0002645833;

    function getBasemapMaxZoom() {
      if (basemap === "osm") return OSM_TILE_MAX_ZOOM;
      if (basemap === "grid") return MAX_ZOOM;
      return LANDSD_TILE_MAX_ZOOM;
    }

    function isGridFallback() {
      return basemap === "grid" || zoom > getBasemapMaxZoom();
    }

    function getScaleDenominator() {
      const mPerPx = (156543.03392 * Math.cos((centerLat * Math.PI) / 180)) / Math.pow(2, zoom);
      return mPerPx / MAP_METRE_PER_SCREEN_METRE;
    }

    function lonToWorldX(lon, z) {
      const scale = 256 * Math.pow(2, z);
      return ((lon + 180) / 360) * scale;
    }

    function latToWorldY(lat, z) {
      const rad = (Math.max(-85.0511, Math.min(85.0511, lat)) * Math.PI) / 180;
      const scale = 256 * Math.pow(2, z);
      return ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * scale;
    }

    function worldXToLon(wx, z) {
      const scale = 256 * Math.pow(2, z);
      return (wx / scale) * 360 - 180;
    }

    function worldYToLat(wy, z) {
      const scale = 256 * Math.pow(2, z);
      const n = Math.PI - (2 * Math.PI * wy) / scale;
      return (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
    }

    function getViewportSize() {
      const rect = els.mapViewport.getBoundingClientRect
        ? els.mapViewport.getBoundingClientRect()
        : { width: 960, height: 500 };
      return {
        w: rect.width > 0 ? rect.width : 960,
        h: rect.height > 0 ? rect.height : 500
      };
    }

    function latLonToScreen(lat, lon) {
      const vp = getViewportSize();
      const cx = lonToWorldX(centerLon, zoom);
      const cy = latToWorldY(centerLat, zoom);
      return {
        x: vp.w / 2 + (lonToWorldX(lon, zoom) - cx),
        y: vp.h / 2 + (latToWorldY(lat, zoom) - cy)
      };
    }

    function screenToLatLon(sx, sy) {
      const vp = getViewportSize();
      const cx = lonToWorldX(centerLon, zoom);
      const cy = latToWorldY(centerLat, zoom);
      const wx = cx + (sx - vp.w / 2);
      const wy = cy + (sy - vp.h / 2);
      return {
        lat: worldYToLat(wy, zoom),
        lon: worldXToLon(wx, zoom)
      };
    }

    function collectValidPoints(model) {
      const pts = [];
      if (!model) return pts;
      model.groups.forEach(function (g) {
        if (g.from.valid && g.from.wgs) {
          pts.push({
            station: g.from.station || "STANDPOINT",
            role: "at",
            n: g.from.n,
            e: g.from.e,
            nStr: g.from.nFormatted,
            eStr: g.from.eFormatted,
            lat: g.from.wgs.lat,
            lon: g.from.wgs.lon,
            geodeticInfo: g.from.geodeticInfo
          });
        }
        g.targets.forEach(function (t) {
          if (t.valid && t.wgs) {
            pts.push({
              station: t.station || "TARGET",
              role: "to",
              n: t.n,
              e: t.e,
              nStr: t.nFormatted,
              eStr: t.eFormatted,
              lat: t.wgs.lat,
              lon: t.wgs.lon,
              geodeticInfo: t.geodeticInfo
            });
          }
        });
      });
      return pts;
    }

    function fitToModel() {
      const pts = collectValidPoints(currentModel);
      if (pts.length === 0) {
        render();
        return;
      }

      if (pts.length === 1) {
        centerLat = pts[0].lat;
        centerLon = pts[0].lon;
        zoom = 18;
        render();
        return;
      }

      let minLat = Infinity,
        maxLat = -Infinity,
        minLon = Infinity,
        maxLon = -Infinity;
      pts.forEach(function (p) {
        if (p.lat < minLat) minLat = p.lat;
        if (p.lat > maxLat) maxLat = p.lat;
        if (p.lon < minLon) minLon = p.lon;
        if (p.lon > maxLon) maxLon = p.lon;
      });

      centerLat = (minLat + maxLat) / 2;
      centerLon = (minLon + maxLon) / 2;

      const vp = getViewportSize();
      const padX = Math.max(120, vp.w * 0.24);
      const padY = Math.max(110, vp.h * 0.24);
      const availW = Math.max(160, vp.w - padX);
      const availH = Math.max(140, vp.h - padY);

      const maxZ = Math.min(MAX_ZOOM, getBasemapMaxZoom());
      let bestZ = MIN_ZOOM;
      for (let z = maxZ; z >= MIN_ZOOM; z--) {
        const dx = Math.abs(lonToWorldX(maxLon, z) - lonToWorldX(minLon, z));
        const dy = Math.abs(latToWorldY(minLat, z) - latToWorldY(maxLat, z));
        if (dx <= availW && dy <= availH) {
          bestZ = z;
          break;
        }
      }
      zoom = bestZ;
      render();
    }

    function getTileUrls(z, x, y) {
      if (basemap === "hk_topo") {
        return [
          "https://mapapi.hkmapservice.gov.hk/gs/api/v1.0.0/xyz/basemap/WGS84/" + z + "/" + x + "/" + y + ".png",
          "https://mapapi.hkmapservice.gov.hk/gs/api/v1.0.0/xyz/label/hk/en/WGS84/" + z + "/" + x + "/" + y + ".png"
        ];
      }
      if (basemap === "hk_imagery") {
        return [
          "https://mapapi.hkmapservice.gov.hk/gs/api/v1.0.0/xyz/imagery/WGS84/" + z + "/" + x + "/" + y + ".png",
          "https://mapapi.hkmapservice.gov.hk/gs/api/v1.0.0/xyz/label/hk/en/WGS84/" + z + "/" + x + "/" + y + ".png"
        ];
      }
      if (basemap === "osm") {
        return ["https://tile.openstreetmap.org/" + z + "/" + x + "/" + y + ".png"];
      }
      return [];
    }

    function renderTiles(vp) {
      els.mapTilesLayer.innerHTML = "";
      if (basemap === "grid") {
        els.mapAttribution.textContent = "HK1980 Metric Coordinate Grid (Offline Mode)";
        return;
      }
      if (zoom > getBasemapMaxZoom()) {
        els.mapAttribution.textContent = "Beyond basemap zoom · Offline HK1980 Grid";
        return;
      }

      if (basemap === "osm") {
        els.mapAttribution.textContent = "© OpenStreetMap contributors";
      } else {
        els.mapAttribution.textContent = "Map from Lands Department";
      }

      const z = Math.round(zoom);
      const maxTile = Math.pow(2, z);

      const cx = lonToWorldX(centerLon, z);
      const cy = latToWorldY(centerLat, z);
      const leftWorld = cx - vp.w / 2;
      const topWorld = cy - vp.h / 2;

      const minTx = Math.floor(leftWorld / 256);
      const maxTx = Math.floor((leftWorld + vp.w) / 256);
      const minTy = Math.floor(topWorld / 256);
      const maxTy = Math.floor((topWorld + vp.h) / 256);

      for (let tx = minTx; tx <= maxTx; tx++) {
        for (let ty = minTy; ty <= maxTy; ty++) {
          if (ty < 0 || ty >= maxTile) continue;
          const wrappedTx = ((tx % maxTile) + maxTile) % maxTile;
          const urls = getTileUrls(z, wrappedTx, ty);
          const leftPx = Math.round(tx * 256 - leftWorld);
          const topPx = Math.round(ty * 256 - topWorld);

          urls.forEach(function (url) {
            const img = document.createElement("img");
            img.className = "map-tile";
            // CORS-enabled so the visible map can later be composited/exported to PNG
            img.crossOrigin = "anonymous";
            img.src = url;
            img.alt = "";
            img.style.left = leftPx + "px";
            img.style.top = topPx + "px";
            img.onerror = function () {
              this.style.display = "none";
            };
            els.mapTilesLayer.appendChild(img);
          });
        }
      }
    }

    function computeScaleInfo() {
      const mPerPx =
        (156543.03392 * Math.cos((centerLat * Math.PI) / 180)) / Math.pow(2, zoom);
      const targetMeters = mPerPx * 90;
      const niceSteps = [5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000];
      let chosen = niceSteps[niceSteps.length - 1];
      for (let i = 0; i < niceSteps.length; i++) {
        if (niceSteps[i] >= targetMeters * 0.65) {
          chosen = niceSteps[i];
          break;
        }
      }
      const widthPx = Math.max(40, Math.min(140, Math.round(chosen / mPerPx)));
      return {
        chosen: chosen,
        widthPx: widthPx,
        label: chosen >= 1000 ? chosen / 1000 + " km" : chosen + " m"
      };
    }

    function updateScaleBar() {
      const info = computeScaleInfo();
      els.mapScaleLine.style.width = info.widthPx + "px";
      els.mapScaleText.textContent = info.label;
    }

    function getBasemapCaption() {
      if (basemap !== "grid" && isGridFallback()) return "HK1980 Grid (Offline Fallback)";
      if (basemap === "hk_topo") return "HK LandsD Topographic Map";
      if (basemap === "hk_imagery") return "HK LandsD Aerial Imagery";
      if (basemap === "osm") return "OpenStreetMap";
      return "HK1980 Grid (Offline)";
    }

    function getBasemapAttribution(includeTiles, tilesDrawn) {
      if (basemap === "grid" || isGridFallback()) return "HK1980 Metric Coordinate Grid (Offline Mode)";
      if (!includeTiles) return "Basemap omitted (cross-origin restriction)";
      if (!tilesDrawn) return "Basemap tiles unavailable (offline)";
      if (basemap === "osm") return "© OpenStreetMap contributors";
      return "Map from Lands Department (CSDI / HKMS)";
    }

    function waitForTilesReady(timeoutMs) {
      const tiles = Array.prototype.slice.call(
        els.mapTilesLayer.querySelectorAll("img.map-tile")
      );
      if (tiles.length === 0) return Promise.resolve();

      return new Promise(function (resolve) {
        let settled = 0;
        let done = false;
        const total = tiles.length;

        function finish() {
          if (done) return;
          done = true;
          resolve();
        }

        const timer = setTimeout(finish, timeoutMs || 1800);

        function onSettle() {
          settled += 1;
          if (settled >= total) {
            clearTimeout(timer);
            finish();
          }
        }

        tiles.forEach(function (img) {
          if (img.complete) {
            onSettle();
            return;
          }
          img.addEventListener("load", onSettle);
          img.addEventListener("error", onSettle);
        });
      });
    }

    function serializeVectorSvg(vp) {
      const clone = els.mapVectorSvg.cloneNode(true);
      clone.setAttribute("width", String(vp.w));
      clone.setAttribute("height", String(vp.h));
      clone.setAttribute("viewBox", "0 0 " + vp.w + " " + vp.h);
      const xml = new XMLSerializer().serializeToString(clone);
      return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(xml);
    }

    function loadImageForCanvas(url) {
      return new Promise(function (resolve, reject) {
        const img = new Image();
        img.onload = function () {
          resolve(img);
        };
        img.onerror = function () {
          reject(new Error("Map overlay image could not be rasterized"));
        };
        img.src = url;
      });
    }

    function drawExportFooter(ctx, vp, includeTiles, tilesDrawn) {
      const barH = 30;
      const y = vp.h - barH;
      const compact = vp.w < 620;
      const scaleInfo = computeScaleInfo();

      ctx.fillStyle = "rgba(255, 255, 255, 0.92)";
      ctx.fillRect(0, y, vp.w, barH);
      ctx.strokeStyle = "rgba(203, 213, 225, 0.9)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, y + 0.5);
      ctx.lineTo(vp.w, y + 0.5);
      ctx.stroke();

      // Title (left) + attribution / timestamp (right)
      ctx.textAlign = "left";
      ctx.textBaseline = "alphabetic";
      ctx.fillStyle = "#0f4c5c";
      ctx.font = "700 " + (compact ? 9 : 11) + "px monospace";
      ctx.fillText("HK1980 Join Computation · " + getBasemapCaption(), 8, y + 13);

      const now = new Date();
      const stamp =
        String(now.getDate()).padStart(2, "0") +
        "/" +
        String(now.getMonth() + 1).padStart(2, "0") +
        "/" +
        now.getFullYear() +
        " " +
        String(now.getHours()).padStart(2, "0") +
        ":" +
        String(now.getMinutes()).padStart(2, "0");

      ctx.textAlign = "right";
      ctx.fillStyle = "#475569";
      ctx.font = "600 " + (compact ? 8 : 10) + "px monospace";
      ctx.fillText(
        getBasemapAttribution(includeTiles, tilesDrawn) + (compact ? "" : " · " + stamp),
        vp.w - 8,
        y + 13
      );

      // Scale bar (bottom-left)
      ctx.fillStyle = "rgba(15, 76, 92, 0.14)";
      ctx.fillRect(8, y + 18, scaleInfo.widthPx, 6);
      ctx.strokeStyle = "#0f4c5c";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(8, y + 18.5);
      ctx.lineTo(8 + scaleInfo.widthPx, y + 18.5);
      ctx.moveTo(8, y + 18);
      ctx.lineTo(8, y + 24);
      ctx.moveTo(8 + scaleInfo.widthPx, y + 18);
      ctx.lineTo(8 + scaleInfo.widthPx, y + 24);
      ctx.stroke();

      ctx.textAlign = "left";
      ctx.fillStyle = "#0f172a";
      ctx.font = "700 10px monospace";
      ctx.fillText(scaleInfo.label, 12 + scaleInfo.widthPx, y + 24);
    }

    function roundRectPath(ctx, x, y, w, h, r) {
      const rad = Math.min(r, w / 2, h / 2);
      ctx.beginPath();
      ctx.moveTo(x + rad, y);
      ctx.lineTo(x + w - rad, y);
      ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
      ctx.lineTo(x + w, y + h - rad);
      ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
      ctx.lineTo(x + rad, y + h);
      ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
      ctx.lineTo(x, y + rad);
      ctx.quadraticCurveTo(x, y, x + rad, y);
      ctx.closePath();
    }

    function truncateCanvasText(ctx, text, maxWidth) {
      const str = String(text == null ? "" : text);
      if (ctx.measureText(str).width <= maxWidth) return str;
      let cut = str;
      while (cut.length > 1 && ctx.measureText(cut + "…").width > maxWidth) {
        cut = cut.slice(0, -1);
      }
      return cut + "…";
    }

    // Grid-north arrow badge drawn into the exported PNG (top-right corner)
    function drawExportNorthArrow(ctx, vp) {
      const w = 36;
      const h = 42;
      const x = vp.w - w - 10;
      const y = 10;

      ctx.save();
      roundRectPath(ctx, x, y, w, h, 6);
      ctx.fillStyle = "rgba(255, 255, 255, 0.95)";
      ctx.fill();
      ctx.strokeStyle = "#94a3b8";
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.fillStyle = "#0f4c5c";
      ctx.font = "700 10px monospace";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("N", x + w / 2, y + 12);

      const ax = x + w / 2 - 8;
      const ay = y + 20;
      ctx.beginPath();
      ctx.moveTo(ax + 8, ay + 1);
      ctx.lineTo(ax + 3, ay + 14);
      ctx.lineTo(ax + 8, ay + 11);
      ctx.lineTo(ax + 13, ay + 14);
      ctx.closePath();
      ctx.fillStyle = "#0f4c5c";
      ctx.fill();

      ctx.restore();
    }

    function buildExportLegendRows() {
      const rows = [];

      if (currentModel) {
        const joinRows = [];
        currentModel.groups.forEach(function (g) {
          g.targets.forEach(function (t) {
            if (!t.join) return;
            joinRows.push({
              kind: "join",
              color: t.color,
              text:
                "@" +
                (g.from.station || "---") +
                " → -" +
                (t.station || "---") +
                " · " +
                t.join.hpBrg +
                " · " +
                t.join.distStr +
                " m"
            });
          });
        });
        const maxJoinRows = 8;
        joinRows.slice(0, maxJoinRows).forEach(function (row) {
          rows.push(row);
        });
        if (joinRows.length > maxJoinRows) {
          const extra = joinRows.length - maxJoinRows;
          rows.push({ kind: "text", text: "+ " + extra + " more join line" + (extra === 1 ? "" : "s") });
        }

        const pts = collectValidPoints(currentModel);
        if (pts.some(function (p) { return p.role === "at"; })) {
          rows.push({ kind: "at", text: "Standpoint (From)" });
        }
        if (pts.some(function (p) { return p.role === "to"; })) {
          rows.push({ kind: "to", text: "Target (To)" });
        }
      }

      if (els.chkShowAllStations && els.chkShowAllStations.checked) {
        rows.push({ kind: "aqua", text: "Control point (TRIG / TRAV / SATREF)" });
        rows.push({ kind: "bm", text: "Bench Mark (BM)" });
      }

      return rows;
    }

    // Legend panel drawn into the exported PNG (top-left corner)
    function drawExportLegend(ctx, vp) {
      const rows = buildExportLegendRows();
      if (rows.length === 0) return;

      const pad = 7;
      const lineH = 14;
      const titleH = 15;
      const symbolW = 18;
      const textGap = 6;
      const maxPanelW = Math.max(120, Math.min(330, vp.w - 62));
      const maxTextW = Math.max(60, maxPanelW - pad * 2 - symbolW - textGap);

      ctx.save();
      ctx.font = "600 9.5px monospace";
      const texts = rows.map(function (row) {
        return truncateCanvasText(ctx, row.text, maxTextW);
      });

      let panelW = 92;
      texts.forEach(function (txt) {
        const w = ctx.measureText(txt).width + symbolW + textGap + pad * 2;
        if (w > panelW) panelW = w;
      });
      panelW = Math.min(panelW, maxPanelW);

      const panelH = pad * 2 + titleH + rows.length * lineH;
      const x = 10;
      const y = 10;

      roundRectPath(ctx, x, y, panelW, panelH, 6);
      ctx.fillStyle = "rgba(255, 255, 255, 0.94)";
      ctx.fill();
      ctx.strokeStyle = "#cbd5e1";
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.fillStyle = "#0f4c5c";
      ctx.font = "700 9.5px monospace";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText("LEGEND", x + pad, y + pad + 5);
      ctx.strokeStyle = "#e2e8f0";
      ctx.beginPath();
      ctx.moveTo(x + pad, y + pad + titleH - 3.5);
      ctx.lineTo(x + panelW - pad, y + pad + titleH - 3.5);
      ctx.stroke();

      const top = y + pad + titleH;
      rows.forEach(function (row, i) {
        const cy = top + i * lineH + lineH / 2;
        const sx = x + pad;
        const tx = sx + symbolW + textGap;

        ctx.save();
        if (row.kind === "join") {
          ctx.strokeStyle = row.color || "#0284c7";
          ctx.lineWidth = 3;
          ctx.lineCap = "round";
          ctx.beginPath();
          ctx.moveTo(sx + 1, cy);
          ctx.lineTo(sx + symbolW - 3, cy);
          ctx.stroke();
        } else if (row.kind === "at") {
          ctx.beginPath();
          ctx.moveTo(sx + 7, cy - 6);
          ctx.lineTo(sx + 1.5, cy + 5);
          ctx.lineTo(sx + 12.5, cy + 5);
          ctx.closePath();
          ctx.fillStyle = "#0f4c5c";
          ctx.fill();
          ctx.fillStyle = "#ffffff";
          ctx.beginPath();
          ctx.arc(sx + 7, cy + 1.2, 1.2, 0, Math.PI * 2);
          ctx.fill();
        } else if (row.kind === "to") {
          ctx.beginPath();
          ctx.arc(sx + 7, cy, 4.6, 0, Math.PI * 2);
          ctx.fillStyle = "#1e3a8a";
          ctx.fill();
          ctx.beginPath();
          ctx.arc(sx + 7, cy, 1.6, 0, Math.PI * 2);
          ctx.fillStyle = "#7dd3fc";
          ctx.fill();
        } else if (row.kind === "aqua" || row.kind === "bm") {
          ctx.fillStyle = row.kind === "aqua" ? "#22d3ee" : "#e879f9";
          ctx.strokeStyle = row.kind === "aqua" ? "#0f172a" : "#4a044e";
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.rect(sx + 3, cy - 4, 8, 8);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(sx + 5.6, cy - 1.4, 2.8, 2.8);
        }
        ctx.restore();

        ctx.fillStyle = "#0f172a";
        ctx.font = "600 9.5px monospace";
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.fillText(texts[i], tx, cy + 0.5);
      });

      ctx.restore();
    }

    function paintExportCanvas(vp, scaleFactor, includeTiles, vectorImg) {
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(vp.w * scaleFactor));
      canvas.height = Math.max(1, Math.round(vp.h * scaleFactor));
      const ctx = canvas.getContext("2d");
      ctx.setTransform(scaleFactor, 0, 0, scaleFactor, 0, 0);

      ctx.fillStyle = "#e8eef5";
      ctx.fillRect(0, 0, vp.w, vp.h);

      let tilesDrawn = 0;
      if (includeTiles) {
        els.mapTilesLayer.querySelectorAll("img.map-tile").forEach(function (img) {
          if (!img.complete || img.naturalWidth === 0 || img.style.display === "none") {
            return;
          }
          const left = parseFloat(img.style.left) || 0;
          const top = parseFloat(img.style.top) || 0;
          try {
            ctx.drawImage(img, left, top, 256, 256);
            tilesDrawn += 1;
          } catch (_) {}
        });
      }

      if (vectorImg) {
        ctx.drawImage(vectorImg, 0, 0, vp.w, vp.h);
      }

      // Exported-image annotations: north arrow (top-right) + legend (top-left)
      drawExportNorthArrow(ctx, vp);
      drawExportLegend(ctx, vp);

      drawExportFooter(ctx, vp, includeTiles, tilesDrawn);
      return canvas;
    }

    function canvasToBlob(canvas) {
      return new Promise(function (resolve, reject) {
        if (canvas.toBlob) {
          try {
            canvas.toBlob(function (blob) {
              if (blob) resolve(blob);
              else reject(new Error("Empty PNG data"));
            }, "image/png");
          } catch (err) {
            reject(err);
          }
          return;
        }
        try {
          const dataUrl = canvas.toDataURL("image/png");
          const base64 = dataUrl.split(",")[1] || "";
          const bin = atob(base64);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          resolve(new Blob([bytes], { type: "image/png" }));
        } catch (err) {
          reject(err);
        }
      });
    }

    async function exportPng() {
      if (exporting) return;
      exporting = true;

      const btn = els.btnMapSavePng;
      const prevLabel = btn ? btn.textContent : "";
      if (btn) {
        btn.disabled = true;
        btn.textContent = "Saving…";
      }

      try {
        const vp = getViewportSize();
        const scaleFactor = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
        const includeTiles = !isGridFallback();

        if (includeTiles) {
          await waitForTilesReady(1800);
        }

        let vectorImg = null;
        try {
          vectorImg = await loadImageForCanvas(serializeVectorSvg(vp));
        } catch (_) {
          vectorImg = null;
        }

        let blob = null;
        let basemapOmitted = false;

        try {
          blob = await canvasToBlob(paintExportCanvas(vp, scaleFactor, includeTiles, vectorImg));
        } catch (_) {
          // Tainted canvas (tile server without CORS): export vectors only
          blob = await canvasToBlob(paintExportCanvas(vp, scaleFactor, false, vectorImg));
          basemapOmitted = true;
        }

        const fn = getSuggestedBaseFilename() + "_MAP.png";
        downloadFile(blob, fn, "image/png");
        showToast(basemapOmitted ? "Saved " + fn + " (basemap omitted)" : "Saved map image " + fn);
      } catch (_) {
        showToast("Could not export map image — please try again");
      } finally {
        exporting = false;
        if (btn) {
          btn.disabled = false;
          btn.textContent = prevLabel || "Save Map Image";
        }
      }
    }

    function buildOfflineGridSvg(vp) {
      if (!isGridFallback()) return "";

      const tl = screenToLatLon(0, 0);
      const br = screenToLatLon(vp.w, vp.h);
      const hkTL = HK80_PROJ.wgs84ToHk80Approx(tl.lat, tl.lon);
      const hkBR = HK80_PROJ.wgs84ToHk80Approx(br.lat, br.lon);

      const minE = Math.min(hkTL.e, hkBR.e);
      const maxE = Math.max(hkTL.e, hkBR.e);
      const minN = Math.min(hkTL.n, hkBR.n);
      const maxN = Math.max(hkTL.n, hkBR.n);

      const spanE = Math.max(10, maxE - minE);
      const rawStep = spanE / 6;
      const gridSteps = [10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000];
      let step = 1000;
      for (let i = 0; i < gridSteps.length; i++) {
        if (gridSteps[i] >= rawStep) {
          step = gridSteps[i];
          break;
        }
      }

      const out = [];
      out.push('<rect x="0" y="0" width="' + vp.w + '" height="' + vp.h + '" fill="#f8fafc"/>');

      const startE = Math.floor(minE / step) * step;
      for (let eVal = startE; eVal <= maxE; eVal += step) {
        const w1 = HK80_PROJ.hk80ToWgs84Local(minN, eVal);
        const w2 = HK80_PROJ.hk80ToWgs84Local(maxN, eVal);
        const p1 = latLonToScreen(w1.lat, w1.lon);
        const p2 = latLonToScreen(w2.lat, w2.lon);
        out.push(
          '<line x1="' +
            p1.x.toFixed(1) +
            '" y1="0" x2="' +
            p2.x.toFixed(1) +
            '" y2="' +
            vp.h +
            '" stroke="#cbd5e1" stroke-width="1" stroke-dasharray="3 3"/>'
        );
        out.push(
          '<text x="' +
            (p1.x + 4).toFixed(1) +
            '" y="16" font-size="10" fill="#64748b" font-family="monospace">E ' +
            Math.round(eVal) +
            "</text>"
        );
      }

      const startN = Math.floor(minN / step) * step;
      for (let nVal = startN; nVal <= maxN; nVal += step) {
        const w1 = HK80_PROJ.hk80ToWgs84Local(nVal, minE);
        const w2 = HK80_PROJ.hk80ToWgs84Local(nVal, maxE);
        const p1 = latLonToScreen(w1.lat, w1.lon);
        const p2 = latLonToScreen(w2.lat, w2.lon);
        out.push(
          '<line x1="0" y1="' +
            p1.y.toFixed(1) +
            '" x2="' +
            vp.w +
            '" y2="' +
            p2.y.toFixed(1) +
            '" stroke="#cbd5e1" stroke-width="1" stroke-dasharray="3 3"/>'
        );
        out.push(
          '<text x="6" y="' +
            (p1.y - 4).toFixed(1) +
            '" font-size="10" fill="#64748b" font-family="monospace">N ' +
            Math.round(nVal) +
            "</text>"
        );
      }

      return out.join("");
    }

    /**
     * Draws every HK geodetic control station that falls inside the viewport,
     * using the aqua survey-mark style. Markers are capped for smooth panning;
     * station-number labels are only drawn when the view is not too dense.
     */
    function buildAllStationsLayer(vp) {
      const off = { svg: "", enabled: false, drawn: 0, visible: 0, total: 0, labels: false };
      if (!els.chkShowAllStations || !els.chkShowAllStations.checked) return off;

      const stations = getAllStationsWgs();
      if (!stations.length) return off;

      const tl = screenToLatLon(-40, -40);
      const br = screenToLatLon(vp.w + 40, vp.h + 40);
      const minLat = Math.min(tl.lat, br.lat);
      const maxLat = Math.max(tl.lat, br.lat);
      const minLon = Math.min(tl.lon, br.lon);
      const maxLon = Math.max(tl.lon, br.lon);

      const visible = [];
      for (let i = 0; i < stations.length; i++) {
        const s = stations[i];
        if (s.lat >= minLat && s.lat <= maxLat && s.lon >= minLon && s.lon <= maxLon) {
          visible.push(s);
        }
      }
      if (visible.length === 0) return off;

      let list = visible;
      if (list.length > MAX_ALL_STATION_MARKERS) {
        list = visible
          .slice()
          .sort(function (a, b) {
            return a.rank - b.rank;
          })
          .slice(0, MAX_ALL_STATION_MARKERS);
      }

      const scaleDenominator = getScaleDenominator();
      const showLabels = zoom >= MIN_ALL_STATION_LABEL_ZOOM;
      const parts = ['<g class="all-station-layer">'];
      let drawn = 0;

      for (let i = 0; i < list.length; i++) {
        const s = list[i];
        const p = latLonToScreen(s.lat, s.lon);
        if (p.x < -20 || p.x > vp.w + 20 || p.y < -20 || p.y > vp.h + 20) continue;

        const isBm = s.type === "BM";
        const markFill = isBm ? "#e879f9" : "#22d3ee";
        const markStroke = isBm ? "#4a044e" : "#0f172a";
        const labelColor = isBm ? "#f0abfc" : "#f8fafc";
        const tip =
          s.type + " " + s.id + (s.name ? " · " + s.name : "") + " (N " + s.nStr + ", E " + s.eStr + ")";

        let label = "";
        if (showLabels) {
          const labelText = s.type === "BM" ? "BM " + s.id : s.id;
          const labelW = Math.max(34, labelText.length * 6.4 + 10);
          label =
            '<rect x="9.5" y="-8.5" width="' +
            labelW.toFixed(1) +
            '" height="17" rx="3" fill="rgba(15, 23, 42, 0.92)"/>' +
            '<text class="all-station-label" x="14" y="3.8" font-size="10" font-weight="700" fill="' +
            labelColor +
            '" font-family="monospace">' +
            escapeHtml(labelText) +
            "</text>";
        }

        parts.push(
          '<g class="all-station-node" data-stn-no="' +
            escapeHtml(s.id) +
            '" data-stn-type="' +
            escapeHtml(s.type) +
            '" transform="translate(' +
            p.x.toFixed(1) +
            "," +
            p.y.toFixed(1) +
            ')">' +
            "<title>" +
            escapeHtml(tip) +
            "</title>" +
            '<rect class="all-station-mark" x="-5" y="-5" width="10" height="10" rx="1.5" fill="' +
            markFill +
            '" stroke="' +
            markStroke +
            '" stroke-width="2"/>' +
            '<rect x="-1.6" y="-1.6" width="3.2" height="3.2" fill="#ffffff" opacity="0.92"/>' +
            label +
            "</g>"
        );
        drawn += 1;
      }

      parts.push("</g>");

      return {
        svg: parts.join(""),
        enabled: true,
        drawn: drawn,
        visible: visible.length,
        total: stations.length,
        labels: showLabels,
        scale: scaleDenominator
      };
    }

    function renderVectorsAndLegend(vp) {
      const showLineLabels = els.chkMapLineLabels.checked;
      const showCoords = els.chkMapCoords.checked;

      const svgParts = [];
      svgParts.push(buildOfflineGridSvg(vp));

      // All HK geodetic control stations (aqua survey marks) — drawn beneath
      // the plotted join vectors/station labels so computations stay on top.
      const allStationsLayer = buildAllStationsLayer(vp);
      svgParts.push(allStationsLayer.svg);

      const validPoints = collectValidPoints(currentModel);
      els.mapEmptyNotice.classList.toggle("hidden", validPoints.length > 0);

      const stationNodes = new Map();
      const joinFeatures = [];

      if (currentModel) {
        currentModel.groups.forEach(function (g) {
          if (g.from.valid && g.from.wgs) {
            const key = g.from.station + "_" + g.from.nFormatted + "_" + g.from.eFormatted;
            stationNodes.set(key, {
              key: key,
              station: g.from.station || "STANDPOINT",
              isAt: true,
              nStr: g.from.nFormatted,
              eStr: g.from.eFormatted,
              lat: g.from.wgs.lat,
              lon: g.from.wgs.lon,
              info: g.from.geodeticInfo
            });
          }

          g.targets.forEach(function (t) {
            if (t.valid && t.wgs) {
              const key = t.station + "_" + t.nFormatted + "_" + t.eFormatted;
              if (!stationNodes.has(key)) {
                stationNodes.set(key, {
                  key: key,
                  station: t.station || "TARGET",
                  isAt: false,
                  nStr: t.nFormatted,
                  eStr: t.eFormatted,
                  lat: t.wgs.lat,
                  lon: t.wgs.lon,
                  info: t.geodeticInfo
                });
              }
            }

            if (g.from.valid && g.from.wgs && t.valid && t.wgs && t.join) {
              joinFeatures.push({
                id: "join_" + joinFeatures.length,
                fromStn: g.from.station || "---",
                toStn: t.station || "---",
                fromN: g.from.nFormatted,
                fromE: g.from.eFormatted,
                toN: t.nFormatted,
                toE: t.eFormatted,
                fromWgs: g.from.wgs,
                toWgs: t.wgs,
                join: t.join,
                color: t.color
              });
            }
          });
        });
      }

      joinFeatures.forEach(function (jf, idx) {
        const p1 = latLonToScreen(jf.fromWgs.lat, jf.fromWgs.lon);
        const p2 = latLonToScreen(jf.toWgs.lat, jf.toWgs.lon);
        const isSelected = selectedFeature && selectedFeature.id === jf.id;

        svgParts.push(
          '<line x1="' +
            p1.x.toFixed(1) +
            '" y1="' +
            p1.y.toFixed(1) +
            '" x2="' +
            p2.x.toFixed(1) +
            '" y2="' +
            p2.y.toFixed(1) +
            '" stroke="#ffffff" stroke-width="' +
            (isSelected ? "8" : "5.5") +
            '" stroke-linecap="round" opacity="0.9"/>'
        );

        svgParts.push(
          '<line class="map-line-hit" data-join-idx="' +
            idx +
            '" x1="' +
            p1.x.toFixed(1) +
            '" y1="' +
            p1.y.toFixed(1) +
            '" x2="' +
            p2.x.toFixed(1) +
            '" y2="' +
            p2.y.toFixed(1) +
            '" stroke="' +
            jf.color +
            '" stroke-width="' +
            (isSelected ? "4.5" : "3") +
            '" stroke-linecap="round"/>'
        );

        const dx = p2.x - p1.x;
        const dy = p2.y - p1.y;
        const segLen = Math.hypot(dx, dy);
        if (segLen > 16) {
          const mx = p1.x + dx * 0.54;
          const my = p1.y + dy * 0.54;
          const angleDeg = (Math.atan2(dy, dx) * 180) / Math.PI;
          svgParts.push(
            '<polygon class="map-line-hit" data-join-idx="' +
              idx +
              '" points="7,0 -6,-5.5 -3.5,0 -6,5.5" fill="' +
              jf.color +
              '" stroke="#ffffff" stroke-width="1.2" transform="translate(' +
              mx.toFixed(1) +
              "," +
              my.toFixed(1) +
              ") rotate(" +
              angleDeg.toFixed(1) +
              ')"/>'
          );
        }

        if (showLineLabels && segLen > 6) {
          const nx = -dy / segLen;
          const ny = dx / segLen;
          const lx = (p1.x + p2.x) / 2 + nx * 15;
          const ly = (p1.y + p2.y) / 2 + ny * 15;
          const labelText = jf.join.hpBrg + " (" + jf.join.dmsBrg + ") · " + jf.join.distStr + " m";
          const boxW = Math.max(138, labelText.length * 6.3 + 14);
          const boxH = 20;

          svgParts.push(
            '<g class="map-line-hit" data-join-idx="' +
              idx +
              '" transform="translate(' +
              lx.toFixed(1) +
              "," +
              ly.toFixed(1) +
              ')">' +
              '<rect x="' +
              (-boxW / 2).toFixed(1) +
              '" y="' +
              (-boxH / 2).toFixed(1) +
              '" width="' +
              boxW.toFixed(1) +
              '" height="' +
              boxH +
              '" rx="4" fill="rgba(15, 23, 42, 0.86)" stroke="' +
              jf.color +
              '" stroke-width="1.4"/>' +
              '<text x="0" y="4" text-anchor="middle" font-size="10.5" font-weight="700" fill="#f8fafc" font-family="monospace">' +
              escapeHtml(labelText) +
              "</text>" +
              "</g>"
          );
        }
      });

      const stationArr = Array.from(stationNodes.values());
      stationArr.forEach(function (st, sIdx) {
        const p = latLonToScreen(st.lat, st.lon);

        if (st.isAt) {
          svgParts.push(
            '<g class="map-station-node" data-stn-idx="' +
              sIdx +
              '" transform="translate(' +
              p.x.toFixed(1) +
              "," +
              p.y.toFixed(1) +
              ')">' +
              '<polygon points="0,-10 -9,7 9,7" fill="#0f4c5c" stroke="#ffffff" stroke-width="2.2"/>' +
              '<circle cx="0" cy="1" r="2" fill="#ffffff"/>' +
              "</g>"
          );
        } else {
          svgParts.push(
            '<g class="map-station-node" data-stn-idx="' +
              sIdx +
              '" transform="translate(' +
              p.x.toFixed(1) +
              "," +
              p.y.toFixed(1) +
              ')">' +
              '<circle cx="0" cy="0" r="6.5" fill="#1e3a8a" stroke="#ffffff" stroke-width="2.2"/>' +
              '<circle cx="0" cy="0" r="2.2" fill="#7dd3fc"/>' +
              "</g>"
          );
        }

        const prefix = st.isAt ? "@" : "-";
        const titleTxt = prefix + st.station;
        const coordTxt = "N " + st.nStr + "  E " + st.eStr;
        const boxW = showCoords
          ? Math.max(titleTxt.length * 7.2 + 16, coordTxt.length * 6.1 + 16)
          : titleTxt.length * 7.4 + 16;
        const boxH = showCoords ? 32 : 19;

        svgParts.push(
          '<g class="map-station-node" data-stn-idx="' +
            sIdx +
            '" transform="translate(' +
            (p.x + 11).toFixed(1) +
            "," +
            (p.y - boxH / 2 - 4).toFixed(1) +
            ')">' +
            '<rect x="0" y="0" width="' +
            boxW.toFixed(1) +
            '" height="' +
            boxH +
            '" rx="4" fill="rgba(255, 255, 255, 0.94)" stroke="' +
            (st.isAt ? "#0f4c5c" : "#64748b") +
            '" stroke-width="1.3"/>' +
            '<text x="6" y="13" font-size="11" font-weight="700" fill="' +
            (st.isAt ? "#0f4c5c" : "#1e293b") +
            '" font-family="monospace">' +
            escapeHtml(titleTxt) +
            "</text>" +
            (showCoords
              ? '<text x="6" y="26" font-size="9.8" fill="#475569" font-family="monospace">' +
                escapeHtml(coordTxt) +
                "</text>"
              : "") +
            "</g>"
        );
      });

      els.mapVectorSvg.innerHTML = svgParts.join("");
      els.mapVectorSvg.setAttribute("data-map-scale", "1:" + Math.round(getScaleDenominator()));

      els.mapVectorSvg.querySelectorAll("[data-join-idx]").forEach(function (el) {
        el.addEventListener("click", function (ev) {
          ev.stopPropagation();
          const idx = parseInt(el.getAttribute("data-join-idx"), 10);
          const jf = joinFeatures[idx];
          if (jf) selectJoinFeature(jf);
        });
      });

      els.mapVectorSvg.querySelectorAll("[data-stn-idx]").forEach(function (el) {
        el.addEventListener("click", function (ev) {
          ev.stopPropagation();
          const idx = parseInt(el.getAttribute("data-stn-idx"), 10);
          const st = stationArr[idx];
          if (st) selectStationFeature(st);
        });
      });

      els.mapJoinLegend.innerHTML = "";
      joinFeatures.forEach(function (jf) {
        const pill = document.createElement("button");
        pill.type = "button";
        pill.className =
          "legend-join-pill" + (selectedFeature && selectedFeature.id === jf.id ? " active" : "");
        pill.innerHTML =
          '<span class="legend-swatch" style="background:' +
          jf.color +
          '"></span>' +
          "<span><strong>@" +
          escapeHtml(jf.fromStn) +
          " → -" +
          escapeHtml(jf.toStn) +
          "</strong> · Brg " +
          escapeHtml(jf.join.hpBrg) +
          " (" +
          escapeHtml(jf.join.dmsBrg) +
          ") · Dist " +
          escapeHtml(jf.join.distStr) +
          " m</span>";
        pill.addEventListener("click", function () {
          centerLat = (jf.fromWgs.lat + jf.toWgs.lat) / 2;
          centerLon = (jf.fromWgs.lon + jf.toWgs.lon) / 2;
          selectJoinFeature(jf);
        });
        els.mapJoinLegend.appendChild(pill);
      });

      if (allStationsLayer.enabled) {
        const note = document.createElement("span");
        note.className = "legend-station-note";
        const bits = [
          "◧ " +
            allStationsLayer.drawn.toLocaleString() +
            " control station" +
            (allStationsLayer.drawn === 1 ? "" : "s")
        ];

        if (allStationsLayer.drawn < allStationsLayer.visible) {
          bits.push(allStationsLayer.visible.toLocaleString() + " in view");
        }
        if (!allStationsLayer.labels) {
          bits.push("labels from zoom " + MIN_ALL_STATION_LABEL_ZOOM);
          bits.push("scale 1:" + Math.round(allStationsLayer.scale).toLocaleString("en-US"));
        }

        note.textContent = bits.join(" · ");
        els.mapJoinLegend.appendChild(note);
      }
    }

    function selectJoinFeature(jf) {
      selectedFeature = { id: jf.id };
      els.mapInspector.innerHTML =
        '<div class="map-inspector-head">' +
        "<span>@" +
        escapeHtml(jf.fromStn) +
        " → -" +
        escapeHtml(jf.toStn) +
        "</span>" +
        '<button type="button" class="map-inspector-close" id="btnCloseInspector" title="Close">✕</button>' +
        "</div>" +
        '<div class="map-inspector-mono">' +
        "<div><strong>Bearing:</strong>  " +
        escapeHtml(jf.join.hpBrg) +
        " (" +
        escapeHtml(jf.join.dmsBrg) +
        ")</div>" +
        "<div><strong>H.Dist :</strong>  " +
        escapeHtml(jf.join.distStr) +
        " m</div>" +
        "<div><strong>ΔN / ΔE:</strong>  " +
        (jf.join.dN >= 0 ? "+" : "") +
        jf.join.dN.toFixed(3) +
        " m / " +
        (jf.join.dE >= 0 ? "+" : "") +
        jf.join.dE.toFixed(3) +
        " m</div>" +
        "<div><strong>From @ :</strong>  N " +
        escapeHtml(jf.fromN) +
        " · E " +
        escapeHtml(jf.fromE) +
        "</div>" +
        "<div><strong>To   - :</strong>  N " +
        escapeHtml(jf.toN) +
        " · E " +
        escapeHtml(jf.toE) +
        "</div>" +
        "</div>";
      els.mapInspector.classList.remove("hidden");
      const closeBtn = document.getElementById("btnCloseInspector");
      if (closeBtn) {
        closeBtn.addEventListener("click", function () {
          selectedFeature = null;
          els.mapInspector.classList.add("hidden");
          render();
        });
      }
      render();
    }

    function selectStationFeature(st) {
      selectedFeature = { id: st.key };
      const extra = st.info
        ? "<div><strong>SMO Info:</strong> " +
          escapeHtml([st.info.type, st.info.name, st.info.monument, st.info.accuracy].filter(Boolean).join(" · ")) +
          "</div>"
        : "";
      els.mapInspector.innerHTML =
        '<div class="map-inspector-head">' +
        "<span>" +
        (st.isAt ? "Standpoint @" : "Target -") +
        escapeHtml(st.station) +
        "</span>" +
        '<button type="button" class="map-inspector-close" id="btnCloseInspector" title="Close">✕</button>' +
        "</div>" +
        '<div class="map-inspector-mono">' +
        "<div><strong>Northing:</strong> " +
        escapeHtml(st.nStr) +
        " m</div>" +
        "<div><strong>Easting :</strong> " +
        escapeHtml(st.eStr) +
        " m</div>" +
        "<div><strong>WGS84   :</strong> " +
        st.lat.toFixed(6) +
        "°N, " +
        st.lon.toFixed(6) +
        "°E</div>" +
        extra +
        "</div>";
      els.mapInspector.classList.remove("hidden");
      const closeBtn = document.getElementById("btnCloseInspector");
      if (closeBtn) {
        closeBtn.addEventListener("click", function () {
          selectedFeature = null;
          els.mapInspector.classList.add("hidden");
          render();
        });
      }
      render();
    }

    function render() {
      closeStationPicker();
      const vp = getViewportSize();
      renderTiles(vp);
      renderVectorsAndLegend(vp);
      updateScaleBar();
    }

    function setZoomAtScreenPoint(newZoom, sx, sy) {
      const maxZ = MAX_ZOOM;
      const clamped = Math.max(MIN_ZOOM, Math.min(maxZ, Math.round(newZoom)));
      if (clamped === zoom) return;
      const anchor = screenToLatLon(sx, sy);
      zoom = clamped;
      const vp = getViewportSize();
      const targetWx = lonToWorldX(anchor.lon, zoom);
      const targetWy = latToWorldY(anchor.lat, zoom);
      const newCx = targetWx - (sx - vp.w / 2);
      const newCy = targetWy - (sy - vp.h / 2);
      centerLon = worldXToLon(newCx, zoom);
      centerLat = worldYToLat(newCy, zoom);
      render();
    }

    function initInteractions() {
      let isDragging = false;
      let dragMoved = false;
      let startX = 0;
      let startY = 0;
      let startCx = 0;
      let startCy = 0;

      els.mapViewport.addEventListener("mousedown", function (ev) {
        if (ev.button !== 0) return;
        if (ev.target.closest && ev.target.closest(".map-zoom-controls, .map-inspector, .map-station-picker")) return;
        isDragging = true;
        dragMoved = false;
        startX = ev.clientX;
        startY = ev.clientY;
        startCx = lonToWorldX(centerLon, zoom);
        startCy = latToWorldY(centerLat, zoom);
        els.mapViewport.classList.add("dragging");
      });

      window.addEventListener("mousemove", function (ev) {
        const rect = els.mapViewport.getBoundingClientRect
          ? els.mapViewport.getBoundingClientRect()
          : null;
        if (rect && ev.clientX >= rect.left && ev.clientX <= rect.right && ev.clientY >= rect.top && ev.clientY <= rect.bottom) {
          const ll = screenToLatLon(ev.clientX - rect.left, ev.clientY - rect.top);
          const hk = HK80_PROJ.wgs84ToHk80Approx(ll.lat, ll.lon);
          els.mapCursorReadout.textContent =
            "Approx HK1980: N " + Math.round(hk.n) + " · E " + Math.round(hk.e) + "  (Zoom " + zoom + ")";
        }

        if (!isDragging) return;
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;
        if (Math.abs(dx) > 4 || Math.abs(dy) > 4) dragMoved = true;
        centerLon = worldXToLon(startCx - dx, zoom);
        centerLat = worldYToLat(startCy - dy, zoom);
        render();
      });

      window.addEventListener("mouseup", function () {
        if (isDragging) {
          isDragging = false;
          els.mapViewport.classList.remove("dragging");
        }
      });

      els.mapViewport.addEventListener(
        "wheel",
        function (ev) {
          ev.preventDefault();
          const rect = els.mapViewport.getBoundingClientRect();
          const sx = ev.clientX - rect.left;
          const sy = ev.clientY - rect.top;
          setZoomAtScreenPoint(zoom + (ev.deltaY < 0 ? 1 : -1), sx, sy);
        },
        { passive: false }
      );

      let touchState = null;
      els.mapViewport.addEventListener(
        "touchstart",
        function (ev) {
          if (ev.target.closest && ev.target.closest(".map-zoom-controls, .map-inspector, .map-station-picker")) return;
          if (ev.touches.length === 1) {
            touchState = {
              mode: "pan",
              x: ev.touches[0].clientX,
              y: ev.touches[0].clientY,
              cx: lonToWorldX(centerLon, zoom),
              cy: latToWorldY(centerLat, zoom)
            };
          } else if (ev.touches.length === 2) {
            const d = Math.hypot(
              ev.touches[0].clientX - ev.touches[1].clientX,
              ev.touches[0].clientY - ev.touches[1].clientY
            );
            touchState = { mode: "pinch", startDist: d, startZoom: zoom };
          }
        },
        { passive: true }
      );

      els.mapViewport.addEventListener(
        "touchmove",
        function (ev) {
          if (!touchState) return;
          ev.preventDefault();
          if (touchState.mode === "pan" && ev.touches.length === 1) {
            const dx = ev.touches[0].clientX - touchState.x;
            const dy = ev.touches[0].clientY - touchState.y;
            if (Math.abs(dx) > 6 || Math.abs(dy) > 6) dragMoved = true;
            centerLon = worldXToLon(touchState.cx - dx, zoom);
            centerLat = worldYToLat(touchState.cy - dy, zoom);
            render();
          } else if (touchState.mode === "pinch" && ev.touches.length === 2) {
            dragMoved = true;
            const d = Math.hypot(
              ev.touches[0].clientX - ev.touches[1].clientX,
              ev.touches[0].clientY - ev.touches[1].clientY
            );
            if (touchState.startDist > 10) {
              const ratio = d / touchState.startDist;
              const zDelta = Math.round(Math.log2(ratio));
              const vp = getViewportSize();
              setZoomAtScreenPoint(touchState.startZoom + zDelta, vp.w / 2, vp.h / 2);
            }
          }
        },
        { passive: false }
      );

      els.mapViewport.addEventListener("touchend", function () {
        touchState = null;
      });

      els.btnZoomIn.addEventListener("click", function () {
        const vp = getViewportSize();
        setZoomAtScreenPoint(zoom + 1, vp.w / 2, vp.h / 2);
      });
      els.btnZoomOut.addEventListener("click", function () {
        const vp = getViewportSize();
        setZoomAtScreenPoint(zoom - 1, vp.w / 2, vp.h / 2);
      });
      els.btnMapFit.addEventListener("click", function () {
        fitToModel();
      });

      if (els.btnMapSavePng) {
        els.btnMapSavePng.addEventListener("click", exportPng);
      }

      // Clicking an all-control-points marker opens the From/To picker
      els.mapVectorSvg.addEventListener("click", function (ev) {
        if (dragMoved) return;
        const node = ev.target && ev.target.closest ? ev.target.closest("[data-stn-no]") : null;
        if (!node) return;
        ev.stopPropagation();
        openStationPicker(node.getAttribute("data-stn-no"), ev.clientX, ev.clientY);
      });

      document.querySelectorAll("[data-basemap]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          basemap = btn.getAttribute("data-basemap");
          document.querySelectorAll("[data-basemap]").forEach(function (b) {
            b.classList.toggle("active", b === btn);
          });
          render();
        });
      });

      els.chkMapLineLabels.addEventListener("change", render);
      els.chkMapCoords.addEventListener("change", render);
      if (els.chkShowAllStations) {
        els.chkShowAllStations.addEventListener("change", render);
      }

      window.addEventListener("resize", function () {
        render();
      });
    }

    return {
      init: initInteractions,
      setModel: function (model, forceFit) {
        currentModel = model;
        const pts = collectValidPoints(model);
        if (pts.length > 0 && (forceFit || !hasFittedOnce)) {
          hasFittedOnce = true;
          fitToModel();
        } else {
          render();
        }
      },
      fitToModel: fitToModel,
      render: render,
      exportPng: exportPng
    };
  })();

  // =========================================================================
  // Downloads, Clipboard & Event Listeners
  // =========================================================================

  function downloadFile(content, filename, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () {
      URL.revokeObjectURL(url);
    }, 1000);
  }

  function exportCsv() {
    const model = buildComputedModel();
    const rows = [
      [
        "Group",
        "From_Station",
        "From_Northing",
        "From_Easting",
        "To_Station",
        "To_Northing",
        "To_Easting",
        "H_Distance_m",
        "Bearing_HP",
        "Bearing_DMS",
        "dN_m",
        "dE_m",
        "Remarks"
      ]
    ];
    model.groups.forEach(function (g, idx) {
      g.targets.forEach(function (t) {
        const j = t.join;
        rows.push([
          idx + 1,
          g.from.station,
          g.from.nFormatted,
          g.from.eFormatted,
          t.station,
          t.nFormatted,
          t.eFormatted,
          j ? j.distStr : "",
          j ? j.hpBrg : "",
          j ? j.dmsBrg : "",
          j ? j.dN.toFixed(3) : "",
          j ? j.dE.toFixed(3) : "",
          t.remark
        ]);
      });
    });

    const csvContent = rows
      .map(function (r) {
        return r
          .map(function (cell) {
            const s = String(cell == null ? "" : cell);
            return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
          })
          .join(",");
      })
      .join("\r\n");

    const fn = getSuggestedBaseFilename() + ".csv";
    downloadFile(csvContent, fn, "text/csv;charset=utf-8");
    showToast("Downloaded " + fn);
  }

  function bindEvents() {
    if (els.btnSyncApi) {
      els.btnSyncApi.addEventListener("click", function () {
        syncLiveCsdiGeodeticApi(true);
      });
    }

    // Automatically re-sync live CSDI API if device regains internet connectivity
    window.addEventListener("online", function () {
      syncLiveCsdiGeodeticApi(true);
      mapController.render();
    });

    document.querySelectorAll('input[name="templateType"]').forEach(function (radio) {
      radio.addEventListener("change", function () {
        if (radio.checked) {
          state.template = radio.value;
          syncMetaInputsFromState();
          renderGroupsEditor();
          updateOutputs(false);
        }
      });
    });

    [
      els.t1CompFolder,
      els.t1JobNo,
      els.t1SurveyedBy,
      els.t1CheckedBy,
      els.t1Date,
      els.t1CheckDate,
      els.t1Timestamp,
      els.t1Page,
      els.t2Unit,
      els.t2JobDir,
      els.t2RunDate,
      els.t2Page
    ].forEach(function (inp) {
      inp.addEventListener("input", function () {
        updateOutputs(false);
      });
    });

    els.btnT1Today.addEventListener("click", function () {
      els.t1Date.value = formatDateSurveySection(new Date());
      updateOutputs(false);
    });
    els.btnT1Now.addEventListener("click", function () {
      els.t1Timestamp.value = formatTimestampSurveySection(new Date());
      updateOutputs(false);
    });
    els.btnT2Today.addEventListener("click", function () {
      els.t2RunDate.value = formatDateSlash(new Date());
      updateOutputs(false);
    });

    els.btnClearMeta.addEventListener("click", function () {
      state.meta1 = makeBlankMeta1();
      state.meta2 = makeBlankMeta2();
      syncMetaInputsFromState();
      updateOutputs(false);
      showToast("Cleared all metadata fields");
    });

    els.btnLoadSample1.addEventListener("click", function () {
      state.template = "survey_section";
      state.groups = getSample1Groups();
      syncMetaInputsFromState();
      renderGroupsEditor();
      updateOutputs(true);
      showToast("Loaded Sample 1 stations");
    });

    els.btnLoadSample2.addEventListener("click", function () {
      state.template = "basic_survey";
      state.groups = getSample2Groups();
      syncMetaInputsFromState();
      renderGroupsEditor();
      updateOutputs(true);
      showToast("Loaded Sample 2 stations");
    });

    els.btnClearAll.addEventListener("click", function () {
      state.groups = [
        {
          uid: nextUid(),
          from: makeEmptyPoint("geodetic"),
          targets: [makeEmptyPoint("geodetic")]
        }
      ];
      els.mapInspector.classList.add("hidden");
      renderGroupsEditor();
      updateOutputs(false);
      showToast("Reset station inputs");
    });

    els.btnAddGroup.addEventListener("click", function () {
      state.groups.push({
        uid: nextUid(),
        from: makeEmptyPoint("geodetic"),
        targets: [makeEmptyPoint("geodetic")]
      });
      renderGroupsEditor();
      updateOutputs(false);
    });

    els.btnComputeNow.addEventListener("click", function () {
      updateOutputs(true);
      els.mapSection.scrollIntoView({ behavior: "smooth", block: "nearest" });
      showToast("Computed joins & fitted map view");
    });

    els.chkShowExtraDetails.addEventListener("change", function () {
      updateOutputs(false);
    });

    const tabButtons = document.querySelectorAll(".tab-btn");
    const panes = {
      table: document.getElementById("paneTable"),
      txt: document.getElementById("paneTxt")
    };

    tabButtons.forEach(function (btn) {
      btn.addEventListener("click", function () {
        const target = btn.getAttribute("data-tab");
        tabButtons.forEach(function (b) {
          const active = b === btn;
          b.classList.toggle("active", active);
          b.setAttribute("aria-selected", active ? "true" : "false");
        });
        Object.keys(panes).forEach(function (k) {
          panes[k].classList.toggle("hidden", k !== target);
          panes[k].classList.toggle("active", k === target);
        });
      });
    });

    els.btnPaperTheme.addEventListener("click", function () {
      els.txtPreviewWrap.classList.add("paper-theme");
      els.txtPreviewWrap.classList.remove("terminal-theme");
      els.btnPaperTheme.classList.add("active");
      els.btnTerminalTheme.classList.remove("active");
    });
    els.btnTerminalTheme.addEventListener("click", function () {
      els.txtPreviewWrap.classList.remove("paper-theme");
      els.txtPreviewWrap.classList.add("terminal-theme");
      els.btnTerminalTheme.classList.add("active");
      els.btnPaperTheme.classList.remove("active");
    });

    els.btnCopyTxt.addEventListener("click", function () {
      const text = els.txtOutputPre.textContent || "";
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(
          function () {
            showToast("Copied official .txt output to clipboard");
          },
          function () {
            fallbackCopy(text);
          }
        );
      } else {
        fallbackCopy(text);
      }
    });

    function fallbackCopy(text) {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand("copy");
        showToast("Copied official .txt output to clipboard");
      } catch (_) {
        showToast("Press Ctrl+C / Cmd+C in the .txt tab to copy");
      }
      document.body.removeChild(ta);
    }

    els.btnDownloadTxt.addEventListener("click", function () {
      const fn = getSuggestedBaseFilename() + ".txt";
      downloadFile(els.txtOutputPre.textContent || "", fn, "text/plain;charset=utf-8");
      showToast("Downloaded " + fn);
    });

    els.btnDownloadCsv.addEventListener("click", exportCsv);

    if (els.selMapSize) {
      els.selMapSize.addEventListener("change", function () {
        applyMapSize(els.selMapSize.value, true);
        mapController.render();
      });
    }

    els.btnPrint.addEventListener("click", function () {
      window.print();
    });
  }

  // Initialize App & Immediately Connect to Live HKSAR CSDI / SMO APIs
  applyMapSize(loadSavedMapSize(), false);
  mapController.init();
  syncMetaInputsFromState();
  renderGroupsEditor();
  bindEvents();
  updateOutputs(true);
  syncLiveCsdiGeodeticApi(false);
})();
