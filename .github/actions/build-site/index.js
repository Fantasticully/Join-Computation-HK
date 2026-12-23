/**
 * HK1980 Join Computation — GitHub Action (JavaScript action, Node.js 24)
 *
 * Validates the static website sources and assembles a deployable bundle
 * (GitHub Pages artifact) without any npm dependencies.
 *
 * Declared in /action.yml:
 *   runs.using: node24
 *   runs.main:  .github/actions/build-site/index.js
 *
 * Inputs : source-dir, output-dir, include-standalone, mode
 * Outputs: site-path, file-count, station-count, build-stamp
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const REQUIRED_FILES = ["index.html", "styles.css", "app.js", "stations.js"];
const OPTIONAL_FILES = ["LICENSE", "README.md"];
const STANDALONE_FILE = "standalone.html";
const STATION_TYPES = ["TRIG", "TRAV", "SATREF", "BM"];
const DOCUMENTED_STATION_TOTAL = 6329;
const MIN_EXPECTED_STATIONS = 1000;
const APP_SCRIPT_BANNER = "HK1980 Join Computation — Application Logic (v3)";

const problems = [];
const warnings = [];

function fail(message) {
  problems.push(message);
}

function warn(message) {
  warnings.push(message);
}

/**
 * Reads an action input. The runner exports inputs as INPUT_<NAME> with the
 * name upper-cased; kebab-case names keep their dash, so both the dashed and
 * the underscore spelling are checked for robustness.
 */
function getInput(name, fallback) {
  const keys = [
    "INPUT_" + name.toUpperCase().replace(/ /g, "_"),
    "INPUT_" + name.toUpperCase().replace(/[ -]/g, "_")
  ];
  for (let i = 0; i < keys.length; i++) {
    const value = process.env[keys[i]];
    if (value !== undefined && String(value).trim() !== "") {
      return String(value).trim();
    }
  }
  return fallback;
}

function asBoolean(value, fallback) {
  if (value === undefined || value === null) return fallback;
  const text = String(value).trim().toLowerCase();
  if (text === "1" || text === "true" || text === "yes" || text === "on") return true;
  if (text === "0" || text === "false" || text === "no" || text === "off") return false;
  return fallback;
}

function setOutput(name, value) {
  const file = process.env.GITHUB_OUTPUT;
  if (!file) return;
  const safe = String(value).replace(/\r?\n/g, " ");
  fs.appendFileSync(file, name + "=" + safe + "\n", "utf8");
}

function writeSummary(markdown) {
  const file = process.env.GITHUB_STEP_SUMMARY;
  if (!file) return;
  fs.appendFileSync(file, markdown + "\n", "utf8");
}

function readTextFile(filePath, label) {
  try {
    const text = fs.readFileSync(filePath, "utf8");
    if (!text.trim()) {
      fail(label + " is empty (" + filePath + ")");
      return null;
    }
    return text;
  } catch (err) {
    fail("Cannot read " + label + " (" + filePath + "): " + err.message);
    return null;
  }
}

/**
 * Parses JavaScript with the runtime's own parser. The source is never
 * executed — the Function constructor only compiles it.
 */
function assertParsesJavaScript(source, label) {
  try {
    // eslint-disable-next-line no-new-func
    new Function(source);
    return true;
  } catch (err) {
    fail(label + " contains a JavaScript syntax error: " + err.message);
    return false;
  }
}

function countStations(source) {
  const counts = {};
  STATION_TYPES.forEach(function (type) {
    counts[type] = 0;
  });

  const pattern = /\["([^"]+)","(-?\d+(?:\.\d+)?)","(-?\d+(?:\.\d+)?)","([A-Z]+)"/g;
  let match = null;
  let total = 0;

  while ((match = pattern.exec(source)) !== null) {
    const type = match[4];
    if (!Object.prototype.hasOwnProperty.call(counts, type)) {
      counts[type] = 0;
    }
    counts[type] += 1;
    total += 1;
  }

  return { counts: counts, total: total };
}

function checkIndexReferences(indexHtml) {
  ["styles.css", "app.js", "stations.js"].forEach(function (asset) {
    if (!indexHtml.includes(asset)) {
      fail("index.html does not reference " + asset);
    }
  });
}

