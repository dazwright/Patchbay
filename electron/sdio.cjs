const fs = require('fs');
const path = require('path');
const os = require('os');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const { execFile, spawn } = require('child_process');

const OFFICIAL_SDIO_PAGE = 'https://www.glenn.delahoy.com/snappy-driver-installer-origin/';
const FALLBACK_SDIO_ZIP = 'https://www.glenn.delahoy.com/downloads/sdio/SDIO_2.0.8.891.zip';
const TORRENT_MANIFEST_URL = 'https://www.glenn.delahoy.com/downloads/sdio/SDIO_Update.torrent';
const DEFAULT_WEBSEED_BASE = 'https://www.glenn.delahoy.com/downloads/sdio/webseed/';
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function getElectronNetFetch() {
  try {
    const electron = require('electron');
    if (electron && electron.net && typeof electron.net.fetch === 'function') {
      return electron.net.fetch.bind(electron.net);
    }
  } catch {
    // Not running inside Electron main process
  }
  return null;
}

function formatNetworkError(err) {
  if (!err) return 'Unknown network error';
  const parts = [];
  if (err.message) parts.push(err.message);
  const cause = err.cause;
  if (cause && typeof cause === 'object') {
    if (cause.code) parts.push(cause.code);
    if (cause.message && cause.message !== err.message) parts.push(cause.message);
  }
  return parts.join(' · ') || 'Network request failed';
}

function verifyZipFileHeader(filePath, minBytes = 102400) {
  if (!fs.existsSync(filePath)) return false;
  const st = fs.statSync(filePath);
  if (st.size < minBytes) return false;
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(2);
    const n = fs.readSync(fd, buf, 0, 2, 0);
    return n === 2 && buf[0] === 0x50 && buf[1] === 0x4b; // 'PK'
  } finally {
    fs.closeSync(fd);
  }
}

function verify7zFileHeader(filePath, expectedLength) {
  if (!fs.existsSync(filePath)) return false;
  const st = fs.statSync(filePath);
  if (expectedLength && st.size !== expectedLength) return false;
  if (st.size < 32) return false;
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(6);
    const n = fs.readSync(fd, buf, 0, 6, 0);
    return (
      n === 6 &&
      buf[0] === 0x37 &&
      buf[1] === 0x7a &&
      buf[2] === 0xbc &&
      buf[3] === 0xaf &&
      buf[4] === 0x27 &&
      buf[5] === 0x1c
    );
  } finally {
    fs.closeSync(fd);
  }
}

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
      while (idx < buf.length && buf[idx] !== 101) {
        list.push(parse());
      }
      idx++;
      return list;
    }
    if (ch === 'd') {
      idx++;
      const obj = {};
      while (idx < buf.length && buf[idx] !== 101) {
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
      try { fs.rmSync(tmp, { force: true }); } catch {}
    }
  }

  throw new Error(formatNetworkError(lastErr));
}

async function fetchTextResilient(url, timeoutMs = 10000) {
  const buf = await fetchBufferResilient(url, timeoutMs);
  return buf.toString('utf8');
}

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
    try { fs.rmSync(destPath, { force: true }); } catch {}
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

