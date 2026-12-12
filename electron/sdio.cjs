/**
 * @fileoverview Snappy Driver Installer Origin (SDIO) integration engine.
 *
 * PatchBay uses SDIO's open DriverPack index catalog to complement Windows Update
 * Agent (WUA) and Microsoft Update Catalog with newer OEM, chipset, audio, and
 * GPU driver packages.
 *
 * Key architectural guarantees:
 *   1. **HTTPS WebSeed First**: Parses `SDIO_Update.torrent` (bencode) strictly
 *      as a manifest of file paths, expected byte sizes, and HTTPS `url-list`
 *      WebSeed mirrors — avoiding BitTorrent P2P traffic on restricted networks.
 *   2. **Archive Header & Length Integrity**: Validates ZIP (`PK`) and 7-Zip
 *      (`37 7A BC AF 27 1C`) magic bytes plus exact manifest lengths before
 *      extracting or installing any downloaded artifact.
 *   3. **Targeted Index Parsing**: During scans, `runSdioExpertScan` builds a
 *      lookup set of the host's actual HWIDs before reading exported human-readable
 *      `.txt` DriverPack indexes so unrelated hardware rows are skipped immediately.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const { execFile, spawn } = require('child_process');
const {
  BROWSER_UA,
  getElectronNetFetch,
  formatNetworkError,
  collectFilesRecursive,
  verifyZipFileHeader,
  verify7zFileHeader,
  compareVersions,
  normalizeHwKey,
  baseHwKey,
  formatDriverDateIso,
} = require('./utils.cjs');

const OFFICIAL_SDIO_PAGE = 'https://www.glenn.delahoy.com/snappy-driver-installer-origin/';
const FALLBACK_SDIO_ZIP = 'https://www.glenn.delahoy.com/downloads/sdio/SDIO_2.0.8.891.zip';
const TORRENT_MANIFEST_URL = 'https://www.glenn.delahoy.com/downloads/sdio/SDIO_Update.torrent';
const DEFAULT_WEBSEED_BASE = 'https://www.glenn.delahoy.com/downloads/sdio/webseed/';

// Pre-compiled regular expressions for high-throughput SDIO index & devicelist parsing.
const RE_STAR_INF_HEADER = /^\*\*(.+\.inf)\s*$/i;
const RE_BYTES_INF_HEADER = /^(.+?\.inf)\s+\(\d+\s+bytes\)$/i;
const RE_BRACKET_INF_HEADER = /^(?:!!!)?\[([^\]]+\.inf)\]$/i;
const RE_DRIVER_VER = /^driverver(?:\s*=\s*|\s+)(.+)$/i;
const RE_PROVIDER = /^provider(?:\s*=\s*|\s+)(.+)$/i;
const RE_CLASS = /^class(?:\s*=\s*|\s+)(.+)$/i;
const RE_CATALOG_FILE = /^catalogfile(?:\.ntamd64|\.ntx86|\.nt)?(?:\s*=\s*|\s+)(.+)$/i;
const RE_DISPLAY_NAME = /^driverpackagedisplayname(?:\s*=\s*|\s+)(.+)$/i;
const RE_HWID_TOKEN = /\b((?:PCI|USB|HDAUDIO|ACPI|BTH(?:HF|LE|MODEM|MS)?|HID|SCSI|IDE|UMB)\\[A-Z0-9_&\\-]{4,})/i;
const RE_DRV_FIELD_START = /^(?:Name|Provider|Date|Version|HWID|inf|Score|Signat):/i;
const RE_KEY_VALUE = /^\s*([A-Za-z0-9_]+):?\s+(.*)$/;

// ---------------------------------------------------------------------------
// Bencode Parser & Resilient Download Stack
// ---------------------------------------------------------------------------

/**
 * Decodes a BitTorrent bencode binary buffer (integers, byte strings, lists,
 * and dictionaries). Used exclusively to read `SDIO_Update.torrent` metadata
 * (`url-list`, `info.name`, and `info.files` byte lengths) for HTTPS WebSeed
 * downloads.
 *
 * @param {Buffer} buf
 * @returns {unknown}
 */
function decodeBencode(buf) {
  let idx = 0;

  function parse() {
    if (idx >= buf.length) throw new Error('Unexpected end of torrent metadata');
    const ch = String.fromCharCode(buf[idx]);

    if (ch === 'i') {
      idx++;
      const end = buf.indexOf('e', idx);
      if (end === -1) throw new Error('Malformed bencode integer');
      const val = Number(buf.slice(idx, end).toString('ascii'));
      idx = end + 1;
      return val;
    }

    if (ch === 'l') {
      idx++;
      const list = [];
      while (idx < buf.length && buf[idx] !== 101 /* 'e' */) {
        list.push(parse());
      }
      idx++;
      return list;
    }

    if (ch === 'd') {
      idx++;
      const obj = {};
      while (idx < buf.length && buf[idx] !== 101 /* 'e' */) {
        const keyBuf = parse();
        const key = Buffer.isBuffer(keyBuf) ? keyBuf.toString('utf8') : String(keyBuf);
        obj[key] = parse();
      }
      idx++;
      return obj;
    }

    const colon = buf.indexOf(':', idx);
    if (colon === -1) throw new Error('Malformed bencode byte string');
    const len = Number(buf.slice(idx, colon).toString('ascii'));
    idx = colon + 1;
    const out = buf.slice(idx, idx + len);
    idx += len;
    return out;
  }

  return parse();
}

/**
 * Fetches a remote URL into an in-memory Buffer using a 3-tier fallback chain:
 *   1. Electron `net.fetch` (inherits Windows proxy/cert store)
 *   2. Node `globalThis.fetch`
 *   3. Windows native `curl.exe` / PowerShell `Invoke-WebRequest`
 *
 * @param {string} url
 * @param {number} [timeoutMs=15000]
 * @returns {Promise<Buffer>}
 */