function checkStandalone(standaloneHtml) {
  const scriptCount = (standaloneHtml.match(/<script\b/gi) || []).length;
  const styleCount = (standaloneHtml.match(/<style\b/gi) || []).length;

  if (!standaloneHtml.includes("window.HK_GEODETIC_STATIONS")) {
    fail("standalone.html does not inline the window.HK_GEODETIC_STATIONS dataset");
  }
  if (scriptCount < 2) {
    fail("standalone.html should contain at least two <script> blocks (found " + scriptCount + ")");
  }
  if (styleCount < 1) {
    fail("standalone.html should contain an inline <style> block");
  }
  if (!standaloneHtml.includes(APP_SCRIPT_BANNER)) {
    warn("standalone.html does not contain the expected app.js banner; it may be out of date");
  }
}

function checkStationData(stationsSource) {
  const info = countStations(stationsSource);

  STATION_TYPES.forEach(function (type) {
    if (!info.counts[type]) {
      fail("stations.js contains no " + type + " stations");
    }
  });

  if (info.total < MIN_EXPECTED_STATIONS) {
    fail(
      "stations.js only contains " + info.total + " stations; expected at least " + MIN_EXPECTED_STATIONS
    );
  } else if (info.total !== DOCUMENTED_STATION_TOTAL) {
    warn(
      "stations.js contains " +
        info.total +
        " stations (README documents " +
        DOCUMENTED_STATION_TOTAL +
        ") — update the documentation if the embedded dataset was refreshed"
    );
  }

  return info;
}

function resolvePaths() {
  const sourceDir = path.resolve(process.cwd(), getInput("source-dir", "."));
  const outputDir = path.resolve(process.cwd(), getInput("output-dir", "dist"));

  if (!fs.existsSync(sourceDir) || !fs.statSync(sourceDir).isDirectory()) {
    fail("source-dir does not exist or is not a folder: " + sourceDir);
    return { sourceDir: sourceDir, outputDir: outputDir };
  }
  if (outputDir === path.parse(outputDir).root) {
    fail("output-dir cannot be a filesystem root: " + outputDir);
  }

  // Refuse to empty a folder that contains (or is) the source folder.
  const relativeSource = path.relative(outputDir, sourceDir);
  if (
    relativeSource === "" ||
    (!relativeSource.startsWith("..") && !path.isAbsolute(relativeSource))
  ) {
    fail(
      "output-dir (" + outputDir + ") contains source-dir (" + sourceDir + "); choose a separate output folder"
    );
  }

  return { sourceDir: sourceDir, outputDir: outputDir };
}

function emptyDirectory(dir) {
  fs.mkdirSync(dir, { recursive: true });
  fs.readdirSync(dir).forEach(function (entry) {
    fs.rmSync(path.join(dir, entry), { recursive: true, force: true });
  });
}

function buildBundle(sourceDir, outputDir, includeStandalone, stationInfo, stamp) {
  emptyDirectory(outputDir);

  const filesToCopy = REQUIRED_FILES.slice();
  OPTIONAL_FILES.forEach(function (file) {
    if (fs.existsSync(path.join(sourceDir, file))) {
      filesToCopy.push(file);
    } else {
      warn("Optional file not found and skipped: " + file);
    }
  });
  if (includeStandalone) {
    filesToCopy.push(STANDALONE_FILE);
  }

  const copied = [];
  filesToCopy.forEach(function (file) {
    const from = path.join(sourceDir, file);
    if (!fs.existsSync(from)) return; // missing required files were already reported
    fs.copyFileSync(from, path.join(outputDir, file));
    copied.push(file);
  });

  const manifest = {
    project: "HK1980 Join Computation",
    generatedAt: stamp,
    repository: process.env.GITHUB_REPOSITORY || "",
    commit: process.env.GITHUB_SHA || "",
    ref: process.env.GITHUB_REF_NAME || process.env.GITHUB_REF || "",
    runId: process.env.GITHUB_RUN_ID || "",
    stationCounts: stationInfo.counts,
    totalStations: stationInfo.total,
    files: copied.map(function (file) {
      const absolute = path.join(outputDir, file);
      const bytes = fs.readFileSync(absolute);
      return {
        path: file,
        bytes: bytes.length,
        sha256: crypto.createHash("sha256").update(bytes).digest("hex")
      };
    })
  };

  fs.writeFileSync(
    path.join(outputDir, "build-info.json"),
    JSON.stringify(manifest, null, 2) + "\n",
    "utf8"
  );

  return copied;
}