async function downloadFileResilient(candidateUrls, destPath, validatorFn, logFn) {
  const errors = [];
  const netFetch = getElectronNetFetch();
  const validate = validatorFn || (() => fs.existsSync(destPath) && fs.statSync(destPath).size > 0);

  for (const url of candidateUrls) {
    if (netFetch) {
      try {
        if (logFn) logFn(`Fetching via Windows Chromium network stack (${url})...`);
        await downloadViaFetch(netFetch, url, destPath);
        if (validate(destPath)) return url;
        throw new Error('Downloaded file failed integrity/header check.');
      } catch (err) {
        try { fs.rmSync(destPath, { force: true }); } catch {}
        const msg = formatNetworkError(err);
        errors.push(`net.fetch(${url}): ${msg}`);
        if (logFn) logFn(`Electron net.fetch failed: ${msg}`);
      }
    }

    if (typeof globalThis.fetch === 'function') {
      try {
        if (logFn) logFn(`Retrying via Node fetch (${url})...`);
        await downloadViaFetch(globalThis.fetch, url, destPath);
        if (validate(destPath)) return url;
        throw new Error('Downloaded file failed integrity/header check.');
      } catch (err) {
        try { fs.rmSync(destPath, { force: true }); } catch {}
        const msg = formatNetworkError(err);
        errors.push(`fetch(${url}): ${msg}`);
        if (logFn) logFn(`Node fetch failed: ${msg}`);
      }
    }

    if (process.platform === 'win32') {
      try {
        if (logFn) logFn(`Retrying via Windows native curl.exe / PowerShell (${url})...`);
        await downloadViaWindowsNative(url, destPath);
        if (validate(destPath)) return url;
        throw new Error('Windows native download failed integrity/header check.');
      } catch (err) {
        try { fs.rmSync(destPath, { force: true }); } catch {}
        const msg = formatNetworkError(err);
        errors.push(`win32(${url}): ${msg}`);
        if (logFn) logFn(`Windows native fetch failed: ${msg}`);
      }
    }
  }

  throw new Error(errors.join(' | ') || 'Download failed.');
}

async function fetchSdioWebSeedManifest() {
  const raw = await fetchBufferResilient(TORRENT_MANIFEST_URL, 15000);
  const meta = decodeBencode(raw);
  const torrentName = Buffer.isBuffer(meta?.info?.name) ? meta.info.name.toString('utf8') : 'SDIO_Update';
  const rawUrlList = meta?.['url-list'];
  const baseCandidates = [];
  const pushBase = (b) => {
    if (!b) return;
    const normalized = b.endsWith('/') ? b : `${b}/`;
    if (normalized.startsWith('http://www.glenn.delahoy.com/')) {
      baseCandidates.push(normalized.replace(/^http:\/\//i, 'https://'));
    }
    baseCandidates.push(normalized);
  };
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

  return {
    webseedBases,
    torrentName,
    files,
  };
}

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
    // Ignore settings parse errors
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
    // Ignore write error
  }
  return next;
}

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
  // Check nested directory one level deep in case user extracted zip with top folder
  for (const e of entries) {
    if (e.isDirectory() && /^SDIO/i.test(e.name)) {
      const nested = findSdioExeInDir(path.join(dir, e.name));
      if (nested) return nested;
    }
  }
  return null;
}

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
    // Ignore read-only cfg
  }
}

