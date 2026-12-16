/**
 * @fileoverview Shared utility helpers for PatchBay's Electron main process.
 *
 * Consolidates low-level operations used by both `electron/main.cjs` and
 * `electron/sdio.cjs` so there is a single source of truth for:
 *   - Resilient HTTP networking (Electron `net.fetch` -> Node `globalThis.fetch`)
 *   - Cryptographic SHA-256 / SHA-1 file & directory manifest hashing
 *   - Archive magic-byte header verification (CAB, ZIP, 7z)
 *   - Recursive directory traversal
 *   - Windows driver version tuple parsing & comparison
 *   - Hardware ID (HWID) normalization & Microsoft Update Catalog key extraction
 *   - Driver date parsing (WMI `/Date(...)/`, `YYYYMMDD`, `MM/DD/YYYY`, ISO)
 *
 * All helpers in this module are pure Node.js (with optional lazy Electron `net`
 * lookup) so they can be unit-tested directly under Vitest without booting Electron.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/**
 * Known binary file magic headers used to validate downloaded driver archives
 * before passing them to extraction tools (`expand.exe`, `Expand-Archive`, `-7z`).
 */
const ARCHIVE_MAGIC = {
  /** Microsoft Cabinet (.cab) magic header: ASCII "MSCF". */
  CAB: Buffer.from([0x4d, 0x53, 0x43, 0x46]),
  /** Standard PKZIP (.zip) local file header: ASCII "PK". */
  ZIP: Buffer.from([0x50, 0x4b]),
  /** 7-Zip (.7z) signature bytes: `37 7A BC AF 27 1C`. */
  SEVEN_Z: Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]),
};

/**
 * Shared Hardware ID prefix patterns for PCI, HDAudio, USB, and Bluetooth buses.
 * Used both for Microsoft Update Catalog search queries and SDIO base-HWID matching.
 */
const HWID_PATTERNS = {
  PCI: /^(PCI\\VEN_[0-9A-F]{4}&DEV_[0-9A-F]{4})/,
  HDAUDIO: /^(HDAUDIO\\FUNC_01&VEN_[0-9A-F]{4}&DEV_[0-9A-F]{4})/,
  USB: /^(USB\\VID_[0-9A-F]{4}&PID_[0-9A-F]{4})/,
  BLUETOOTH: /^(BTH(?:HF|LE|MODEM|MS)?\\[A-Z0-9_&-]+)/,
};

// ---------------------------------------------------------------------------
// Networking Helpers
// ---------------------------------------------------------------------------

/**
 * Lazily retrieves Electron's Chromium-backed `net.fetch` when running inside
 * the Electron main process. Returns `null` when executed under plain Node/Vitest.
 *
 * Preferring `net.fetch` on Windows ensures corporate proxies, OS certificate
 * stores, and TLS inspection certificates work seamlessly.
 *
 * @returns {typeof fetch | null}
 */
function getElectronNetFetch() {
  try {
    const electron = require('electron');
    if (electron && electron.net && typeof electron.net.fetch === 'function') {
      return electron.net.fetch.bind(electron.net);
    }
  } catch {
    // Expected outside the Electron runtime (e.g., Vitest unit tests).
  }
  return null;
}

/**
 * Formats a fetch / network error (including nested `err.cause` codes such as
 * `ECONNREFUSED` or `CERT_HAS_EXPIRED`) into a concise, operator-readable string.
 *
 * @param {unknown} err
 * @returns {string}
 */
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

/**
 * Executes an HTTP request using Electron's `net.fetch` first, automatically
 * falling back to Node's built-in `globalThis.fetch` if `net.fetch` is
 * unavailable or throws a transport error.
 *
 * @param {string} url
 * @param {RequestInit} [options]
 * @returns {Promise<Response>}
 */
async function resilientFetch(url, options = {}) {
  const candidates = [];
  const netFetch = getElectronNetFetch();
  if (netFetch) candidates.push(netFetch);
  if (typeof globalThis.fetch === 'function') candidates.push(globalThis.fetch);

  let lastErr = null;
  for (const fn of candidates) {
    try {
      return await fn(url, options);
    } catch (err) {
      lastErr = err;
    }
  }
  throw new Error(formatNetworkError(lastErr));
}

// ---------------------------------------------------------------------------
// Filesystem, Hashing & Archive Integrity Helpers
// ---------------------------------------------------------------------------

