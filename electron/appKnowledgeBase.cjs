/**
 * @fileoverview Offline curated knowledge base and layered plain-English
 * explanation engine for Section 4 (Installed Apps Manager).
 *
 * Operates 100% offline with zero network calls or telemetry. Evaluates each
 * discovered Windows program through three deterministic layers:
 *   1. Curated offline dictionary covering OS-critical packages, shared runtimes,
 *      hardware/driver suites, OEM bloatware/trials, and popular user apps.
 *   2. Windows PE binary (`FileDescription`) & registry metadata fallback.
 *   3. Honest unknown-app fallback advising the user before removal.
 */

// ---------------------------------------------------------------------------
// Curated Offline Ruleset
// ---------------------------------------------------------------------------

/**
 * Ordered classification rules. More specific / higher-protection rules appear
 * earlier so OS components, shared runtimes, and driver suites are never
 * accidentally downgraded to `safe_to_remove`.
 */
const CURATED_APP_RULES = [
  // ── System Critical (Protected by default) ────────────────────────────────
  {
    ruleName: 'windows-store-core',
    appxPattern:
      /^(Microsoft\.WindowsStore|Microsoft\.DesktopAppInstaller|Microsoft\.StorePurchaseApp|Microsoft\.Services\.Store\.Engagement)/i,
    category: 'system',
    safetyTier: 'system_critical',
    summary: 'Core Microsoft Store component used by Windows to install and update built-in apps.',
    removalImpact:
      'Removing this can break Microsoft Store downloads, Winget, and built-in Windows app updates.',
  },
  {
    ruleName: 'windows-security-core',
    namePattern: /^(Windows Security|Microsoft Defender|Windows Defender)/i,
    appxPattern: /^(Microsoft\.SecHealthUI|Microsoft\.Windows\.SecHealthUI)/i,
    category: 'security',
    safetyTier: 'system_critical',
    summary: 'Built-in Windows Security interface for antivirus, firewall, and device protection.',
    removalImpact:
      'Required by Windows to manage virus protection and security alerts. Do not remove.',
  },
  {
    ruleName: 'windows-shell-core',
    appxPattern:
      /^(Microsoft\.Windows\.(ShellExperienceHost|StartMenuExperienceHost|Search|CloudExperienceHost|ContentDeliveryManager|OOBENetwork|AssignedAccessLockApp|SecHealthUI)|MicrosoftWindows\.Client\.|Windows\.(CBSPreview|PrintDialog)|Microsoft\.AAD\.BrokerPlugin|Microsoft\.AccountsControl|Microsoft\.BioEnrollment|Microsoft\.LockApp|Microsoft\.CredDialogHost|Microsoft\.ECApp|Microsoft\.Win32WebViewHost)/i,
    category: 'system',
    safetyTier: 'system_critical',
    summary: 'Core Windows interface component powering the Start menu, sign-in, or system dialogs.',
    removalImpact:
      'Removing core Windows shell packages can prevent the Start menu, taskbar, or Windows sign-in from working properly.',
  },
  {
    ruleName: 'windows-edge-core',
    namePattern: /^Microsoft Edge(\s|$)(?!WebView2)/i,
    publisherPattern: /Microsoft/i,
    category: 'browser',
    safetyTier: 'system_critical',
    summary: 'Microsoft’s built-in Windows web browser and update service.',
    removalImpact:
      'Several Windows settings pages and built-in features rely on Microsoft Edge. Leave installed unless you intentionally use Expert override.',
  },
  {
    ruleName: 'windows-appx-framework',
    appxPattern:
      /^(Microsoft\.VCLibs|Microsoft\.UI\.Xaml|Microsoft\.NET\.Native|Microsoft\.WindowsAppRuntime|Microsoft\.DirectXRuntime|Microsoft\.WinJS)/i,
    category: 'runtime',
    safetyTier: 'system_critical',
    summary: 'Shared Microsoft Store framework library required by installed Store apps.',
    removalImpact:
      'Removing Store framework libraries can stop multiple built-in and Store apps from opening.',
  },

  // ── Shared Runtimes (Loud warning) ────────────────────────────────────────
  {
    ruleName: 'vcpp-redistributable',
    namePattern: /Microsoft Visual C\+\+.*Redistributable/i,
    category: 'runtime',
    safetyTier: 'shared_runtime',
    summary:
      'Shared Microsoft C++ code library used behind the scenes by many Windows apps and PC games.',
    removalImpact:
      'Removing this often causes games and desktop apps to fail with "VCRUNTIME140.dll / MSVCP140.dll missing" errors. Keep installed.',
  },
  {
    ruleName: 'dotnet-runtime',
    namePattern: /Microsoft\s+(\.NET|Windows Desktop Runtime|ASP\.NET Core)/i,
    category: 'runtime',
    safetyTier: 'shared_runtime',
    summary:
      'Shared Microsoft .NET runtime required to run modern Windows desktop and developer apps.',
    removalImpact:
      'Removing this can prevent installed .NET apps and utilities from starting until reinstalled.',
  },
  {
    ruleName: 'webview2-runtime',
    namePattern: /Microsoft Edge WebView2 Runtime/i,
    category: 'runtime',
    safetyTier: 'shared_runtime',
    summary:
      'Shared Windows web-rendering engine embedded inside apps like Microsoft 365, Teams, and Windows Widgets.',
    removalImpact:
      'Many desktop apps rely on WebView2 to display their interface. Removing it can break those apps.',
  },
  {
    ruleName: 'graphics-runtime-libs',
    namePattern: /^(Vulkan Run ?Time Libraries|DirectX|OpenAL|OpenCL|Microsoft XNA Framework)/i,
    category: 'runtime',
    safetyTier: 'shared_runtime',
    summary: 'Shared graphics or audio library used by PC games and 3D applications.',
    removalImpact:
      'Removing shared graphics/audio runtimes can stop games or creative apps from launching.',
  },
  {
    ruleName: 'java-runtime',
    namePattern: /^(Java\b|Eclipse Temurin|AdoptOpenJDK|OpenJDK|Oracle JDK)/i,
    category: 'runtime',
    safetyTier: 'shared_runtime',
    summary: 'Java runtime environment needed by Java-based desktop tools and games (such as Minecraft mods).',
    removalImpact:
      'Only remove if you are sure none of your apps or games require Java.',
  },
  {
    ruleName: 'python-node-runtime',
    namePattern: /^(Python\s+\d|Node\.js\b)/i,
    category: 'runtime',
    safetyTier: 'shared_runtime',
    summary: 'Programming runtime used by developer tools, scripts, and local apps.',
    removalImpact:
      'Scripts, developer tools, or local utilities built on this runtime will stop working if removed.',
  },

  // ── Driver Suites & Hardware Companions (Cross-linked to Drivers) ─────────
  {
    ruleName: 'nvidia-driver-suite',
    namePattern:
      /^NVIDIA\s+(Graphics Driver|App|GeForce Experience|PhysX|HD Audio|USBC Driver|FrameView|Broadcast|Control Panel)/i,
    publisherPattern: /NVIDIA/i,
    category: 'driver_suite',
    safetyTier: 'driver_suite',
    matchedDriverHint: 'NVIDIA',
    summary:
      'NVIDIA graphics driver or companion utility that controls display output, 3D performance, and GPU features.',
    removalImpact:
      'Uninstalling the core NVIDIA Graphics Driver can reset your display resolution until a driver is reinstalled. Companion apps like GeForce Experience are optional.',
  },
  {
    ruleName: 'amd-driver-suite',
    namePattern: /^AMD\s+(Software|Chipset|Ryzen Master|Radeon|Install Manager|Bug Report)/i,
    publisherPattern: /Advanced Micro Devices|AMD/i,
    category: 'driver_suite',
    safetyTier: 'driver_suite',
    matchedDriverHint: 'AMD',
    summary:
      'AMD graphics or motherboard chipset driver suite managing your processor, PCIe bus, or Radeon GPU.',
    removalImpact:
      'Removing AMD driver software can reduce graphics or chipset performance and disable Radeon settings.',
  },
  {
    ruleName: 'intel-driver-suite',
    namePattern:
      /^Intel(\(R\)|®)?\s+(Graphics|Driver & Support|Wireless|PROSet|Bluetooth|Chipset|Management Engine|Rapid Storage|Dynamic Tuning|Killer)/i,
    publisherPattern: /Intel/i,
    category: 'driver_suite',
    safetyTier: 'driver_suite',
    matchedDriverHint: 'Intel',
    summary:
      'Intel hardware driver or companion utility for Wi-Fi, Bluetooth, integrated graphics, or motherboard chipset.',
    removalImpact:
      'Removing Intel hardware software may disable Wi-Fi, Bluetooth, or display controls until drivers are reinstalled.',
  },
  {
    ruleName: 'realtek-driver-suite',
    namePattern: /^Realtek\s+(High Definition Audio|Audio|USB Audio|Ethernet|PCIe|Wireless|Card Reader)/i,
    publisherPattern: /Realtek/i,
    category: 'driver_suite',
    safetyTier: 'driver_suite',
    matchedDriverHint: 'Realtek',
    summary: 'Realtek audio or network hardware driver and control utility.',
    removalImpact:
      'Removing Realtek drivers can cause speakers, microphones, or wired Ethernet to fall back to basic Windows drivers.',
  },
  {
    ruleName: 'peripheral-driver-suite',
    namePattern:
      /^(Logitech G HUB|Logi Options\+?|Razer Synapse|Corsair iCUE|SteelSeries GG|DisplayLink|Wacom Tablet)/i,
    category: 'driver_suite',
    safetyTier: 'driver_suite',
    matchedDriverHint: 'USB',
    summary:
      'Companion software for mice, keyboards, headsets, or docks (handles lighting, macros, and firmware).',
    removalImpact:
      'Your device will still work for basic input, but custom DPI profiles, macros, and RGB lighting controls will stop.',
  },

  // ── OEM Utilities & Bloatware (Safe / Recommended to review) ──────────────
  {
    ruleName: 'mcafee-bloatware',
    namePattern: /McAfee/i,
    publisherPattern: /McAfee/i,
    category: 'bloatware',
    safetyTier: 'bloatware_oem',
    summary:
      'Preinstalled McAfee antivirus or browser add-on commonly bundled with new Windows PCs.',
    removalImpact:
      'Safe to remove if you use built-in Windows Security (which activates automatically once third-party antivirus is removed) or another antivirus.',
  },
  {
    ruleName: 'norton-avast-trial',
    namePattern: /^(Norton\s*(360|Security|AntiVirus|Utilities)|Avast\s+Free|AVG\s+AntiVirus)/i,
    category: 'bloatware',
    safetyTier: 'bloatware_oem',
    summary: 'Third-party antivirus suite often preinstalled as a trial on new PCs.',
    removalImpact:
      'Safe to remove if you do not pay for it — Windows Security will protect your PC automatically.',
  },
  {
    ruleName: 'oem-asus-suite',
    namePattern: /^(Armoury Crate|MyASUS|ASUS\s+(Framework|Live Update|GiftBox|GameFirst|Aura))/i,
    category: 'oem_utility',
    safetyTier: 'bloatware_oem',
    summary: 'ASUS manufacturer utility for PC promos, fan profiles, and RGB lighting.',
    removalImpact:
      'Safe to remove if you do not use ASUS fan or RGB controls; Windows runs fine without it.',
  },
  {
    ruleName: 'oem-msi-suite',
    namePattern: /^(MSI Center|Dragon Center|MSI\s+(SDK|Companion|True Color)|Nahimic)/i,
    category: 'oem_utility',
    safetyTier: 'bloatware_oem',
    summary: 'MSI manufacturer utility bundled for lighting, audio effects, or system monitoring.',
    removalImpact:
      'Safe to remove if you do not actively use MSI profiles or Nahimic audio effects.',
  },
  {
    ruleName: 'oem-dell-hp-lenovo-acer',
    namePattern:
      /^(Dell\s+(SupportAssist|Digital Delivery|Optimizer|Customer Connect|Update)|HP\s+(Support Assistant|Smart|JumpStarts|Documentation|System Event|Audio Switch|Wolf)|OMEN Gaming Hub|Lenovo\s+(Vantage|Now|Welcome|Utility)|Acer\s+(Care Center|Jumpstart|Collection|Portal)|Gigabyte Control Center)/i,
    category: 'oem_utility',
    safetyTier: 'bloatware_oem',
    summary: 'Manufacturer helper app preinstalled by your PC maker for warranty promos and diagnostics.',
    removalImpact:
      'Safe to remove if you do not use your PC maker’s support portal. Does not affect Windows stability.',
  },
  {
    ruleName: 'store-bloatware-games-promos',
    namePattern:
      /^(Candy Crush|Microsoft Solitaire|Microsoft News|Bing News|Bing Weather|Clipchamp|Microsoft Tips|Get Started|WildTangent|Dropbox Promotion|TikTok|Disney\+|Amazon Prime Video|LinkedIn|Facebook|Instagram|Spotify Music.*Preinstall)/i,
    appxPattern:
      /(CandyCrush|MicrosoftSolitaireCollection|BingNews|BingWeather|Clipchamp\.Clipchamp|Getstarted|Microsoft\.People|Microsoft\.549981C3F5F10|Microsoft\.Todos|LinkedInforWindows)/i,
    category: 'bloatware',
    safetyTier: 'bloatware_oem',
    summary: 'Preinstalled promotional app, casual game, or news widget bundled with Windows.',
    removalImpact:
      'Completely safe to remove. You can always reinstall it free from the Microsoft Store later.',
  },
  {
    ruleName: 'pc-optimizer-bloatware',
    namePattern: /^(CCleaner|Driver Booster|Driver Easy|IObit|PC App Store|WinZip\b)/i,
    category: 'bloatware',
    safetyTier: 'bloatware_oem',
    summary: 'Third-party cleaner or bundled trial utility that frequently runs background ads or upsells.',
    removalImpact: 'Safe to remove. PatchBay and built-in Windows tools cover these tasks cleanly.',
  },

  // ── Popular User Apps (Safe to remove) ────────────────────────────────────
  {
    ruleName: 'web-browsers',
    namePattern: /^(Google Chrome|Mozilla Firefox|Brave|Opera|Vivaldi|Arc\b)/i,
    category: 'browser',
    safetyTier: 'safe_to_remove',
    summary: 'Web browser for browsing websites, bookmarks, and extensions.',
    removalImpact:
      'Safe to remove as long as you have another browser (like Edge) available. Synced bookmarks remain in your account.',
  },
  {
    ruleName: 'chat-and-meetings',
    namePattern: /^(Discord|Slack|Zoom|Microsoft Teams|Telegram|WhatsApp|Signal|Skype)/i,
    category: 'communication',
    safetyTier: 'safe_to_remove',
    summary: 'Voice, chat, or video-calling application.',
    removalImpact:
      'Safe to remove. Your messages and account history are stored in the cloud, not deleted from your account.',
  },
  {
    ruleName: 'game-launchers',
    namePattern:
      /^(Steam\b|Epic Games Launcher|EA app|Origin\b|Ubisoft Connect|Battle\.net|GOG Galaxy|Xbox\b|Minecraft Launcher|Roblox|Riot Client)/i,
    category: 'gaming',
    safetyTier: 'safe_to_remove',
    summary: 'PC game store and launcher used to download, update, and play games.',
    removalImpact:
      'Safe to remove, though uninstalling a game launcher may also remove locally downloaded games in its library folder. Purchases stay on your account.',
  },
  {
    ruleName: 'media-and-creative',
    namePattern:
      /^(Spotify|VLC media player|OBS Studio|GIMP|Blender|Audacity|Adobe\s+(Creative Cloud|Photoshop|Premiere|After Effects|Illustrator|Acrobat)|Figma|DaVinci Resolve|iTunes|HandBrake|Paint\.NET)/i,
    category: 'media',
    safetyTier: 'safe_to_remove',
    summary: 'Media playback, audio/video editing, streaming, or graphic design app.',
    removalImpact:
      'Safe to remove. Your saved projects, music, and media files in Documents or Videos are not deleted.',
  },
  {
    ruleName: 'productivity-and-utilities',
    namePattern:
      /^(Microsoft 365|Microsoft Office|Notion|Obsidian|LibreOffice|7-Zip|WinRAR|Notepad\+\+|Everything\b|Dropbox\b|Google Drive|Microsoft OneDrive|Bitwarden|1Password|KeePass|PowerToys|ShareX|qBittorrent|AnyDesk|TeamViewer)/i,
    category: 'productivity',
    safetyTier: 'safe_to_remove',
    summary: 'Everyday productivity, document, archive, or desktop utility application.',
    removalImpact:
      'Safe to remove if you no longer use it. Personal documents stay in your user folders.',
  },
  {
    ruleName: 'developer-tools',
    namePattern:
      /^(Microsoft Visual Studio Code|Visual Studio\b|Git\b|Docker Desktop|Postman|Cursor\b|Windows Terminal|GitHub Desktop|IntelliJ IDEA|PyCharm|WebStorm|Android Studio|Wireshark|PuTTY|WinSCP)/i,
    category: 'developer',
    safetyTier: 'safe_to_remove',
    summary: 'Software development editor, terminal, container, or coding utility.',
    removalImpact:
      'Safe to remove if you no longer need it. Your source code folders are left untouched.',
  },
  {
    ruleName: 'builtin-optional-store-apps',
    namePattern:
      /^(Microsoft Photos|Windows Calculator|Windows Clock|Snipping Tool|Windows Sound Recorder|Microsoft Sticky Notes|Phone Link|Quick Assist|Windows Maps|Movies & TV|Media Player|Microsoft Paint|Notepad|Microsoft To Do|Mail and Calendar|Outlook \(new\))/i,
    appxPattern:
      /^(Microsoft\.(WindowsCalculator|WindowsAlarms|WindowsSoundRecorder|ScreenSketch|MicrosoftStickyNotes|YourPhone|WindowsMaps|ZuneVideo|ZuneMusic|Paint|WindowsNotepad|OutlookForWindows))/i,
    category: 'utility',
    safetyTier: 'safe_to_remove',
    summary: 'Built-in Windows convenience app from the Microsoft Store.',
    removalImpact:
      'Safe to remove if you prefer an alternative; it can be reinstalled anytime from the Microsoft Store.',
  },
];