async function fetchBufferResilient(url, timeoutMs = 15000) {
  const candidates = [];
  const netFetch = getElectronNetFetch();
  if (netFetch) candidates.push(netFetch);
  if (typeof globalThis.fetch === 'function') candidates.push(globalThis.fetch);

  let lastErr = null;
  for (const fn of candidates) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fn(url, {
        headers: { 'User-Agent': BROWSER_UA },
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`);
      return Buffer.from(await res.arrayBuffer());
    } catch (err) {
      lastErr = err;
    } finally {
      clearTimeout(timer);
    }
  }

  if (process.platform === 'win32') {
    const tmp = path.join(os.tmpdir(), `patchbay-dl-${Date.now()}-${Math.random().toString(16).slice(2)}.bin`);
    try {
      await downloadViaWindowsNative(url, tmp);
      if (fs.existsSync(tmp)) {
        return fs.readFileSync(tmp);
      }
    } finally {
      try {
        fs.rmSync(tmp, { force: true });
      } catch {
        // Ignore temp file cleanup failure.
      }
    }
  }

  throw new Error(formatNetworkError(lastErr));
}

/** Fetches a UTF-8 text document via {@link fetchBufferResilient}. */
async function fetchTextResilient(url, timeoutMs = 10000) {
  const buf = await fetchBufferResilient(url, timeoutMs);
  return buf.toString('utf8');
}

/**
 * Streams a remote URL to `destPath` using the provided `fetch`-compatible function.
 *
 * @param {typeof fetch} fetchFn
 * @param {string} url
 * @param {string} destPath
 * @param {number} [timeoutMs=180000]
 */
async function downloadViaFetch(fetchFn, url, destPath, timeoutMs = 180000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchFn(url, {
      headers: { 'User-Agent': BROWSER_UA },
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} from ${url}`);
    }
    if (res.body && typeof Readable.fromWeb === 'function') {
      await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(destPath));
    } else {
      const buf = Buffer.from(await res.arrayBuffer());
      fs.writeFileSync(destPath, buf);
    }
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fallback downloader on Windows using built-in `curl.exe` (with `--ssl-no-revoke`
 * for corporate TLS proxies) and PowerShell `Invoke-WebRequest` as a last resort.
 *
 * @param {string} url
 * @param {string} destPath
 */
async function downloadViaWindowsNative(url, destPath) {
  let curlErr = null;
  try {
    await new Promise((resolve, reject) => {
      execFile(
        'curl.exe',
        ['-fsSL', '--retry', '2', '--connect-timeout', '15', '--ssl-no-revoke', '-A', BROWSER_UA, '-o', destPath, url],
        { windowsHide: true },
        (err, _out, stderr) => {
          if (err) reject(new Error((stderr || err.message || '').trim()));
          else resolve();
        }
      );
    });
    if (fs.existsSync(destPath) && fs.statSync(destPath).size > 0) return;
  } catch (err) {
    curlErr = err;
    try {
      fs.rmSync(destPath, { force: true });
    } catch {
      // Ignore cleanup failure.
    }
  }

  const safeUrl = url.replace(/'/g, "''");
  const safeDest = destPath.replace(/'/g, "''");
  await new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      [
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-Command',
        `[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12; Invoke-WebRequest -Uri '${safeUrl}' -OutFile '${safeDest}' -UseBasicParsing -TimeoutSec 180 -UserAgent '${BROWSER_UA}'`,
      ],
      { windowsHide: true },
      (err, _out, stderr) => {
        if (err) {
          const psMsg = (stderr || err.message || '').trim();
          reject(new Error(curlErr ? `${curlErr.message}; ${psMsg}` : psMsg));
        } else {
          resolve();
        }
      }
    );
  });
}

/**
 * Downloads a file from a prioritized list of candidate URLs across all available
 * HTTP stacks, validating the resulting file via `validatorFn` (magic header / size)
 * before accepting it.
 *
 * @param {string[]} candidateUrls
 * @param {string} destPath
 * @param {(filePath: string) => boolean} [validatorFn]
 * @param {(message: string) => void} [logFn]
 * @returns {Promise<string>} The URL that succeeded.
 */
async function downloadFileResilient(candidateUrls, destPath, validatorFn, logFn) {
  const errors = [];
  const netFetch = getElectronNetFetch();
  const validate = validatorFn || (() => fs.existsSync(destPath) && fs.statSync(destPath).size > 0);

  const strategies = [];
  if (netFetch) {
    strategies.push({
      label: 'net.fetch',
      startMsg: (u) => `Fetching via Windows Chromium network stack (${u})...`,
      failLabel: 'Electron net.fetch',
      run: (u) => downloadViaFetch(netFetch, u, destPath),
    });
  }
  if (typeof globalThis.fetch === 'function') {
    strategies.push({
      label: 'fetch',
      startMsg: (u) => `Retrying via Node fetch (${u})...`,
      failLabel: 'Node fetch',
      run: (u) => downloadViaFetch(globalThis.fetch, u, destPath),
    });
  }
  if (process.platform === 'win32') {
    strategies.push({
      label: 'win32',
      startMsg: (u) => `Retrying via Windows native curl.exe / PowerShell (${u})...`,
      failLabel: 'Windows native fetch',
      run: (u) => downloadViaWindowsNative(u, destPath),
    });
  }

  for (const url of candidateUrls) {
    for (const strategy of strategies) {
      try {
        if (logFn) logFn(strategy.startMsg(url));
        await strategy.run(url);
        if (validate(destPath)) return url;
        throw new Error('Downloaded file failed integrity/header check.');
      } catch (err) {
        try {
          fs.rmSync(destPath, { force: true });
        } catch {
          // Ignore partial file removal failure.
        }
        const msg = formatNetworkError(err);
        errors.push(`${strategy.label}(${url}): ${msg}`);
        if (logFn) logFn(`${strategy.failLabel} failed: ${msg}`);
      }
    }
  }

  throw new Error(errors.join(' | ') || 'Download failed.');
}

/**
 * Downloads and parses the official `SDIO_Update.torrent` file to obtain HTTPS
 * WebSeed base URLs and the authoritative list of index (`.bin`) and DriverPack
 * (`.7z`) file paths + byte lengths.
 */