/**
 * Recursively collects all file paths beneath `dir` matching `predicate`.
 * Silently skips unreadable or missing subdirectories so scans remain resilient.
 *
 * @param {string} dir - Root directory to traverse.
 * @param {(fileName: string) => boolean} [predicate] - Optional filename filter.
 * @returns {string[]} Absolute paths of matching files.
 */
function collectFilesRecursive(dir, predicate = () => true) {
  const results = [];
  if (!dir || !fs.existsSync(dir)) return results;

  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile() && predicate(entry.name)) {
        results.push(full);
      }
    }
  }
  return results;
}

/**
 * Streams a file from disk and returns its lowercase hexadecimal cryptographic digest.
 *
 * @param {string} filePath
 * @param {'sha256' | 'sha1'} [algorithm='sha256']
 * @returns {Promise<string>}
 */
function computeFileHash(filePath, algorithm = 'sha256') {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash(algorithm);
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex').toLowerCase()));
    stream.on('error', reject);
  });
}

/**
 * Computes a deterministic SHA-256 manifest digest across every file inside a
 * directory tree. Each file is represented as `<relative-win-path-lowercase>:<sha256>`
 * sorted using ordinal code-point order so the exact same digest is reproduced
 * inside the UAC-elevated PowerShell verification script before `pnputil.exe` runs.
 *
 * @param {string} dirPath
 * @returns {Promise<{ sha256: string, fileCount: number }>}
 */
async function computeDirectoryManifestSha256(dirPath) {
  const files = collectFilesRecursive(dirPath);
  const rootLen = dirPath.endsWith(path.sep) ? dirPath.length : dirPath.length + 1;

  const entries = files.map((full) => ({
    full,
    rel: full.slice(rootLen).replace(/\//g, '\\').toLowerCase(),
  }));

  // Ordinal sort matches PowerShell's `[string]::CompareOrdinal`.
  entries.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));

  const manifestLines = [];
  for (const entry of entries) {
    const digest = await computeFileHash(entry.full, 'sha256');
    manifestLines.push(`${entry.rel}:${digest}`);
  }

  const sha256 = crypto
    .createHash('sha256')
    .update(manifestLines.join('\n'))
    .digest('hex')
    .toLowerCase();

  return { sha256, fileCount: entries.length };
}

/**
 * Validates that a file exists on disk, satisfies optional size bounds, and
 * starts with the expected binary magic signature bytes.
 *
 * @param {string} filePath
 * @param {Buffer} magicBytes
 * @param {{ minBytes?: number, exactBytes?: number }} [opts]
 * @returns {boolean}
 */
function verifyFileMagicHeader(filePath, magicBytes, { minBytes = 0, exactBytes } = {}) {
  if (!filePath || !fs.existsSync(filePath)) return false;
  const st = fs.statSync(filePath);
  if (exactBytes && st.size !== exactBytes) return false;
  if (st.size < Math.max(minBytes, magicBytes.length)) return false;

  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(magicBytes.length);
    const bytesRead = fs.readSync(fd, buf, 0, magicBytes.length, 0);
    return bytesRead === magicBytes.length && buf.equals(magicBytes);
  } finally {
    fs.closeSync(fd);
  }
}

/** Verifies a downloaded Microsoft Cabinet (`.cab`) archive begins with `MSCF`. */
function verifyCabMagicHeader(filePath) {
  return verifyFileMagicHeader(filePath, ARCHIVE_MAGIC.CAB, { minBytes: 4 });
}

/** Verifies a downloaded ZIP archive begins with `PK` and meets minimum size. */
function verifyZipFileHeader(filePath, minBytes = 102400) {
  return verifyFileMagicHeader(filePath, ARCHIVE_MAGIC.ZIP, { minBytes });
}

/** Verifies a downloaded 7-Zip archive begins with `37 7A BC AF 27 1C` and matches expected length. */
function verify7zFileHeader(filePath, expectedLength) {
  return verifyFileMagicHeader(filePath, ARCHIVE_MAGIC.SEVEN_Z, {
    minBytes: 32,
    exactBytes: expectedLength || undefined,
  });
}

// ---------------------------------------------------------------------------
// Security Validation Helpers (URLs, Winget, Torrent Pieces, Elevated Launch)
// ---------------------------------------------------------------------------

/** Official Microsoft Update Catalog CDN host suffixes allowed for `.cab` downloads. */
const TRUSTED_MS_CATALOG_HOST_SUFFIXES = [
  '.windowsupdate.com',
  '.update.microsoft.com',
  '.download.microsoft.com',
  '.delivery.mp.microsoft.com',
];