// ---------------------------------------------------------------------------
// Classification & Explanation Engine
// ---------------------------------------------------------------------------

/**
 * Checks whether a single curated rule matches a raw discovered app record.
 *
 * @param {object} rule
 * @param {object} raw
 * @returns {boolean}
 */
function matchesCuratedRule(rule, raw) {
  const name = String(raw.name || '');
  const publisher = String(raw.publisher || '');
  const appx = String(raw.appxPackageFullName || raw.appxName || '');
  const wingetId = String(raw.wingetId || '');

  const hasName = Boolean(rule.namePattern);
  const hasAppx = Boolean(rule.appxPattern);
  const hasWinget = Boolean(rule.wingetPattern);

  const primaryMatched =
    (hasName && rule.namePattern.test(name)) ||
    (hasAppx && appx && rule.appxPattern.test(appx)) ||
    (hasWinget && wingetId && rule.wingetPattern.test(wingetId));

  if (!primaryMatched) return false;

  // If publisherPattern is paired with namePattern and publisher is present,
  // allow either publisher match OR strong name match when publisher is empty.
  if (rule.publisherPattern && publisher) {
    if (!rule.publisherPattern.test(publisher) && !hasAppx) {
      return false;
    }
  }
  return true;
}

/**
 * Cleans up raw PE `FileDescription` / registry `Comments` text so we never
 * echo meaningless strings or merely repeat the application name.
 *
 * @param {string | undefined} rawText
 * @param {string} appName
 * @returns {string | null}
 */