function collectFilesRecursive(dir, extFilter) {
  const results = [];
  if (!dir || !fs.existsSync(dir)) return results;
  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        results.push(...collectFilesRecursive(full, extFilter));
      } else if (entry.isFile() && extFilter(entry.name)) {
        results.push(full);
      }
    }
  } catch {
    // Ignore inaccessible subdirs
  }
  return results;
}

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
    // Fallback to known latest URL
  }
  return FALLBACK_SDIO_ZIP;
}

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
        // Ignore transient log polling error
      }
    };

    const pollTimer = setInterval(pollLogs, 400);
    const killTimer = setTimeout(() => {
      if (!finished) {
        try {
          child.kill('SIGTERM');
        } catch {
          // Ignore kill error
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

function getIndexSnapshot(indexesDir) {
  const map = new Map();
  if (!indexesDir || !fs.existsSync(indexesDir)) return map;
  const files = collectFilesRecursive(indexesDir, (n) => /\.bin$/i.test(n));
  for (const f of files) {
    try {
      const st = fs.statSync(f);
      map.set(path.basename(f), `${st.size}:${Math.floor(st.mtimeMs)}`);
    } catch {
      // Ignore stat error
    }
  }
  return map;
}

async function syncIndexesViaHttpsWebSeed(sdioDir, emitProgress, logFn) {
  logFn('Fetching official SDIO DriverPack manifest over HTTPS (no P2P/BitTorrent required)...');
  const manifest = await fetchSdioWebSeedManifest();
  const indexEntries = manifest.files.filter((f) => /^indexes\/SDIO\/[^/]+\.bin$/i.test(f.relPath));
  if (indexEntries.length === 0) {
    throw new Error('No DriverPack index (.bin) entries found in SDIO_Update manifest.');
  }

  const destIndexDir = path.join(sdioDir, 'indexes', 'SDIO');
  fs.mkdirSync(destIndexDir, { recursive: true });

  const expectedNames = new Set(indexEntries.map((e) => path.basename(e.relPath).toLowerCase()));
  let removedOld = 0;
  try {
    for (const existingName of fs.readdirSync(destIndexDir)) {
      if (/\.bin$/i.test(existingName) && !expectedNames.has(existingName.toLowerCase())) {
        try {
          fs.rmSync(path.join(destIndexDir, existingName), { force: true });
          removedOld++;
        } catch {
          // Ignore remove error
        }
      }
    }
  } catch {
    // Ignore readdir error
  }

  const toDownload = [];
  for (const entry of indexEntries) {
    const fileName = path.basename(entry.relPath);
    const localPath = path.join(destIndexDir, fileName);
    if (fs.existsSync(localPath)) {
      try {
        if (fs.statSync(localPath).size === entry.length) {
          continue;
        }
      } catch {
        // Re-download on stat error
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
      const urls = manifest.webseedBases.map(
        (base) => `${base}${encodeURIComponent(manifest.torrentName)}/${entry.relPath.split('/').map(encodeURIComponent).join('/')}`
      );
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
        try { fs.rmSync(tmpPath, { force: true }); } catch {}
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

  const urls = manifest.webseedBases.map(
    (base) => `${base}${encodeURIComponent(manifest.torrentName)}/${entry.relPath.split('/').map(encodeURIComponent).join('/')}`
  );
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

async function syncSdioIndexes(app, emitProgress) {
  const status = getSdioStatus(app);
  if (!status.installed || !status.exePath || !status.sdioDir) {
    throw new Error('Snappy Driver Installer Origin (SDIO) is not installed yet.');
  }

  configureSdioCfg(status.sdioDir, true);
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
  if (afterHttps.indexCount === 0 || webseedError) {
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
        // Ignore cleanup error
      }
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
    error: finalStatus.indexCount === 0
      ? `Could not download SDIO DriverPack indexes over HTTPS (${webseedError || 'network unreachable'}) or BitTorrent fallback. Check firewall/TLS access or click "Use Existing SDIO Folder".`
      : undefined,
  };
}

let activeAutoCheckPromise = null;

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
          ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', `Expand-Archive -Path '${safeZip}' -DestinationPath '${safeDest}' -Force`],
          { windowsHide: true },
          (err, _out, stderr) => {
            try { fs.rmSync(zipPath, { force: true }); } catch {}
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

// ---- Parsers for SDIO Expert DeviceList & Human-Readable DriverPack Indexes ----

function parseVersionTuple(v) {
  if (!v || typeof v !== 'string') return null;
  const clean = v.trim();
  if (!/^\d+(?:\.\d+){1,3}$/.test(clean)) return null;
  return clean.split('.').map((n) => parseInt(n, 10));
}

function compareVersions(a, b) {
  const va = parseVersionTuple(a);
  const vb = parseVersionTuple(b);
  if (!va || !vb) return 0;
  for (let i = 0; i < 4; i++) {
    const na = va[i] || 0;
    const nb = vb[i] || 0;
    if (na > nb) return 1;
    if (na < nb) return -1;
  }
  return 0;
}

function parseSdioDateToIso(raw) {
  if (!raw) return 'Unknown';
  const s = String(raw).trim();
  const mdy = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
  if (mdy) {
    const m = mdy[1].padStart(2, '0');
    const d = mdy[2].padStart(2, '0');
    return `${mdy[3]}-${m}-${d}`;
  }
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const ms = Date.parse(s);
  if (!isNaN(ms)) return new Date(ms).toISOString().split('T')[0];
  return s;
}

function normalizeHwKey(hw) {
  if (!hw) return '';
  return String(hw).toUpperCase().trim();
}

function baseHwKey(hw) {
  const u = normalizeHwKey(hw);
  const pci = /^(PCI\\VEN_[0-9A-F]{4}&DEV_[0-9A-F]{4})/.exec(u);
  if (pci) return pci[1];
  const hda = /^(HDAUDIO\\FUNC_01&VEN_[0-9A-F]{4}&DEV_[0-9A-F]{4})/.exec(u);
  if (hda) return hda[1];
  const usb = /^(USB\\VID_[0-9A-F]{4}&PID_[0-9A-F]{4})/.exec(u);
  if (usb) return usb[1];
  return u.split('&SUBSYS_')[0].split('&REV_')[0];
}

function parseDeviceListText(content) {
  const devices = [];
  if (!content) return devices;

  const blocks = content.split(/\r?\nDeviceInfo\r?\n/);
  for (let i = 1; i < blocks.length; i++) {
    const block = blocks[i];
    const lines = block.split(/\r?\n/);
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
      if (!line.trim()) continue;
      if (/^HardwareID$/i.test(line.trim())) {
        section = 'hwid';
        continue;
      }
      if (/^CompatibleID$/i.test(line.trim())) {
        section = 'comp';
        continue;
      }
      if (/^(?:Driver|Installed driver)$/i.test(line.trim()) || /^\s{2}Score:/i.test(line)) {
        section = 'drv';
      }

      if (section === 'hwid') {
        const val = line.trim();
        if (val && val !== 'NoID') {
          if (/^(?:Name|Provider|Date|Version|HWID|inf|Score|Signat):/i.test(val)) {
            section = 'drv';
          } else {
            dev.hardwareIds.push(val);
            continue;
          }
        } else {
          continue;
        }
      }

      if (section === 'comp') {
        const val = line.trim();
        if (val && val !== 'NoID') {
          if (/^(?:Name|Provider|Date|Version|HWID|inf|Score|Signat):/i.test(val)) {
            section = 'drv';
          } else {
            dev.compatibleIds.push(val);
            continue;
          }
        } else {
          continue;
        }
      }

      const kv = /^\s*([A-Za-z0-9_]+):?\s+(.*)$/.exec(line);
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

function parseHumanReadableIndexFile(filePath, packFilesSet) {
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

    // New INF block in SDIO -index_hr output:
    //   "**dir\driver.inf" or "  dir\driver.inf (12345 bytes)" or "[dir\driver.inf]"
    let infCandidate = null;
    const starHeader = /^\*\*(.+\.inf)\s*$/i.exec(trimmed);
    const bytesHeader = /^(.+?\.inf)\s+\(\d+\s+bytes\)$/i.exec(trimmed);
    const bracketHeader = /^(?:!!!)?\[([^\]]+\.inf)\]$/i.exec(trimmed);
    if (starHeader) infCandidate = starHeader[1];
    else if (bytesHeader) infCandidate = bytesHeader[1];
    else if (bracketHeader) infCandidate = bracketHeader[1];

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

    // Key-value metadata printed with '    %-28s%s' (space-aligned or '=' delimited)
    const drvVer = /^driverver(?:\s*=\s*|\s+)(.+)$/i.exec(trimmed);
    if (drvVer) {
      const parts = drvVer[1].split(',').map((s) => s.trim());
      if (parts.length >= 2) {
        currentInf.date = parts[0];
        currentInf.isoDate = parseSdioDateToIso(parts[0]);
        currentInf.version = parts[1];
      }
      continue;
    }

    const prov = /^provider(?:\s*=\s*|\s+)(.+)$/i.exec(trimmed);
    if (prov) {
      currentInf.provider = prov[1].trim();
      continue;
    }

    const cls = /^class(?:\s*=\s*|\s+)(.+)$/i.exec(trimmed);
    if (cls) {
      currentInf.driverClass = cls[1].trim();
      continue;
    }

    const cat = /^catalogfile(?:\.ntamd64|\.ntx86|\.nt)?(?:\s*=\s*|\s+)(.+)$/i.exec(trimmed);
    if (cat) {
      if (/\.ntamd64/i.test(trimmed) || !currentInf.catalogFile) {
        currentInf.catalogFile = cat[1].trim();
      }
      if (/\.ntamd64/i.test(trimmed)) currentInf.archHints.add('x64');
      if (/\.ntx86/i.test(trimmed)) currentInf.archHints.add('x86');
      continue;
    }

    const disp = /^driverpackagedisplayname(?:\s*=\s*|\s+)(.+)$/i.exec(trimmed);
    if (disp) {
      currentInf.displayName = disp[1].trim();
      continue;
    }

    // Check architecture hints on section markers like {NTAMD64.10.0}
    if (/ntamd64|amd64/i.test(trimmed)) currentInf.archHints.add('x64');
    if (/ntarm64|arm64/i.test(trimmed)) currentInf.archHints.add('arm64');

    // HWID token inside INF entry
    const hwidMatch = /\b((?:PCI|USB|HDAUDIO|ACPI|BTH(?:HF|LE|MODEM|MS)?|HID|SCSI|IDE|UMB)\\[A-Z0-9_&\\-]{4,})/i.exec(trimmed);
    if (hwidMatch) {
      const cleanId = hwidMatch[1].toUpperCase();
      currentInf.hwids.push(cleanId);
    }
  }

  flushCurrent();
  return entries;
}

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

  configureSdioCfg(status.sdioDir, true);

  const scanRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'patchbay-sdio-scan-'));
  const hrDir = path.join(scanRoot, 'indexes_hr');
  const devListPath = path.join(scanRoot, 'devicelist.txt');
  fs.mkdirSync(hrDir, { recursive: true });

  const runRes = await runSdioScript({
    exePath: status.sdioDir ? status.exePath : '',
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

  // 1. Parse devicelist.txt written by SDIO
  let sdioDevices = [];
  try {
    if (fs.existsSync(devListPath)) {
      const devTxt = fs.readFileSync(devListPath, 'utf8');
      sdioDevices = parseDeviceListText(devTxt);
    }
  } catch {
    // Ignore read error
  }

  // 2. Parse human-readable indexes exported via -index_hr -output_dir
  const packSet = new Set(status.packFiles.map((f) => f.toLowerCase()));
  const exactIndexMap = new Map();
  const baseIndexMap = new Map();

  try {
    const hrFiles = collectFilesRecursive(hrDir, (n) => /\.txt$/i.test(n));
    for (const file of hrFiles) {
      const infEntries = parseHumanReadableIndexFile(file, packSet);
      for (const inf of infEntries) {
        // Filter out ARM64-only or x86-only entries on x64 Windows
        if (inf.archHints.has('arm64') && !inf.archHints.has('x64')) continue;
        if (inf.archHints.has('x86') && !inf.archHints.has('x64') && !/x64|64/i.test(inf.infPath)) continue;

        for (const hwid of inf.hwids) {
          const norm = normalizeHwKey(hwid);
          const base = baseHwKey(hwid);
          if (!exactIndexMap.has(norm)) exactIndexMap.set(norm, []);
          exactIndexMap.get(norm).push({ ...inf, matchedHwid: norm, matchTier: 'exact_hwid' });
          if (base && base !== norm) {
            if (!baseIndexMap.has(base)) baseIndexMap.set(base, []);
            baseIndexMap.get(base).push({ ...inf, matchedHwid: norm, matchTier: 'base_hwid' });
          }
        }
      }
    }
  } catch {
    // Ignore parse error
  }

  // Cleanup scan temp dirs
  try { fs.rmSync(runRes.jobDir, { recursive: true, force: true }); } catch {}
  try { fs.rmSync(scanRoot, { recursive: true, force: true }); } catch {}

  // Map SDIO devicelist entries for quick Expert Mode lookup by normalized HWID or DeviceName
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

    // Collect full HWID search order (from SDIO devicelist HardwareIDs + WMI HardWareID + CompatibleIDs)
    const searchHwids = [];
    if (sdioDev) {
      searchHwids.push(...sdioDev.hardwareIds);
    }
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
      // Exact HWID preferred over base/compatible, then highest version
      const tierRank = { exact_hwid: 3, base_hwid: 2, compatible_id: 1 };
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

async function launchSdioExpertGui(app) {
  const status = getSdioStatus(app);
  if (!status.installed || !status.exePath || !status.sdioDir) {
    return {
      success: false,
      error: 'Snappy Driver Installer Origin executable was not found. Setup or select your SDIO folder first.',
    };
  }
  configureSdioCfg(status.sdioDir, true);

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
        // Fallback via Electron shell.openPath if PowerShell Start-Process fails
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
          // Ignore shell fallback error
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
  compareVersions,
};