/**
 * Validates an external URL before passing it to `shell.openExternal`.
 * Enforces HTTPS (and optionally allowlisted `ms-settings:` deep links),
 * rejecting plain `http://`, `file://`, `javascript:`, credentials, and control chars.
 *
 * @param {unknown} rawUrl
 * @param {{ allowMsSettings?: boolean }} [opts]
 * @returns {boolean}
 */
function isSafeExternalUrl(rawUrl, opts = {}) {
  if (typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048 || /[\x00-\x1f\x7f]/.test(trimmed)) return false;

  if (opts.allowMsSettings && /^ms-settings:[a-z0-9-]+$/i.test(trimmed)) {
    return true;
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }

  if (parsed.protocol !== 'https:') return false;
  if (parsed.username || parsed.password) return false;
  if (!parsed.hostname) return false;
  return true;
}

/**
 * Validates that a `.cab` download URL extracted from Microsoft Update Catalog
 * belongs to an official Microsoft CDN domain and upgrades `http://` to `https://`.
 *
 * @param {unknown} rawUrl
 * @returns {{ valid: boolean, httpsUrl?: string }}
 */
function normalizeTrustedMicrosoftCatalogCabUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return { valid: false };
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048 || /[\x00-\x1f\x7f]/.test(trimmed)) {
    return { valid: false };
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { valid: false };
  }
  if (parsed.username || parsed.password) {
    return { valid: false };
  }

  const host = parsed.hostname.toLowerCase();
  const isTrustedHost = TRUSTED_MS_CATALOG_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix));
  if (!isTrustedHost) {
    return { valid: false };
  }
  if (!/\.cab$/i.test(parsed.pathname)) {
    return { valid: false };
  }

  parsed.protocol = 'https:';
  return { valid: true, httpsUrl: parsed.toString() };
}

/**
 * Parses and strictly validates a `winget` upgrade/install command so only an
 * explicit package ID (no extra flags, shell metacharacters, or custom sources)
 * can be launched.
 *
 * @param {unknown} rawCommand
 * @returns {{ action: 'upgrade' | 'install', packageId: string } | null}
 */
function parseSafeWingetCommand(rawCommand) {
  if (typeof rawCommand !== 'string') return null;
  const trimmed = rawCommand.trim();
  const match = /^winget\s+(upgrade|install)\s+(?:--id\s+)?([A-Za-z0-9][A-Za-z0-9._-]{2,127})$/i.exec(
    trimmed
  );
  if (!match) return null;
  const action = match[1].toLowerCase();
  const packageId = match[2];
  if (!packageId.includes('.')) return null;
  return {
    action: action === 'upgrade' ? 'upgrade' : 'install',
    packageId,
  };
}

/**
 * Cryptographically verifies all BitTorrent v1 SHA-1 pieces that fall strictly
 * within a single downloaded file's byte range `[fileOffset, fileOffset + fileLength)`.
 *
 * @param {string} filePath
 * @param {number} fileOffset
 * @param {number} fileLength
 * @param {number} pieceLength
 * @param {Buffer} piecesBuf
 * @returns {{ ok: boolean, verifiedPieces: number, totalInteriorPieces: number, failedPieceIndex?: number }}
 */
function verifyTorrentFileInteriorPieces(filePath, fileOffset, fileLength, pieceLength, piecesBuf) {
  if (
    !filePath ||
    !fs.existsSync(filePath) ||
    !Number.isFinite(fileOffset) ||
    fileOffset < 0 ||
    !Number.isFinite(fileLength) ||
    fileLength <= 0 ||
    !Number.isFinite(pieceLength) ||
    pieceLength <= 0 ||
    !Buffer.isBuffer(piecesBuf) ||
    piecesBuf.length < 20
  ) {
    return { ok: false, verifiedPieces: 0, totalInteriorPieces: 0 };
  }

  const stat = fs.statSync(filePath);
  if (stat.size !== fileLength) {
    return { ok: false, verifiedPieces: 0, totalInteriorPieces: 0 };
  }

  const firstPiece = Math.ceil(fileOffset / pieceLength);
  const lastPieceExclusive = Math.floor((fileOffset + fileLength) / pieceLength);
  const maxPiecesInBuf = Math.floor(piecesBuf.length / 20);
  const endPiece = Math.min(lastPieceExclusive, maxPiecesInBuf);

  if (endPiece <= firstPiece) {
    return { ok: true, verifiedPieces: 0, totalInteriorPieces: 0 };
  }

  const totalInteriorPieces = endPiece - firstPiece;
  const fd = fs.openSync(filePath, 'r');
  const buf = Buffer.allocUnsafe(pieceLength);
  let verifiedPieces = 0;

  try {
    for (let pieceIdx = firstPiece; pieceIdx < endPiece; pieceIdx++) {
      const localOffset = pieceIdx * pieceLength - fileOffset;
      let totalRead = 0;
      while (totalRead < pieceLength) {
        const n = fs.readSync(fd, buf, totalRead, pieceLength - totalRead, localOffset + totalRead);
        if (n <= 0) {
          return { ok: false, verifiedPieces, totalInteriorPieces, failedPieceIndex: pieceIdx };
        }
        totalRead += n;
      }

      const actualDigest = crypto.createHash('sha1').update(buf).digest();
      const expectedDigest = piecesBuf.subarray(pieceIdx * 20, pieceIdx * 20 + 20);
      if (!actualDigest.equals(expectedDigest)) {
        return { ok: false, verifiedPieces, totalInteriorPieces, failedPieceIndex: pieceIdx };
      }
      verifiedPieces++;
    }
  } finally {
    fs.closeSync(fd);
  }

  return { ok: true, verifiedPieces, totalInteriorPieces };
}