function cleanMetadataDescription(rawText, appName) {
  if (!rawText || typeof rawText !== 'string') return null;
  const trimmed = rawText.replace(/\s+/g, ' ').trim();
  if (trimmed.length < 6) return null;
  const normDesc = trimmed.toLowerCase().replace(/[^a-z0-9]/g, '');
  const normName = String(appName || '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
  if (!normDesc || normDesc === normName) return null;
  if (/^(setup|installer|uninstall|uninstaller|application|executable)$/i.test(trimmed)) {
    return null;
  }
  return trimmed.length > 220 ? `${trimmed.slice(0, 217)}...` : trimmed;
}

/**
 * Classifies a raw discovered Windows application using PatchBay's 3-layer
 * offline explanation engine:
 *   1. Hard Windows protection signals (`nonRemovable` / `isFramework`)
 *   2. Curated offline dictionary (`CURATED_APP_RULES`)
 *   3. PE binary / registry metadata fallback -> Unknown fallback
 *
 * @param {{
 *   name: string,
 *   publisher?: string,
 *   source?: string,
 *   appxPackageFullName?: string,
 *   appxName?: string,
 *   wingetId?: string,
 *   fileDescription?: string,
 *   comments?: string,
 *   installLocation?: string,
 *   nonRemovable?: boolean,
 *   isFramework?: boolean,
 * }} rawApp
 * @returns {{
 *   category: string,
 *   safetyTier: string,
 *   isProtectedSystemApp: boolean,
 *   matchedDriverHint?: string,
 *   explanation: {
 *     summary: string,
 *     removalImpact: string,
 *     confidence: 'curated' | 'metadata' | 'unknown',
 *     matchedRuleName?: string,
 *   }
 * }}
 */
function classifyAndExplainApp(rawApp) {
  const name = String(rawApp?.name || 'Unknown App').trim();
  const publisher = String(rawApp?.publisher || '').trim();
  const isStore = rawApp?.source === 'store_appx';

  // Layer 0: Windows itself flagged this Store package as non-removable or a shared framework.
  if (rawApp?.nonRemovable || rawApp?.isFramework) {
    return {
      category: rawApp.isFramework ? 'runtime' : 'system',
      safetyTier: 'system_critical',
      isProtectedSystemApp: true,
      explanation: {
        summary: rawApp.isFramework
          ? 'Shared Windows Store framework package used by other installed apps.'
          : 'Core Windows system package marked non-removable by Windows.',
        removalImpact:
          'Protected by Windows. Removing system or framework packages can cause Windows features or Store apps to stop working.',
        confidence: 'curated',
        matchedRuleName: rawApp.isFramework ? 'windows-framework-flag' : 'windows-nonremovable-flag',
      },
    };
  }

  // Layer 1: Curated offline dictionary.
  for (const rule of CURATED_APP_RULES) {
    if (matchesCuratedRule(rule, rawApp)) {
      return {
        category: rule.category,
        safetyTier: rule.safetyTier,
        isProtectedSystemApp: rule.safetyTier === 'system_critical',
        ...(rule.matchedDriverHint ? { matchedDriverHint: rule.matchedDriverHint } : {}),
        explanation: {
          summary: rule.summary,
          removalImpact: rule.removalImpact,
          confidence: 'curated',
          matchedRuleName: rule.ruleName,
        },
      };
    }
  }

  // Layer 2: Windows PE binary FileDescription or Registry Comments metadata.
  const metaDesc =
    cleanMetadataDescription(rawApp?.fileDescription, name) ||
    cleanMetadataDescription(rawApp?.comments, name);

  const sourceLabel = isStore ? 'Microsoft Store app' : 'Windows desktop program';
  const publisherPhrase =
    publisher && publisher.toLowerCase() !== 'unknown' ? ` by ${publisher}` : '';

  if (metaDesc) {
    return {
      category: isStore ? 'utility' : 'other',
      safetyTier: 'unknown',
      isProtectedSystemApp: false,
      explanation: {
        summary: `${sourceLabel}${publisherPhrase}. Windows describes it as: "${metaDesc}".`,
        removalImpact:
          'Not in PatchBay’s built-in list. If you recognize installing this program and no longer need it, it is usually safe to uninstall.',
        confidence: 'metadata',
      },
    };
  }

  // Layer 3: Honest unknown fallback.
  return {
    category: 'other',
    safetyTier: 'unknown',
    isProtectedSystemApp: false,
    explanation: {
      summary: publisherPhrase
        ? `${sourceLabel}${publisherPhrase}. No extra description was provided in Windows metadata.`
        : `${sourceLabel} with limited publisher details in Windows.`,
      removalImpact:
        'Unrecognized app. Double-check the publisher and install folder before uninstalling to make sure another tool does not depend on it.',
      confidence: 'unknown',
    },
  };
}

module.exports = {
  CURATED_APP_RULES,
  classifyAndExplainApp,
  cleanMetadataDescription,
};