async function fetchSdioWebSeedManifest() {
  const raw = await fetchBufferResilient(TORRENT_MANIFEST_URL, 15000);
  const meta = decodeBencode(raw);
  const torrentName = Buffer.isBuffer(meta?.info?.name) ? meta.info.name.toString('utf8') : 'SDIO_Update';

  const baseCandidates = [];
  const pushBase = (b) => {
    if (!b) return;
    const normalized = b.endsWith('/') ? b : `${b}/`;
    // Upgrade upstream http:// webseed entries to https:// first so TLS is preferred.
    if (normalized.startsWith('http://www.glenn.delahoy.com/')) {
      baseCandidates.push(normalized.replace(/^http:\/\//i, 'https://'));
    }
    baseCandidates.push(normalized);
  };

  const rawUrlList = meta?.['url-list'];
  if (Array.isArray(rawUrlList)) {
    for (const u of rawUrlList) {
      if (Buffer.isBuffer(u)) pushBase(u.toString('utf8'));
    }
  } else if (Buffer.isBuffer(rawUrlList)) {
    pushBase(rawUrlList.toString('utf8'));
  }
  pushBase(DEFAULT_WEBSEED_BASE);

  const webseedBases = Array.from(new Set(baseCandidates));
  const files = (meta?.info?.files || []).map((f) => ({
    relPath: (f.path || []).map((p) => (Buffer.isBuffer(p) ? p.toString('utf8') : String(p))).join('/'),
    length: Number(f.length) || 0,
  }));

  return { webseedBases, torrentName, files };
}

/** Builds encoded WebSeed URLs for a manifest entry across all mirror bases. */
function buildWebSeedUrls(manifest, relPath) {
  const encodedTorrent = encodeURIComponent(manifest.torrentName);
  const encodedRel = relPath.split('/').map(encodeURIComponent).join('/');
  return manifest.webseedBases.map((base) => `${base}${encodedTorrent}/${encodedRel}`);
}

// ---------------------------------------------------------------------------
// Local SDIO Discovery, Configuration & Status
// ---------------------------------------------------------------------------

function getSettingsPath(app) {
  return path.join(app.getPath('userData'), 'sdio-settings.json');
}

function readSettings(app) {
  try {
    const p = getSettingsPath(app);
    if (fs.existsSync(p)) {
      return JSON.parse(fs.readFileSync(p, 'utf8'));
    }
  } catch {
    // Fall back to default settings if file is missing or unreadable.
  }
  return { expertMode: true };
}

function saveSettings(app, patch) {
  const current = readSettings(app);
  const next = { ...current, ...patch };
  try {
    fs.mkdirSync(path.dirname(getSettingsPath(app)), { recursive: true });
    fs.writeFileSync(getSettingsPath(app), JSON.stringify(next, null, 2), 'utf8');
  } catch {
    // Ignore settings persistence failure on read-only profiles.
  }
  return next;
}

/**
 * Locates the newest 64-bit (preferred) or 32-bit `SDIO[_x64]_R<rev>.exe` binary
 * inside `dir`, also inspecting one nested `SDIO*` subdirectory in case a user
 * extracted the official ZIP with its top-level folder intact.
 *
 * @param {string} dir
 * @returns {string | null}
 */
function findSdioExeInDir(dir) {
  if (!dir || !fs.existsSync(dir)) return null;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }

  const exes = entries
    .filter((e) => e.isFile() && /^SDIO(?:_x64)?_R\d+\.exe$/i.test(e.name))
    .map((e) => e.name)
    .sort((a, b) => {
      const a64 = /_x64_/i.test(a) ? 1 : 0;
      const b64 = /_x64_/i.test(b) ? 1 : 0;
      if (b64 !== a64) return b64 - a64;
      const ra = parseInt((/_R(\d+)\.exe/i.exec(a) || [0, '0'])[1], 10);
      const rb = parseInt((/_R(\d+)\.exe/i.exec(b) || [0, '0'])[1], 10);
      return rb - ra;
    });

  if (exes.length > 0) {
    return path.join(dir, exes[0]);
  }

  for (const e of entries) {
    if (e.isDirectory() && /^SDIO/i.test(e.name)) {
      const nested = findSdioExeInDir(path.join(dir, e.name));
      if (nested) return nested;
    }
  }
  return null;
}

/**
 * Searches saved settings, PatchBay's `userData/sdio` folder, and common Windows
 * locations (`C:\SDIO`, `D:\SDIO`, Desktop/Downloads) for an existing SDIO binary.
 */
function discoverSdioDir(app) {
  const settings = readSettings(app);
  const candidates = [];
  if (settings.sdioDir) candidates.push(settings.sdioDir);
  candidates.push(path.join(app.getPath('userData'), 'sdio'));
  candidates.push('C:\\SDIO', 'D:\\SDIO', 'C:\\Tools\\SDIO');
  const home = os.homedir();
  candidates.push(path.join(home, 'Desktop', 'SDIO'));
  candidates.push(path.join(home, 'Downloads', 'SDIO'));

  for (const dir of candidates) {
    const exe = findSdioExeInDir(dir);
    if (exe) {
      return { sdioDir: path.dirname(exe), exePath: exe };
    }
  }
  return { sdioDir: null, exePath: null };
}

/**
 * Synchronizes `-expertmode` and `-showdrpnames1` directives in `sdio.cfg`
 * while preserving all other user-defined SDIO configuration lines.
 */
function configureSdioCfg(sdioDir, expertMode) {
  if (!sdioDir || !fs.existsSync(sdioDir)) return;
  const cfgPath = path.join(sdioDir, 'sdio.cfg');
  let lines = [];
  if (fs.existsSync(cfgPath)) {
    try {
      lines = fs.readFileSync(cfgPath, 'utf8').split(/\r?\n/);
    } catch {
      lines = [];
    }
  }

  const filtered = lines.filter((l) => {
    const t = l.trim().toLowerCase();
    return t && t !== '-expertmode' && !t.startsWith('expertmode=') && t !== '-showdrpnames1';
  });

  if (expertMode) {
    filtered.push('-expertmode');
    filtered.push('-showdrpnames1');
  }

  try {
    fs.writeFileSync(cfgPath, filtered.join('\r\n') + '\r\n', 'utf8');
  } catch {
    // Ignore write failure on read-only directories.
  }
}

/**
 * Returns the live status of the local SDIO installation, including binary
 * revision, synced `.bin` index count, and locally cached `.7z` DriverPacks.
 */
function getSdioStatus(app) {
  const settings = readSettings(app);
  const { sdioDir, exePath } = discoverSdioDir(app);
  const expertMode = settings.expertMode !== false;

  if (!sdioDir || !exePath) {
    return {
      installed: false,
      sdioDir: null,
      exePath: null,
      version: null,
      expertMode,
      indexCount: 0,
      packCount: 0,
      packFiles: [],
      indexesDir: null,
      driversDir: null,
      lastIndexSync: settings.lastIndexSync || null,
    };
  }

  const revMatch = /_R(\d+)\.exe$/i.exec(path.basename(exePath));
  const version = revMatch ? `R${revMatch[1]}` : 'Detected';
  const indexesDir = path.join(sdioDir, 'indexes');
  const driversDir = path.join(sdioDir, 'drivers');
  const binIndexes = collectFilesRecursive(indexesDir, (n) => /\.bin$/i.test(n));
  const packPaths = collectFilesRecursive(driversDir, (n) => /\.7z$/i.test(n));

  return {
    installed: true,
    sdioDir,
    exePath,
    version,
    expertMode,
    indexCount: binIndexes.length,
    packCount: packPaths.length,
    packFiles: packPaths.map((p) => path.basename(p)),
    indexesDir: fs.existsSync(indexesDir) ? indexesDir : null,
    driversDir: fs.existsSync(driversDir) ? driversDir : null,
    lastIndexSync: settings.lastIndexSync || null,
  };
}

/** Scrapes the official SDIO release page for the latest ZIP download link. */
async function resolveLatestSdioZipUrl() {
  try {
    const html = await fetchTextResilient(OFFICIAL_SDIO_PAGE, 9000);
    const match =
      /https?:\/\/www\.glenn\.delahoy\.com\/downloads\/sdio\/SDIO_[^"'\s<>]+\.zip/i.exec(html) ||
      /(\/downloads\/sdio\/SDIO_[^"'\s<>]+\.zip)/i.exec(html);
    if (match) {
      return match[0].startsWith('http') ? match[0] : `https://www.glenn.delahoy.com${match[1]}`;
    }
  } catch {
    // Fall back to known-good release archive URL.
  }
  return FALLBACK_SDIO_ZIP;
}

// ---------------------------------------------------------------------------
// Headless SDIO Script Runner & HTTPS WebSeed Index/Pack Sync
// ---------------------------------------------------------------------------

/**
 * Executes SDIO headlessly (`-nogui -script:<job.txt>`) and streams newly
 * appended log lines back to the caller while enforcing a hard process timeout.
 */
function runSdioScript({ exePath, sdioDir, scriptLines, extraArgs = [], logDir, timeoutMs = 120000, onLogLine }) {
  return new Promise((resolve) => {
    const jobDir = fs.mkdtempSync(path.join(os.tmpdir(), 'patchbay-sdio-'));
    const scriptPath = path.join(jobDir, 'job.txt');
    const usedLogDir = logDir || path.join(jobDir, 'logs');
    fs.mkdirSync(usedLogDir, { recursive: true });
    fs.writeFileSync(scriptPath, scriptLines.join('\r\n') + '\r\n', 'utf8');

    const args = ['-nogui', '-expertmode', ...extraArgs, `-log_dir:${usedLogDir}`, `-script:${scriptPath}`];
    const child = spawn(exePath, args, {
      cwd: sdioDir,
      windowsHide: true,
      stdio: 'ignore',
    });

    const seenOffsets = new Map();
    const collectedLogs = [];
    let finished = false;

    const pollLogs = () => {
      try {
        const logFiles = fs.readdirSync(usedLogDir).filter((f) => /\.(log|txt)$/i.test(f));
        for (const f of logFiles) {
          const full = path.join(usedLogDir, f);
          const content = fs.readFileSync(full, 'utf8');
          const prev = seenOffsets.get(full) || 0;
          if (content.length > prev) {
            const delta = content.slice(prev);
            seenOffsets.set(full, content.length);
            const lines = delta.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
            for (const line of lines) {
              collectedLogs.push(line);
              if (onLogLine) onLogLine(line);
            }
          }
        }
      } catch {
        // Ignore transient log polling races while SDIO flushes output.
      }
    };

    const pollTimer = setInterval(pollLogs, 400);
    const killTimer = setTimeout(() => {
      if (!finished) {
        try {
          child.kill('SIGTERM');
        } catch {
          // Ignore kill error if process already exited.
        }
      }
    }, timeoutMs);

    child.on('close', (code) => {
      finished = true;
      clearInterval(pollTimer);
      clearTimeout(killTimer);
      pollLogs();
      resolve({
        exitCode: typeof code === 'number' ? code : 1,
        logs: collectedLogs,
        jobDir,
        logDir: usedLogDir,
      });
    });

    child.on('error', (err) => {
      finished = true;
      clearInterval(pollTimer);
      clearTimeout(killTimer);
      resolve({
        exitCode: 1,
        logs: [...collectedLogs, err.message],
        jobDir,
        logDir: usedLogDir,
      });
    });
  });
}

/** Snapshots local `.bin` index sizes & timestamps to detect newly updated packs. */
function getIndexSnapshot(indexesDir) {
  const map = new Map();
  if (!indexesDir || !fs.existsSync(indexesDir)) return map;
  const files = collectFilesRecursive(indexesDir, (n) => /\.bin$/i.test(n));
  for (const f of files) {
    try {
      const st = fs.statSync(f);
      map.set(path.basename(f), `${st.size}:${Math.floor(st.mtimeMs)}`);
    } catch {
      // Ignore transient stat failure.
    }
  }
  return map;
}

/**
 * Synchronizes all `indexes/SDIO/*.bin` DriverPack index files over HTTPS WebSeed
 * with 6-way concurrency, pruning obsolete local indexes and skipping any file
 * whose local byte size already matches the upstream manifest.
 */
async function syncIndexesViaHttpsWebSeed(sdioDir, emitProgress, logFn) {
  logFn('Fetching official SDIO DriverPack manifest over HTTPS (no P2P/BitTorrent required)...');
  const manifest = await fetchSdioWebSeedManifest();
  const indexEntries = manifest.files.filter((f) => /^indexes\/SDIO\/[^/]+\.bin$/i.test(f.relPath));
  if (indexEntries.length === 0) {
    throw new Error('No DriverPack index (.bin) entries found in SDIO_Update manifest.');
  }

  const destIndexDir = path.join(sdioDir, 'indexes', 'SDIO');
  fs.mkdirSync(destIndexDir, { recursive: true });

  // Prune stale index files no longer present in the upstream manifest.
  const expectedNames = new Set(indexEntries.map((e) => path.basename(e.relPath).toLowerCase()));
  let removedOld = 0;
  try {
    for (const existingName of fs.readdirSync(destIndexDir)) {
      if (/\.bin$/i.test(existingName) && !expectedNames.has(existingName.toLowerCase())) {
        try {
          fs.rmSync(path.join(destIndexDir, existingName), { force: true });
          removedOld++;
        } catch {
          // Ignore removal failure.
        }
      }
    }
  } catch {
    // Ignore readdir failure.
  }

  // Only download indexes that are missing or differ in byte length.
  const toDownload = [];
  for (const entry of indexEntries) {
    const fileName = path.basename(entry.relPath);
    const localPath = path.join(destIndexDir, fileName);
    if (fs.existsSync(localPath)) {
      try {
        if (fs.statSync(localPath).size === entry.length) continue;
      } catch {
        // Re-download on stat error.
      }
    }
    toDownload.push(entry);
  }

  if (toDownload.length === 0) {
    logFn(`All ${indexEntries.length} SDIO DriverPack indexes are already up to date (${removedOld} obsolete pruned).`);
    return { downloaded: 0, total: indexEntries.length };
  }

  if (emitProgress) {
    emitProgress({
      type: 'step',
      message: `Downloading ${toDownload.length} SDIO DriverPack index(es) via HTTPS WebSeed...`,
    });
  }

  let cursor = 0;
  let downloaded = 0;
  const errors = [];
  const concurrency = Math.min(6, toDownload.length);

  async function worker() {
    while (cursor < toDownload.length) {
      const idx = cursor++;
      const entry = toDownload[idx];
      const fileName = path.basename(entry.relPath);
      const localPath = path.join(destIndexDir, fileName);
      const tmpPath = `${localPath}.tmp-${process.pid}-${idx}`;
      const urls = buildWebSeedUrls(manifest, entry.relPath);

      try {
        await downloadFileResilient(
          urls,
          tmpPath,
          (p) => fs.existsSync(p) && fs.statSync(p).size === entry.length
        );
        fs.renameSync(tmpPath, localPath);
        downloaded++;
        if (downloaded % 15 === 0 || downloaded === toDownload.length) {
          logFn(`Downloaded ${downloaded}/${toDownload.length} DriverPack index(es) over HTTPS...`);
        }
      } catch (err) {
        try {
          fs.rmSync(tmpPath, { force: true });
        } catch {
          // Ignore temp cleanup failure.
        }
        errors.push(`${fileName}: ${formatNetworkError(err)}`);
      }
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));

  if (downloaded === 0 && errors.length > 0) {
    throw new Error(errors[0]);
  }

  logFn(
    `HTTPS WebSeed sync finished (${downloaded} updated, ${indexEntries.length - toDownload.length} cached, ${indexEntries.length} total indexes).`
  );
  return { downloaded, total: indexEntries.length };
}

/**
 * Downloads a single `.7z` DriverPack archive directly over SDIO's HTTPS WebSeed,
 * validating both its 7-Zip magic header and exact manifest byte length.
 */
async function downloadDriverPackViaWebSeed(app, packName, fallbackDir, emitProgress) {
  const status = getSdioStatus(app);
  const safePackName = path.basename(packName);
  const manifest = await fetchSdioWebSeedManifest();
  const entry = manifest.files.find(
    (f) =>
      f.relPath.toLowerCase() === `drivers/${safePackName.toLowerCase()}` ||
      path.basename(f.relPath).toLowerCase() === safePackName.toLowerCase()
  );
  if (!entry) {
    throw new Error(`${safePackName} was not listed in the official SDIO HTTPS WebSeed manifest.`);
  }

  const targetDir = status.sdioDir ? path.join(status.sdioDir, 'drivers') : fallbackDir;
  fs.mkdirSync(targetDir, { recursive: true });
  const destPath = path.join(targetDir, safePackName);

  // Reuse already-cached archive if header and exact size are intact.
  if (verify7zFileHeader(destPath, entry.length)) {
    return destPath;
  }

  const tmpPath = `${destPath}.part`;
  const sizeMb = (entry.length / (1024 * 1024)).toFixed(1);
  if (emitProgress) {
    emitProgress({
      type: 'log',
      message: `Downloading ${safePackName} (${sizeMb} MB) via SDIO HTTPS WebSeed (no BitTorrent P2P)...`,
    });
  }

  const urls = buildWebSeedUrls(manifest, entry.relPath);
  await downloadFileResilient(
    urls,
    tmpPath,
    (p) => verify7zFileHeader(p, entry.length),
    (m) => {
      if (emitProgress) emitProgress({ type: 'log', message: m });
    }
  );
  fs.renameSync(tmpPath, destPath);
  return destPath;
}

/**
 * Syncs SDIO DriverPack `.bin` indexes using HTTPS WebSeed first, falling back
 * to SDIO's native engine only when zero local indexes exist after the HTTPS attempt.
 */
async function syncSdioIndexes(app, emitProgress) {
  const status = getSdioStatus(app);
  if (!status.installed || !status.exePath || !status.sdioDir) {
    throw new Error('Snappy Driver Installer Origin (SDIO) is not installed yet.');
  }

  // Respect the user's persisted Expert Mode preference in sdio.cfg.
  configureSdioCfg(status.sdioDir, status.expertMode);
  const beforeMap = getIndexSnapshot(status.indexesDir);
  const logs = [];
  const log = (msg) => {
    logs.push(msg);
    if (emitProgress) emitProgress({ type: 'log', message: msg });
  };

  if (emitProgress) {
    emitProgress({
      type: 'step',
      message: 'Checking for new SDIO DriverPack indexes via HTTPS WebSeed...',
    });
  }

  let webseedError = null;
  try {
    await syncIndexesViaHttpsWebSeed(status.sdioDir, emitProgress, log);
  } catch (err) {
    webseedError = formatNetworkError(err);
    log(`HTTPS WebSeed sync unavailable (${webseedError}); trying native SDIO engine fallback...`);
  }

  let fallbackLogs = [];
  const afterHttps = getSdioStatus(app);
  if (afterHttps.indexCount === 0) {
    if (emitProgress) {
      emitProgress({
        type: 'step',
        message: 'Attempting fallback index sync via SDIO native BitTorrent engine...',
      });
    }
    const res = await runSdioScript({
      exePath: status.exePath,
      sdioDir: status.sdioDir,
      scriptLines: [
        'enableinstall off',
        'verbose 384',
        'logging on',
        'activetorrent 0',
        'checkupdates',
        'get indexes',
        'end',
      ],
      timeoutMs: 90000,
      onLogLine: (line) => {
        if (emitProgress) emitProgress({ type: 'log', message: `[SDIO] ${line}` });
      },
    });
    fallbackLogs = res.logs || [];
    try {
      fs.rmSync(res.jobDir, { recursive: true, force: true });
    } catch {
      // Ignore temp cleanup error.
    }
  }

  const updated = getSdioStatus(app);
  if (updated.indexCount > 0) {
    saveSettings(app, { lastIndexSync: new Date().toISOString() });
  }

  const finalStatus = getSdioStatus(app);
  const afterMap = getIndexSnapshot(finalStatus.indexesDir);
  const updatedIndexFiles = [];
  for (const [name, fp] of afterMap.entries()) {
    if (beforeMap.get(name) !== fp) {
      updatedIndexFiles.push(name);
    }
  }

  return {
    success: finalStatus.indexCount > 0,
    newPacksFound: updatedIndexFiles.length > 0,
    updatedIndexFiles,
    status: finalStatus,
    logs: [...logs, ...fallbackLogs],
    error:
      finalStatus.indexCount === 0
        ? `Could not download SDIO DriverPack indexes over HTTPS (${webseedError || 'network unreachable'}) or BitTorrent fallback. Check firewall/TLS access or click "Use Existing SDIO Folder".`
        : undefined,
  };
}

// Guard against overlapping background auto-checks (e.g., startup + manual rescan).
let activeAutoCheckPromise = null;

/**
 * Automatically bootstraps SDIO (if missing) or refreshes DriverPack `.bin`
 * indexes in the background. Deduplicates concurrent calls via a shared promise.
 */
async function autoCheckSdioPacks(app, emitProgress) {
  if (process.platform !== 'win32') {
    return {
      success: false,
      newPacksFound: false,
      updatedIndexFiles: [],
      status: getSdioStatus(app),
      logs: [],
      error: 'Automatic SDIO pack checking is supported on Windows only.',
    };
  }

  if (activeAutoCheckPromise) {
    return activeAutoCheckPromise;
  }

  activeAutoCheckPromise = (async () => {
    try {
      const status = getSdioStatus(app);
      if (!status.installed) {
        if (emitProgress) {
          emitProgress({
            type: 'step',
            message: 'SDIO not found locally — downloading official SDIO & DriverPack indexes...',
          });
        }
        const setupRes = await setupSdio(app, { syncIndexes: true, emitProgress });
        return {
          ...setupRes,
          newPacksFound: Boolean(setupRes.success && (setupRes.status?.indexCount || 0) > 0),
          updatedIndexFiles: setupRes.updatedIndexFiles || [],
        };
      }
      return await syncSdioIndexes(app, emitProgress);
    } finally {
      activeAutoCheckPromise = null;
    }
  })();

  return activeAutoCheckPromise;
}

/**
 * Downloads and extracts the official SDIO Windows binary into `%APPDATA%/PatchBay/sdio`
 * (or reuses an existing installation), writes `sdio.cfg`, and optionally syncs indexes.
 */
async function setupSdio(app, { syncIndexes = true, emitProgress }) {
  if (process.platform !== 'win32') {
    throw new Error('Snappy Driver Installer Origin setup is only supported on Windows.');
  }

  const setupLogs = [];
  const log = (msg, isStep = false) => {
    setupLogs.push(msg);
    if (emitProgress) {
      emitProgress({ type: isStep ? 'step' : 'log', message: msg });
    }
  };

  try {
    const existing = getSdioStatus(app);
    let targetDir = existing.sdioDir || path.join(app.getPath('userData'), 'sdio');
    fs.mkdirSync(targetDir, { recursive: true });

    if (!existing.installed) {
      const zipUrl = await resolveLatestSdioZipUrl();
      const candidateUrls = Array.from(new Set([zipUrl, FALLBACK_SDIO_ZIP]));
      log(`Downloading official SDIO package (${path.basename(zipUrl)})...`, true);

      const zipPath = path.join(os.tmpdir(), `patchbay-sdio-${Date.now()}.zip`);
      await downloadFileResilient(
        candidateUrls,
        zipPath,
        (p) => verifyZipFileHeader(p),
        (m) => log(m, false)
      );

      log(`Extracting SDIO to ${targetDir}...`, true);
      await new Promise((resolve, reject) => {
        const safeZip = zipPath.replace(/'/g, "''");
        const safeDest = targetDir.replace(/'/g, "''");
        execFile(
          'powershell.exe',
          [
            '-NoProfile',
            '-ExecutionPolicy',
            'Bypass',
            '-Command',
            `Expand-Archive -Path '${safeZip}' -DestinationPath '${safeDest}' -Force`,
          ],
          { windowsHide: true },
          (err, _out, stderr) => {
            try {
              fs.rmSync(zipPath, { force: true });
            } catch {
              // Ignore temp zip cleanup failure.
            }
            if (err) reject(new Error(stderr || err.message));
            else resolve();
          }
        );
      });

      const detected = discoverSdioDir(app);
      if (detected.sdioDir) {
        targetDir = detected.sdioDir;
      }
      saveSettings(app, { sdioDir: targetDir, expertMode: true });
      configureSdioCfg(targetDir, true);
    }

    if (syncIndexes) {
      const syncRes = await syncSdioIndexes(app, emitProgress);
      return {
        ...syncRes,
        logs: [...setupLogs, ...(syncRes.logs || [])],
      };
    }

    return {
      success: true,
      status: getSdioStatus(app),
      logs: [...setupLogs, 'SDIO installation verified and Expert Mode enabled in sdio.cfg.'],
    };
  } catch (err) {
    const enriched = err instanceof Error ? err : new Error(formatNetworkError(err));
    enriched.sdioLogs = setupLogs;
    throw enriched;
  }
}

// ---------------------------------------------------------------------------
// Parsers for SDIO DeviceList & Human-Readable DriverPack Indexes
// ---------------------------------------------------------------------------

/**
 * Parses the structured text exported by SDIO's `writedevicelist` command.
 * Extracts full HardwareIDs, CompatibleIDs, driver score, signature, and
 * installed INF metadata for Expert Mode diagnostics.
 *
 * @param {string} content
 */
function parseDeviceListText(content) {
  const devices = [];
  if (!content) return devices;

  const blocks = content.split(/\r?\nDeviceInfo\r?\n/);
  for (let i = 1; i < blocks.length; i++) {
    const lines = blocks[i].split(/\r?\n/);
    const dev = {
      name: '',
      status: '',
      manufacturer: '',
      hwidReg: '',
      deviceClass: '',
      location: '',
      hardwareIds: [],
      compatibleIds: [],
      installedInf: '',
      installedProvider: '',
      installedDate: '',
      installedVersion: '',
      installedHwid: '',
      scoreHex: '',
      signature: '',
    };

    let section = 'dev';
    for (const rawLine of lines) {
      const line = rawLine.trimEnd();
      const trimmed = line.trim();
      if (!trimmed) continue;

      if (/^HardwareID$/i.test(trimmed)) {
        section = 'hwid';
        continue;
      }
      if (/^CompatibleID$/i.test(trimmed)) {
        section = 'comp';
        continue;
      }
      if (/^(?:Driver|Installed driver)$/i.test(trimmed) || /^\s{2}Score:/i.test(line)) {
        section = 'drv';
      }

      if (section === 'hwid' || section === 'comp') {
        if (trimmed === 'NoID') continue;
        if (RE_DRV_FIELD_START.test(trimmed)) {
          section = 'drv';
        } else {
          if (section === 'hwid') dev.hardwareIds.push(trimmed);
          else dev.compatibleIds.push(trimmed);
          continue;
        }
      }

      const kv = RE_KEY_VALUE.exec(line);
      if (!kv) continue;
      const key = kv[1].toLowerCase();
      const val = kv[2].trim();

      if (section === 'dev') {
        if (key === 'name') dev.name = val;
        else if (key === 'status') dev.status = val;
        else if (key === 'manufacturer') dev.manufacturer = val;
        else if (key === 'hwid_reg') dev.hwidReg = val;
        else if (key === 'class') dev.deviceClass = val;
        else if (key === 'location') dev.location = val;
      } else if (section === 'drv') {
        if (key === 'provider') dev.installedProvider = val;
        else if (key === 'date') dev.installedDate = val;
        else if (key === 'version') dev.installedVersion = val;
        else if (key === 'hwid') dev.installedHwid = val;
        else if (key === 'inf') dev.installedInf = val;
        else if (key === 'score') dev.scoreHex = val;
        else if (key === 'signat') dev.signature = val;
      }
    }

    if (dev.name || dev.hwidReg || dev.hardwareIds.length > 0) {
      devices.push(dev);
    }
  }

  return devices;
}

/**
 * Parses a human-readable SDIO index file exported via `-index_hr -output_dir`.
 *
 * When `hwidFilter` is provided (`{ exactSet, baseSet }`), only HWIDs belonging
 * to the host machine are retained, avoiding hundreds of thousands of irrelevant
 * object allocations across all 117+ DriverPack indexes.
 *
 * @param {string} filePath
 * @param {Set<string>} packFilesSet - Lowercased `.7z` filenames present locally.
 * @param {{ exactSet: Set<string>, baseSet: Set<string> }} [hwidFilter]
 */
function parseHumanReadableIndexFile(filePath, packFilesSet, hwidFilter) {
  const txtName = path.basename(filePath);
  const packBase = txtName.replace(/\.txt$/i, '');
  const expectedPack = `${packBase}.7z`;
  const packCached = packFilesSet.has(expectedPack.toLowerCase());

  const content = fs.readFileSync(filePath, 'utf8');
  const lines = content.split(/\r?\n/);

  const entries = [];
  let currentInf = null;

  const flushCurrent = () => {
    if (currentInf && currentInf.version && currentInf.hwids.length > 0) {
      entries.push(currentInf);
    }
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    // Detect start of a new INF block in SDIO `-index_hr` output.
    let infCandidate = null;
    const starHeader = RE_STAR_INF_HEADER.exec(trimmed);
    if (starHeader) {
      infCandidate = starHeader[1];
    } else {
      const bytesHeader = RE_BYTES_INF_HEADER.exec(trimmed);
      if (bytesHeader) {
        infCandidate = bytesHeader[1];
      } else {
        const bracketHeader = RE_BRACKET_INF_HEADER.exec(trimmed);
        if (bracketHeader) infCandidate = bracketHeader[1];
      }
    }

    if (infCandidate) {
      flushCurrent();
      const normalizedInf = infCandidate.trim().replace(/\//g, '\\');
      currentInf = {
        packName: expectedPack,
        packCached,
        infPath: normalizedInf,
        infName: path.basename(normalizedInf),
        provider: '',
        driverClass: '',
        catalogFile: '',
        version: '',
        date: '',
        isoDate: 'Unknown',
        displayName: '',
        archHints: new Set(),
        hwids: [],
      };
      continue;
    }

    if (!currentInf) continue;

    const drvVer = RE_DRIVER_VER.exec(trimmed);
    if (drvVer) {
      const parts = drvVer[1].split(',').map((s) => s.trim());
      if (parts.length >= 2) {
        currentInf.date = parts[0];
        currentInf.isoDate = formatDriverDateIso(parts[0]);
        currentInf.version = parts[1];
      }
      continue;
    }

    const prov = RE_PROVIDER.exec(trimmed);
    if (prov) {
      currentInf.provider = prov[1].trim();
      continue;
    }

    const cls = RE_CLASS.exec(trimmed);
    if (cls) {
      currentInf.driverClass = cls[1].trim();
      continue;
    }

    const cat = RE_CATALOG_FILE.exec(trimmed);
    if (cat) {
      if (/\.ntamd64/i.test(trimmed) || !currentInf.catalogFile) {
        currentInf.catalogFile = cat[1].trim();
      }
      if (/\.ntamd64/i.test(trimmed)) currentInf.archHints.add('x64');
      if (/\.ntx86/i.test(trimmed)) currentInf.archHints.add('x86');
      continue;
    }

    const disp = RE_DISPLAY_NAME.exec(trimmed);
    if (disp) {
      currentInf.displayName = disp[1].trim();
      continue;
    }

    // Track architecture hints from section markers like `{NTAMD64.10.0}`.
    if (/ntamd64|amd64/i.test(trimmed)) currentInf.archHints.add('x64');
    if (/ntarm64|arm64/i.test(trimmed)) currentInf.archHints.add('arm64');

    const hwidMatch = RE_HWID_TOKEN.exec(trimmed);
    if (hwidMatch) {
      const cleanId = hwidMatch[1].toUpperCase();
      if (!hwidFilter) {
        currentInf.hwids.push(cleanId);
      } else if (
        hwidFilter.exactSet.has(cleanId) ||
        hwidFilter.baseSet.has(baseHwKey(cleanId))
      ) {
        currentInf.hwids.push(cleanId);
      }
    }
  }

  flushCurrent();
  return entries;
}

/**
 * Runs a headless SDIO scan against local `.bin` DriverPack indexes and matches
 * every WMI device against exact HWID, base HWID (`VEN_XXXX&DEV_YYYY`), and
 * CompatibleID tiers.
 *
 * @param {import('electron').App} app
 * @param {Record<string, unknown>[]} wmiDrivers
 */
async function runSdioExpertScan(app, wmiDrivers) {
  const status = getSdioStatus(app);
  if (!status.installed || !status.exePath || !status.sdioDir || status.indexCount === 0) {
    return {
      ran: false,
      status,
      matchesByDeviceKey: {},
      expertByDeviceKey: {},
      matchedCount: 0,
      updateCount: 0,
    };
  }

  // Keep sdio.cfg aligned with the user's configured Expert Mode setting.
  configureSdioCfg(status.sdioDir, status.expertMode);

  const scanRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'patchbay-sdio-scan-'));
  const hrDir = path.join(scanRoot, 'indexes_hr');
  const devListPath = path.join(scanRoot, 'devicelist.txt');
  fs.mkdirSync(hrDir, { recursive: true });

  const runRes = await runSdioScript({
    exePath: status.exePath,
    sdioDir: status.sdioDir,
    extraArgs: ['-failsafe', '-index_hr', `-output_dir:${hrDir}`],
    scriptLines: [
      'enableinstall off',
      'verbose 4095',
      'logging on',
      'init',
      `writedevicelist "${devListPath}"`,
      'end',
    ],
    timeoutMs: 90000,
  });

  // 1. Parse devicelist.txt written by SDIO for full HardwareID + CompatibleID chains.
  let sdioDevices = [];
  try {
    if (fs.existsSync(devListPath)) {
      sdioDevices = parseDeviceListText(fs.readFileSync(devListPath, 'utf8'));
    }
  } catch {
    // Ignore devicelist read failure; WMI HWIDs still allow matching.
  }

  // 2. Build a host-only HWID filter set BEFORE parsing 100+ human-readable index files.
  //    This avoids allocating hundreds of thousands of unrelated HWID entries.
  const hostExactHwids = new Set();
  const hostBaseHwids = new Set();
  const registerHostHwid = (raw) => {
    const norm = normalizeHwKey(raw);
    if (!norm) return;
    hostExactHwids.add(norm);
    const base = baseHwKey(norm);
    if (base) hostBaseHwids.add(base);
  };

  for (const drv of wmiDrivers) {
    registerHostHwid(drv.HardWareID || drv.DeviceID || '');
  }
  for (const dev of sdioDevices) {
    registerHostHwid(dev.hwidReg);
    for (const h of dev.hardwareIds) registerHostHwid(h);
    for (const c of dev.compatibleIds) registerHostHwid(c);
  }
  const hwidFilter = { exactSet: hostExactHwids, baseSet: hostBaseHwids };

  // 3. Parse only matching entries from exported human-readable indexes.
  const packSet = new Set(status.packFiles.map((f) => f.toLowerCase()));
  const exactIndexMap = new Map();
  const baseIndexMap = new Map();

  try {
    const hrFiles = collectFilesRecursive(hrDir, (n) => /\.txt$/i.test(n));
    for (const file of hrFiles) {
      const infEntries = parseHumanReadableIndexFile(file, packSet, hwidFilter);
      for (const inf of infEntries) {
        // Filter out ARM64-only or x86-only driver packages on x64 Windows.
        if (inf.archHints.has('arm64') && !inf.archHints.has('x64')) continue;
        if (inf.archHints.has('x86') && !inf.archHints.has('x64') && !/x64|64/i.test(inf.infPath)) continue;

        for (const hwid of inf.hwids) {
          const norm = normalizeHwKey(hwid);
          const base = baseHwKey(hwid);
          if (hostExactHwids.has(norm)) {
            if (!exactIndexMap.has(norm)) exactIndexMap.set(norm, []);
            exactIndexMap.get(norm).push({ ...inf, matchedHwid: norm, matchTier: 'exact_hwid' });
          }
          if (base && base !== norm && hostBaseHwids.has(base)) {
            if (!baseIndexMap.has(base)) baseIndexMap.set(base, []);
            baseIndexMap.get(base).push({ ...inf, matchedHwid: norm, matchTier: 'base_hwid' });
          }
        }
      }
    }
  } catch {
    // Ignore partial index parse failure.
  }

  // Always remove temporary exported `.txt` indexes and script directories.
  try {
    fs.rmSync(runRes.jobDir, { recursive: true, force: true });
  } catch {
    // Ignore cleanup error.
  }
  try {
    fs.rmSync(scanRoot, { recursive: true, force: true });
  } catch {
    // Ignore cleanup error.
  }

  // 4. Index SDIO devicelist entries for O(1) Expert Mode metadata lookup.
  const sdioDevByHw = new Map();
  const sdioDevByName = new Map();
  for (const d of sdioDevices) {
    if (d.hwidReg) sdioDevByHw.set(baseHwKey(d.hwidReg), d);
    for (const h of d.hardwareIds) sdioDevByHw.set(baseHwKey(h), d);
    if (d.name) sdioDevByName.set(d.name.toLowerCase().trim(), d);
  }

  const matchesByDeviceKey = {};
  const expertByDeviceKey = {};
  let matchedCount = 0;
  let updateCount = 0;
  const tierRank = { exact_hwid: 3, base_hwid: 2, compatible_id: 1 };

  for (const drv of wmiDrivers) {
    const devName = String(drv.DeviceName || '').trim();
    if (!devName) continue;
    const rawHw = String(drv.HardWareID || drv.DeviceID || '').trim();
    const instVer = String(drv.DriverVersion || '').trim();
    const devKey = `${devName.toLowerCase()}::${instVer}`;

    const sdioDev =
      sdioDevByHw.get(baseHwKey(rawHw)) ||
      sdioDevByName.get(devName.toLowerCase()) ||
      null;

    // Collect full HWID search order: SDIO HardwareIDs -> WMI HardWareID -> CompatibleIDs.
    const searchHwids = [];
    if (sdioDev) searchHwids.push(...sdioDev.hardwareIds);
    if (rawHw) searchHwids.push(rawHw);
    const compHwids = sdioDev ? sdioDev.compatibleIds : [];

    const candidateMap = new Map();
    const collectCandidates = (ids, isComp) => {
      for (const h of ids) {
        const norm = normalizeHwKey(h);
        const base = baseHwKey(h);
        const hits = [
          ...(exactIndexMap.get(norm) || []),
          ...(baseIndexMap.get(base) || []),
        ];
        for (const hit of hits) {
          const dedup = `${hit.packName}::${hit.infPath}::${hit.version}`;
          if (!candidateMap.has(dedup)) {
            candidateMap.set(dedup, {
              packName: hit.packName,
              packCached: hit.packCached,
              infPath: hit.infPath,
              infName: hit.infName,
              version: hit.version,
              date: hit.isoDate,
              provider: hit.provider,
              catalogFile: hit.catalogFile,
              displayName: hit.displayName,
              matchedHwid: hit.matchedHwid,
              matchTier: isComp ? 'compatible_id' : hit.matchTier,
              verCmp: compareVersions(hit.version, instVer),
            });
          }
        }
      }
    };

    collectCandidates(searchHwids, false);
    collectCandidates(compHwids, true);

    const candidates = Array.from(candidateMap.values()).sort((a, b) => {
      const tDiff = (tierRank[b.matchTier] || 0) - (tierRank[a.matchTier] || 0);
      if (tDiff !== 0) return tDiff;
      return compareVersions(b.version, a.version);
    });

    if (candidates.length > 0) matchedCount++;

    const newerBest = candidates.find((c) => c.verCmp > 0);
    if (newerBest) {
      updateCount++;
      matchesByDeviceKey[devKey] = newerBest;
    }

    expertByDeviceKey[devKey] = {
      deviceStatus: sdioDev?.status || undefined,
      scoreHex: sdioDev?.scoreHex || undefined,
      signature: sdioDev?.signature || undefined,
      installedInfFull: sdioDev?.installedInf || undefined,
      allHardwareIds: sdioDev?.hardwareIds?.length ? sdioDev.hardwareIds : rawHw ? [rawHw] : [],
      compatibleIds: sdioDev?.compatibleIds || [],
      candidates: candidates.slice(0, 8),
    };
  }

  return {
    ran: true,
    status,
    matchesByDeviceKey,
    expertByDeviceKey,
    matchedCount,
    updateCount,
  };
}

/**
 * Launches the native SDIO GUI in Expert Mode via PowerShell `Start-Process`
 * (which respects SDIO's UAC manifest), falling back to `shell.openPath`.
 */
async function launchSdioExpertGui(app) {
  const status = getSdioStatus(app);
  if (!status.installed || !status.exePath || !status.sdioDir) {
    return {
      success: false,
      error: 'Snappy Driver Installer Origin executable was not found. Setup or select your SDIO folder first.',
    };
  }

  if (process.platform !== 'win32') {
    return { success: false, error: 'SDIO Expert GUI is supported on Windows only.' };
  }

  const safeExe = status.exePath.replace(/'/g, "''");
  const safeDir = status.sdioDir.replace(/'/g, "''");
  const psCmd = `Start-Process -FilePath '${safeExe}' -ArgumentList @('-expertmode') -WorkingDirectory '${safeDir}'`;

  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', psCmd],
      { windowsHide: true },
      (err, _out, stderr) => {
        if (!err) {
          resolve({ success: true });
          return;
        }
        const msg = (stderr || err.message || '').trim();
        try {
          const electron = require('electron');
          if (electron?.shell?.openPath) {
            electron.shell.openPath(status.exePath).then((openErr) => {
              if (!openErr) resolve({ success: true });
              else resolve({ success: false, error: openErr || msg });
            });
            return;
          }
        } catch {
          // Ignore shell fallback error.
        }
        resolve({ success: false, error: msg || 'Failed to launch SDIO Expert GUI.' });
      }
    );
  });
}

module.exports = {
  getSdioStatus,
  saveSettings,
  configureSdioCfg,
  setupSdio,
  syncSdioIndexes,
  autoCheckSdioPacks,
  downloadDriverPackViaWebSeed,
  runSdioExpertScan,
  launchSdioExpertGui,
  // Pure helpers exported for deterministic offline unit tests in `tests/core/`.
  compareVersions,
  decodeBencode,
  parseDeviceListText,
  parseHumanReadableIndexFile,
};