/**
 * Builds a PowerShell bootstrapper script (to be passed via `-EncodedCommand`
 * to an elevated `powershell.exe`) that verifies the SHA-256 hash of `scriptPath`
 * and every companion file (such as `config.json`) immediately before executing
 * the script under Administrator privileges — eliminating `%TEMP%` TOCTOU races.
 *
 * @param {string} scriptPath
 * @param {string} expectedScriptSha256
 * @param {Array<{ path: string, sha256: string }>} [companionFiles=[]]
 * @returns {string}
 */
function buildVerifiedElevatedBootstrapScript(scriptPath, expectedScriptSha256, companionFiles = []) {
  const esc = (s) => String(s || '').replace(/'/g, "''");
  const checks = [
    { path: scriptPath, sha256: String(expectedScriptSha256 || '').toLowerCase() },
    ...companionFiles.map((f) => ({
      path: f.path,
      sha256: String(f.sha256 || '').toLowerCase(),
    })),
  ];

  const lines = ["$ErrorActionPreference = 'Stop'"];
  for (const item of checks) {
    lines.push(
      `if ((Get-FileHash -LiteralPath '${esc(item.path)}' -Algorithm SHA256).Hash.ToLowerInvariant() -ne '${esc(item.sha256)}') { [Console]::Error.WriteLine('Integrity verification failed before elevated execution.'); exit 87 }`
    );
  }
  lines.push(`& '${esc(scriptPath)}'`);
  lines.push('exit $LASTEXITCODE');
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Driver Version, Hardware ID & Date Helpers
// ---------------------------------------------------------------------------

/**
 * Parses a dotted numeric Windows driver version string into an integer tuple.
 *
 * @param {string} version
 * @param {number} [minParts=2] - Minimum dotted segments required (2 for SDIO, 3 for MS Catalog).
 * @returns {number[] | null}
 */
function parseVersionTuple(version, minParts = 2) {
  if (!version || typeof version !== 'string') return null;
  const clean = version.trim();
  const re = minParts >= 3 ? /^\d+(?:\.\d+){2,3}$/ : /^\d+(?:\.\d+){1,3}$/;
  if (!re.test(clean)) return null;
  return clean.split('.').map((n) => parseInt(n, 10));
}

/**
 * Compares two 2-to-4-part Windows driver version strings numerically.
 * Missing trailing segments are zero-padded (e.g., `1.2` equals `1.2.0.0`).
 *
 * @param {string} a
 * @param {string} b
 * @param {number} [minParts=2]
 * @returns {-1 | 0 | 1} `1` if `a > b`, `-1` if `a < b`, `0` if equal or invalid.
 */
function compareVersions(a, b, minParts = 2) {
  const va = parseVersionTuple(a, minParts);
  const vb = parseVersionTuple(b, minParts);
  if (!va || !vb) return 0;
  for (let i = 0; i < 4; i++) {
    const na = va[i] || 0;
    const nb = vb[i] || 0;
    if (na > nb) return 1;
    if (na < nb) return -1;
  }
  return 0;
}

/**
 * Normalizes a Windows PnP Hardware ID to uppercase trimmed form.
 *
 * @param {string} hw
 * @returns {string}
 */
function normalizeHwKey(hw) {
  if (!hw) return '';
  return String(hw).toUpperCase().trim();
}

/**
 * Extracts a canonical base Hardware ID (stripping `&SUBSYS_` / `&REV_` suffixes)
 * so vendor+device matches succeed across OEM subsystem variations.
 *
 * @param {string} hw
 * @returns {string}
 */
function baseHwKey(hw) {
  const upper = normalizeHwKey(hw);
  const pci = HWID_PATTERNS.PCI.exec(upper);
  if (pci) return pci[1];
  const hda = HWID_PATTERNS.HDAUDIO.exec(upper);
  if (hda) return hda[1];
  const usb = HWID_PATTERNS.USB.exec(upper);
  if (usb) return usb[1];
  return upper.split('&SUBSYS_')[0].split('&REV_')[0];
}

/**
 * Extracts a queryable Microsoft Update Catalog search key from a raw Hardware ID.
 * Returns `null` for generic/virtual ACPI or software device IDs that produce
 * noisy false positives in Microsoft Update Catalog search results.
 *
 * @param {string} hwId
 * @returns {string | null}
 */
function extractCatalogQueryKey(hwId) {
  if (!hwId || typeof hwId !== 'string') return null;
  const upper = hwId.toUpperCase().trim();
  const pci = HWID_PATTERNS.PCI.exec(upper);
  if (pci) return pci[1];
  const hda = HWID_PATTERNS.HDAUDIO.exec(upper);
  if (hda) return hda[1];
  const usb = HWID_PATTERNS.USB.exec(upper);
  if (usb) return usb[1];
  const bth = HWID_PATTERNS.BLUETOOTH.exec(upper);
  if (bth) return bth[1].split('&REV_')[0];
  return null;
}

/**
 * Parses a driver date from WMI JSON (`/Date(ms)/`), CIM compact (`YYYYMMDD`),
 * US slash (`MM/DD/YYYY`), or ISO-8601 format into UTC epoch milliseconds.
 *
 * @param {unknown} rawDate
 * @returns {number} Epoch milliseconds, or `NaN` if unparseable.
 */
function parseDriverDateMs(rawDate) {
  if (!rawDate) return NaN;
  const str = String(rawDate).trim();
  const msMatch = /\/Date\((\d+)\)\//.exec(str);
  if (msMatch) return Number(msMatch[1]);
  if (/^\d{8}/.test(str)) {
    return Date.parse(`${str.slice(0, 4)}-${str.slice(4, 6)}-${str.slice(6, 8)}`);
  }
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(str);
  if (us) {
    return Date.UTC(Number(us[3]), Number(us[1]) - 1, Number(us[2]));
  }
  return Date.parse(str);
}

/**
 * Formats an SDIO / INF date string (typically `MM/DD/YYYY`) to ISO `YYYY-MM-DD`.
 *
 * @param {unknown} rawDate
 * @returns {string}
 */
function formatDriverDateIso(rawDate) {
  if (!rawDate) return 'Unknown';
  const str = String(rawDate).trim();
  const mdy = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(str);
  if (mdy) {
    return `${mdy[3]}-${mdy[1].padStart(2, '0')}-${mdy[2].padStart(2, '0')}`;
  }
  if (/^\d{4}-\d{2}-\d{2}/.test(str)) return str.slice(0, 10);
  const ms = parseDriverDateMs(str);
  if (!Number.isNaN(ms)) return new Date(ms).toISOString().split('T')[0];
  return str;
}

/**
 * Normalizes a Windows or POSIX filesystem path for case-insensitive comparison.
 *
 * @param {unknown} rawPath
 * @returns {string}
 */
function normalizeComparePath(rawPath) {
  if (!rawPath || typeof rawPath !== 'string') return '';
  let normalized = path.resolve(rawPath).replace(/\//g, '\\');
  if (normalized.length > 3 && normalized.endsWith('\\')) {
    normalized = normalized.replace(/\\+$/, '');
  }
  return normalized.toLowerCase();
}

/**
 * Returns `true` when a raw path contains null bytes, `..` traversal segments,
 * or UNC network prefixes (`\\server\share`).
 *
 * @param {unknown} rawPath
 * @returns {boolean}
 */
function hasUnsafePathSyntax(rawPath) {
  if (typeof rawPath !== 'string') return true;
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.includes('\0')) return true;
  if (/^\\\\/.test(trimmed)) return true;
  const segments = trimmed.split(/[\\/]+/);
  if (segments.some((seg) => seg === '..')) return true;
  return false;
}

/**
 * Unwraps PowerShell `ConvertTo-Json` outputs (which collapse 1-element arrays
 * into plain objects) into a consistent JS array.
 *
 * @template T
 * @param {T | T[] | null | undefined} raw
 * @returns {T[]}
 */
function toArray(raw) {
  if (Array.isArray(raw)) return raw;
  if (raw && typeof raw === 'object') return [raw];
  return [];
}

/**
 * Incrementally reads newly appended UTF-8 bytes from `filePath` starting at
 * `byteOffset`, avoiding re-reading the entire file on every log-polling tick.
 *
 * @param {string} filePath
 * @param {number} [byteOffset=0]
 * @returns {{ chunk: string, nextOffset: number }}
 */
function readFileDeltaUtf8(filePath, byteOffset = 0) {
  if (!filePath || !fs.existsSync(filePath)) {
    return { chunk: '', nextOffset: byteOffset };
  }
  const st = fs.statSync(filePath);
  const start = Math.max(0, byteOffset);
  if (st.size <= start) {
    return { chunk: '', nextOffset: st.size < start ? st.size : start };
  }
  const len = st.size - start;
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.allocUnsafe(len);
    const bytesRead = fs.readSync(fd, buf, 0, len, start);
    return {
      chunk: buf.subarray(0, bytesRead).toString('utf8'),
      nextOffset: start + bytesRead,
    };
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Executes a PowerShell script via UTF-16LE Base64 `-EncodedCommand` so arbitrary
 * paths or Unicode names cannot break shell quoting. Never rejects; callers inspect
 * `{ error, stdout, stderr }`.
 *
 * @param {string} script
 * @param {{ timeoutMs?: number, maxBuffer?: number }} [opts]
 * @returns {Promise<{ error: Error | null, stdout: string, stderr: string }>}
 */
function execPowerShellEncoded(script, opts = {}) {
  const timeoutMs = typeof opts.timeoutMs === 'number' && opts.timeoutMs > 0 ? opts.timeoutMs : 35000;
  const maxBuffer = typeof opts.maxBuffer === 'number' && opts.maxBuffer > 0 ? opts.maxBuffer : 32 * 1024 * 1024;

  return new Promise((resolve) => {
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    execFile(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      { maxBuffer, windowsHide: true, timeout: timeoutMs },
      (error, stdout, stderr) => {
        resolve({
          error,
          stdout: (stdout || '').replace(/^\uFEFF/, '').trim(),
          stderr: (stderr || '').trim(),
        });
      }
    );
  });
}

/**
 * Runs a PowerShell script non-elevated via `-EncodedCommand` and parses its JSON stdout.
 *
 * @param {string} script
 * @param {{
 *   timeoutMs?: number,
 *   maxBuffer?: number,
 *   failMessage?: string,
 *   emptyMessage?: string,
 *   parseMessage?: string
 * }} [opts]
 * @returns {Promise<object>}
 */
async function execPowerShellJson(script, opts = {}) {
  const { error, stdout, stderr } = await execPowerShellEncoded(script, opts);
  if (error) {
    throw new Error((stderr || error.message || opts.failMessage || 'PowerShell execution failed.').trim());
  }
  if (!stdout) {
    throw new Error(opts.emptyMessage || 'Windows returned no output.');
  }
  try {
    return JSON.parse(stdout);
  } catch {
    throw new Error(opts.parseMessage || "Couldn't parse JSON output from Windows.");
  }
}

module.exports = {
  BROWSER_UA,
  ARCHIVE_MAGIC,
  HWID_PATTERNS,
  getElectronNetFetch,
  formatNetworkError,
  resilientFetch,
  collectFilesRecursive,
  computeFileHash,
  computeDirectoryManifestSha256,
  verifyFileMagicHeader,
  verifyCabMagicHeader,
  verifyZipFileHeader,
  verify7zFileHeader,
  isSafeExternalUrl,
  normalizeTrustedMicrosoftCatalogCabUrl,
  parseSafeWingetCommand,
  verifyTorrentFileInteriorPieces,
  buildVerifiedElevatedBootstrapScript,
  parseVersionTuple,
  compareVersions,
  normalizeHwKey,
  baseHwKey,
  extractCatalogQueryKey,
  parseDriverDateMs,
  formatDriverDateIso,
  normalizeComparePath,
  hasUnsafePathSyntax,
  toArray,
  readFileDeltaUtf8,
  execPowerShellEncoded,
  execPowerShellJson,
};