function reportAndExit() {
  warnings.forEach(function (warning) {
    console.log("::warning::" + warning);
  });

  if (problems.length > 0) {
    problems.forEach(function (problem) {
      console.log("::error::" + problem);
    });
    writeSummary(
      "### ❌ HK1980 Join Computation — site validation failed\n\n" +
        problems
          .map(function (problem) {
            return "- " + problem;
          })
          .join("\n")
    );
    process.exitCode = 1;
    return false;
  }

  return true;
}

function main() {
  const mode = getInput("mode", "build").toLowerCase();
  if (mode !== "build" && mode !== "validate") {
    fail("mode must be 'build' or 'validate' (received '" + mode + "')");
    reportAndExit();
    return;
  }

  const includeStandalone = asBoolean(getInput("include-standalone", "true"), true);
  const paths = resolvePaths();
  if (problems.length > 0) {
    reportAndExit();
    return;
  }

  const sourceDir = paths.sourceDir;
  const outputDir = paths.outputDir;

  const indexHtml = readTextFile(path.join(sourceDir, "index.html"), "index.html");
  const stylesCss = readTextFile(path.join(sourceDir, "styles.css"), "styles.css");
  const appSource = readTextFile(path.join(sourceDir, "app.js"), "app.js");
  const stationsSource = readTextFile(path.join(sourceDir, "stations.js"), "stations.js");

  if (indexHtml) checkIndexReferences(indexHtml);
  if (stylesCss && stylesCss.indexOf(".map-viewport") === -1) {
    warn("styles.css does not contain the expected .map-viewport rule");
  }
  if (appSource) assertParsesJavaScript(appSource, "app.js");
  if (stationsSource) {
    assertParsesJavaScript(stationsSource, "stations.js");
    if (!stationsSource.includes("window.HK_GEODETIC_STATIONS")) {
      fail("stations.js does not define window.HK_GEODETIC_STATIONS");
    }
  }

  const stationInfo = stationsSource
    ? checkStationData(stationsSource)
    : { counts: {}, total: 0 };

  if (includeStandalone) {
    const standaloneHtml = readTextFile(path.join(sourceDir, STANDALONE_FILE), STANDALONE_FILE);
    if (standaloneHtml) checkStandalone(standaloneHtml);
  }

  if (problems.length > 0) {
    reportAndExit();
    return;
  }

  const stamp = new Date().toISOString();
  let copied = [];

  if (mode === "build") {
    copied = buildBundle(sourceDir, outputDir, includeStandalone, stationInfo, stamp);
  }

  setOutput("site-path", outputDir);
  setOutput("file-count", String(copied.length));
  setOutput("station-count", String(stationInfo.total));
  setOutput("build-stamp", stamp);

  const countsLine = STATION_TYPES.map(function (type) {
    return type + " " + (stationInfo.counts[type] || 0).toLocaleString("en-US");
  }).join(" · ");

  writeSummary(
    [
      "### " + (mode === "build" ? "📦" : "✅") + " HK1980 Join Computation — " + mode,
      "",
      "| Metric | Value |",
      "| --- | --- |",
      "| Mode | `" + mode + "` |",
      "| Source folder | `" + sourceDir + "` |",
      "| Output folder | `" + (mode === "build" ? outputDir : "(not written)") + "` |",
      "| Files in bundle | " + (mode === "build" ? copied.length : "n/a") + " |",
      "| Stations | " + stationInfo.total.toLocaleString("en-US") + " |",
      "| Breakdown | " + countsLine + " |",
      "| Build stamp | " + stamp + " |"
    ].join("\n")
  );

  console.log("HK1980 Join Computation action completed (mode: " + mode + ")");
  console.log("Source: " + sourceDir);
  if (mode === "build") {
    console.log("Bundle: " + outputDir + " (" + copied.length + " files)");
  }
  console.log("Stations: " + stationInfo.total.toLocaleString("en-US") + " (" + countsLine + ")");
  reportAndExit();
}

try {
  main();
} catch (err) {
  console.log("::error::Unexpected failure: " + (err && err.stack ? err.stack : err));
  process.exitCode = 1;
}
