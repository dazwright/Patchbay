const fs = require('fs');
const path = require('path');
const os = require('os');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const { execFile, spawn } = require('child_process');

const OFFICIAL_SDIO_PAGE = 'https://www.glenn.delahoy.com/snappy-driver-installer-origin/';
const FALLBACK_SDIO_ZIP = 'https://www.glenn.delahoy.com/downloads/sdio/SDIO_2.0.8.891.zip';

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
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 9000);
  try {
    const res = await fetch(OFFICIAL_SDIO_PAGE, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
      signal: controller.signal,
    });
    if (!res.ok) return FALLBACK_SDIO_ZIP;
    const html = await res.text();
    const match = /https?:\/\/www\.glenn\.delahoy\.com\/downloads\/sdio\/SDIO_[^"'\s<>]+\.zip/i.exec(html) ||
      /(\/downloads\/sdio\/SDIO_[^"'\s<>]+\.zip)/i.exec(html);
    if (match) {
      return match[0].startsWith('http') ? match[0] : `https://www.glenn.delahoy.com${match[1]}`;
    }
  } catch {
    // Fallback to known latest URL
  } finally {
    clearTimeout(timeout);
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

async function syncSdioIndexes(app, emitProgress) {
  const status = getSdioStatus(app);
  if (!status.installed || !status.exePath || !status.sdioDir) {
    throw new Error('Snappy Driver Installer Origin (SDIO) is not installed yet.');
  }

  configureSdioCfg(status.sdioDir, true);
  const beforeMap = getIndexSnapshot(status.indexesDir);

  if (emitProgress) {
    emitProgress({
      type: 'step',
      message: 'Checking for new SDIO DriverPack indexes (activetorrent 0 -> checkupdates -> get indexes)...',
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
    timeoutMs: 140000,
    onLogLine: (line) => {
      if (emitProgress) emitProgress({ type: 'log', message: `[SDIO] ${line}` });
    },
  });

  try {
    fs.rmSync(res.jobDir, { recursive: true, force: true });
  } catch {
    // Ignore cleanup error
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

  const failed = res.logs.some((l) => /indexes download failed|download failed|error/i.test(l)) && finalStatus.indexCount === 0;
  return {
    success: finalStatus.indexCount > 0 && !failed,
    newPacksFound: updatedIndexFiles.length > 0,
    updatedIndexFiles,
    status: finalStatus,
    logs: res.logs,
    error: finalStatus.indexCount === 0
      ? 'SDIO could not download DriverPack indexes (BitTorrent/tracker may be blocked on this network). You can point PatchBay to an offline SDIO folder.'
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

  const existing = getSdioStatus(app);
  let targetDir = existing.sdioDir || path.join(app.getPath('userData'), 'sdio');
  fs.mkdirSync(targetDir, { recursive: true });

  if (!existing.installed) {
    const zipUrl = await resolveLatestSdioZipUrl();
    if (emitProgress) {
      emitProgress({ type: 'step', message: `Downloading official SDIO package (${path.basename(zipUrl)})...` });
    }

    const zipPath = path.join(os.tmpdir(), `patchbay-sdio-${Date.now()}.zip`);
    const dlRes = await fetch(zipUrl, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
    });
    if (!dlRes.ok || !dlRes.body) {
      throw new Error(`Failed to download SDIO archive (HTTP ${dlRes.status}).`);
    }

    await pipeline(Readable.fromWeb(dlRes.body), fs.createWriteStream(zipPath));

    if (emitProgress) {
      emitProgress({ type: 'step', message: `Extracting SDIO to ${targetDir}...` });
    }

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
    return syncSdioIndexes(app, emitProgress);
  }

  return {
    success: true,
    status: getSdioStatus(app),
    logs: ['SDIO installation verified and Expert Mode enabled in sdio.cfg.'],
  };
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

function launchSdioExpertGui(app) {
  const status = getSdioStatus(app);
  if (!status.installed || !status.exePath || !status.sdioDir) {
    return false;
  }
  configureSdioCfg(status.sdioDir, true);
  spawn(status.exePath, ['-expertmode', '-showdrpnames1'], {
    cwd: status.sdioDir,
    detached: true,
    stdio: 'ignore',
  }).unref();
  return true;
}

module.exports = {
  getSdioStatus,
  saveSettings,
  configureSdioCfg,
  setupSdio,
  syncSdioIndexes,
  autoCheckSdioPacks,
  runSdioExpertScan,
  launchSdioExpertGui,
  compareVersions,
};
