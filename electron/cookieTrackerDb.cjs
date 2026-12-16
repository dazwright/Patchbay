/**
 * @fileoverview Offline tracker domain & cookie-name knowledge base for Section 5
 * (Site & Tracking Cookie Cleaner).
 *
 * 100% offline — makes zero network requests. Classifies:
 *   1. Normalized root site domains (`extractRootDomain`) with multi-part public
 *      suffix support (`.co.uk`, `.com.au`, `.co.jp`, etc.).
 *   2. Known ad-tech, analytics, retargeting, session-recording, and data-broker
 *      domains (`classifyDomain`).
 *   3. Well-known tracking/advertising cookie names set either third-party or
 *      first-party on regular websites (`classifyCookieName`).
 */

/** Common two-part public suffixes so `www.bbc.co.uk` normalizes to `bbc.co.uk`. */
const MULTI_PART_TLDS = new Set([
  'co.uk',
  'org.uk',
  'ac.uk',
  'gov.uk',
  'me.uk',
  'com.au',
  'net.au',
  'org.au',
  'edu.au',
  'gov.au',
  'co.nz',
  'org.nz',
  'net.nz',
  'co.jp',
  'ne.jp',
  'or.jp',
  'ac.jp',
  'com.br',
  'org.br',
  'net.br',
  'com.mx',
  'com.ar',
  'co.in',
  'net.in',
  'org.in',
  'com.cn',
  'net.cn',
  'org.cn',
  'co.za',
  'com.sg',
  'com.hk',
  'co.kr',
  'com.tw',
  'com.tr',
  'co.il',
  'com.pl',
  'com.ua',
  'com.my',
  'com.ph',
  'com.vn',
  'co.id',
  'co.th',
]);

/**
 * Curated offline dictionary of known advertising networks, cross-site trackers,
 * data brokers, analytics platforms, and session-replay domains.
 *
 * Keys are normalized lowercase root domains (or specific tracking subdomains).
 */
const KNOWN_TRACKER_DOMAINS = {
  // Google Ads & Analytics
  'doubleclick.net': 'Google DoubleClick ad network',
  'googlesyndication.com': 'Google AdSense / ad delivery',
  'googleadservices.com': 'Google Ads conversion tracking',
  'google-analytics.com': 'Google Analytics tracker',
  'googletagmanager.com': 'Google Tag Manager tracking',
  '2mdn.net': 'Google DoubleClick rich-media ads',
  'admeld.com': 'Google ad exchange tracker',

  // Programmatic Ad Exchanges, SSPs & DSPs
  'adnxs.com': 'Xandr / AppNexus programmatic ads',
  'criteo.com': 'Criteo retargeting ad tracker',
  'criteo.net': 'Criteo ad network',
  'pubmatic.com': 'PubMatic programmatic ad exchange',
  'rubiconproject.com': 'Magnite / Rubicon ad exchange',
  'openx.net': 'OpenX programmatic ad exchange',
  'casalemedia.com': 'Index Exchange / Casale ad tracker',
  'indexww.com': 'Index Exchange ad bidding tracker',
  'adsrvr.org': 'The Trade Desk cross-site ad tracker',
  'bidswitch.net': 'BidSwitch real-time ad bidding',
  'mathtag.com': 'MediaMath ad retargeting tracker',
  'triplelift.com': 'TripleLift native ad exchange',
  'sovrn.com': 'Sovrn programmatic ad network',
  'lijit.com': 'Sovrn / Lijit ad tracker',
  '33across.com': '33Across ad identity tracker',
  'yieldmo.com': 'Yieldmo mobile & web ad tracker',
  'smartadserver.com': 'Equativ / Smart AdServer tracker',
  'adform.net': 'Adform advertising & attribution',
  'teads.tv': 'Teads video advertising tracker',
  'spotxchange.com': 'SpotX video ad exchange',
  'contextweb.com': 'PulsePoint / ContextWeb ad exchange',
  'gumgum.com': 'GumGum contextual ad network',
  'kargo.com': 'Kargo ad network',
  'sharethrough.com': 'Sharethrough native ad exchange',
  'undertone.com': 'Undertone advertising tracker',
  'media.net': 'Media.net contextual ad network',
  'rtbhouse.com': 'RTB House retargeting tracker',
  'adroll.com': 'AdRoll retargeting ad tracker',
  'perfectaudience.com': 'Perfect Audience retargeting',
  'steelhousemedia.com': 'MNTN / SteelHouse ad tracker',
  'turn.com': 'Amobee / Turn ad tracking',
  'rfihub.com': 'Zeta / Rocket Fuel ad tracker',
  'dotomi.com': 'Conversant / Dotomi ad tracker',
  'conversantmedia.com': 'Conversant ad retargeting',
  'nexac.com': 'eXelate / Datalogix ad tracker',
  'everesttech.net': 'Adobe Advertising Cloud tracker',
  'serving-sys.com': 'Sizmek ad serving tracker',
  'sizmek.com': 'Sizmek ad tracking platform',
  'flashtalking.com': 'Flashtalking ad serving tracker',
  'amazon-adsystem.com': 'Amazon Advertising tracker',
  'advertising.com': 'Yahoo / Advertising.com ad network',
  'adtechus.com': 'AOL / Yahoo AdTech tracker',
  'simpli.fi': 'Simpli.fi programmatic ad tracker',
  'quantcount.com': 'Quantcast audience measurement',
  'spotx.tv': 'SpotX video ad tracker',
  'sonobi.com': 'Sonobi programmatic ad exchange',
  'emxdgt.com': 'EMX Digital ad exchange',
  'rhythmone.com': 'RhythmOne ad network',
  'tremorhub.com': 'Tremor Video ad tracker',
  'stickyadstv.com': 'FreeWheel / StickyADS video ads',
  'fwmrm.net': 'FreeWheel video ad tracker',
  'innovid.com': 'Innovid video ad attribution',

  // Content Recommendation & Native Ad Widgets
  'taboola.com': 'Taboola content ad network',
  'outbrain.com': 'Outbrain content ad network',
  'outbrainimg.com': 'Outbrain tracking assets',
  'revcontent.com': 'Revcontent native ad network',
  'mgid.com': 'MGID native ad network',
  'zemanta.com': 'Zemanta native ad tracker',
  'nativo.com': 'Nativo sponsored content tracker',

  // Data Brokers & Cross-Site Identity Graphs
  'bluekai.com': 'Oracle BlueKai data broker',
  'demdex.net': 'Adobe Audience Manager data broker',
  'omtrdc.net': 'Adobe Analytics / Omniture tracker',
  '2o7.net': 'Adobe Omniture legacy tracker',
  'krxd.net': 'Salesforce Krux data management tracker',
  'rlcdn.com': 'LiveRamp identity graph tracker',
  'liveramp.com': 'LiveRamp cross-site identity broker',
  'pippio.com': 'LiveRamp / Pippio cookie sync',
  'tapad.com': 'Tapad cross-device identity graph',
  'id5-sync.com': 'ID5 cross-site identity sync',
  'eyeota.net': 'Eyeota audience data broker',
  'exelator.com': 'Nielsen eXelate data broker',
  'agkn.com': 'Neustar / Aggregate Knowledge data broker',
  'crwdcntrl.net': 'Lotame audience data broker',
  'narrative.io': 'Narrative data broker',
  'scorecardresearch.com': 'Comscore cross-site analytics',
  'quantserve.com': 'Quantcast audience tracker',
  'imrworldwide.com': 'Nielsen audience measurement',
  'chartbeat.com': 'Chartbeat engagement tracker',
  'parsely.com': 'Parse.ly analytics tracker',
  'sharethis.com': 'ShareThis social tracking widget',
  'addthis.com': 'Oracle AddThis social tracker',
  'addtoany.com': 'AddToAny social share tracker',
  'acxiom.com': 'Acxiom consumer data broker',
  'liadm.com': 'LiveIntent email & web ad tracker',
  'intentiq.com': 'Intent IQ cross-device tracker',
  'uidapi.com': 'Unified ID 2.0 ad identity',
  'zeotap.com': 'Zeotap customer data tracker',

  // Session Replay, Heatmaps & Behavioral Analytics
  'hotjar.com': 'Hotjar session recording & heatmaps',
  'fullstory.com': 'FullStory session replay tracker',
  'mouseflow.com': 'Mouseflow session replay tracker',
  'crazyegg.com': 'Crazy Egg heatmap tracker',
  'clarity.ms': 'Microsoft Clarity session recording',
  'mixpanel.com': 'Mixpanel product analytics tracker',
  'amplitude.com': 'Amplitude behavioral analytics',
  'segment.io': 'Segment customer tracking hub',
  'segment.com': 'Segment customer tracking hub',
  'optimizely.com': 'Optimizely A/B testing tracker',
  'vwo.com': 'VWO experimentation tracker',
  'kissmetrics.com': 'Kissmetrics behavioral tracker',
  'heapanalytics.com': 'Heap auto-capture analytics',
  'newrelic.com': 'New Relic browser telemetry',
  'nr-data.net': 'New Relic browser telemetry',
  'moatads.com': 'Oracle Moat ad viewability tracker',
  'doubleverify.com': 'DoubleVerify ad verification tracker',
  'iasds01.com': 'Integral Ad Science tracker',
  'adsafeprotected.com': 'Integral Ad Science ad tracker',

  // Marketing Automation, Pixels & Mobile Attribution
  'facebook.net': 'Meta / Facebook tracking pixel',
  'klaviyo.com': 'Klaviyo marketing tracker',
  'pardot.com': 'Salesforce Pardot marketing tracker',
  'marketo.net': 'Adobe Marketo marketing tracker',
  'mktoresp.com': 'Adobe Marketo tracking beacon',
  'hs-analytics.net': 'HubSpot analytics tracker',
  'hsadspixel.net': 'HubSpot ad pixel tracker',
  'bounceexchange.com': 'Wunderkind / BounceX behavioral tracker',
  'wunderkind.co': 'Wunderkind marketing tracker',
  'branch.io': 'Branch cross-device attribution',
  'appsflyer.com': 'AppsFlyer ad attribution tracker',
  'adjust.com': 'Adjust ad attribution tracker',
  'kochava.com': 'Kochava attribution tracker',
  'singular.net': 'Singular marketing attribution',
  'inmobi.com': 'InMobi advertising network',
  'applovin.com': 'AppLovin advertising network',
  'ads-twitter.com': 'X / Twitter Ads pixel',
  'adservice.google.com': 'Google AdService tracker',
  'bat.bing.com': 'Microsoft Bing Ads UET tracker',
  'ads.linkedin.com': 'LinkedIn Ads conversion tracker',
  'analytics.tiktok.com': 'TikTok Analytics & pixel tracker',
  'ct.pinterest.com': 'Pinterest conversion tracking tag',
  'tr.snapchat.com': 'Snapchat Ads pixel tracker',
  'alb.reddit.com': 'Reddit Ads pixel tracker',
};

/**
 * Exact lowercase cookie names widely used for ad targeting, analytics, or
 * cross-site tracking even when set first-party on regular websites.
 */
const EXACT_TRACKING_COOKIE_NAMES = {
  _ga: 'Google Analytics visitor ID',
  _gid: 'Google Analytics session tracker',
  _gat: 'Google Analytics throttle cookie',
  _gcl_au: 'Google Ads AdSense / conversion linker',
  _gcl_aw: 'Google Ads click attribution',
  _gcl_dc: 'Google DoubleClick attribution',
  __utma: 'Legacy Google Analytics visitor tracker',
  __utmb: 'Legacy Google Analytics session tracker',
  __utmc: 'Legacy Google Analytics session tracker',
  __utmz: 'Legacy Google Analytics campaign tracker',
  __utmt: 'Legacy Google Analytics throttle',
  __gads: 'Google AdSense advertising cookie',
  __gpi: 'Google Publisher advertising ID',
  __eoi: 'Google Ads interest cookie',
  ide: 'DoubleClick advertising ID',
  dsid: 'DoubleClick cross-device ad ID',
  anid: 'Google advertising ID',
  test_cookie: 'DoubleClick ad capability probe',
  _fbp: 'Meta / Facebook Pixel browser ID',
  _fbc: 'Meta / Facebook ad click tracker',
  fr: 'Meta / Facebook advertising cookie',
  _clck: 'Microsoft Clarity session tracker',
  _clsk: 'Microsoft Clarity pageview recorder',
  _uetvid: 'Microsoft Bing Ads visitor tracker',
  _uetsid: 'Microsoft Bing Ads session tracker',
  _ttp: 'TikTok advertising pixel ID',
  _tt_enable_cookie: 'TikTok tracking cookie',
  _pin_unauth: 'Pinterest tracking pixel ID',
  _derived_epik: 'Pinterest conversion tracker',
  li_fat_id: 'LinkedIn Ads tracking ID',
  li_sugr: 'LinkedIn browser match tracker',
  muc_ads: 'X / Twitter advertising cookie',
  _hjid: 'Hotjar session recording ID',
  _hjfirstseen: 'Hotjar visitor tracker',
  ajs_anonymous_id: 'Segment analytics visitor ID',
  ajs_user_id: 'Segment analytics user ID',
  s_cc: 'Adobe Analytics cookie check',
  s_sq: 'Adobe Analytics clickmap tracker',
  s_vi: 'Adobe Analytics visitor ID',
  __hstc: 'HubSpot visitor tracking cookie',
  __hssc: 'HubSpot session tracker',
  __hssrc: 'HubSpot session reset tracker',
  hubspotutk: 'HubSpot contact tracking ID',
  cto_bundle: 'Criteo retargeting bundle',
  cto_bidid: 'Criteo ad bidding ID',
  _rdt_uuid: 'Reddit Ads conversion tracker',
  _scid: 'Snapchat Ads pixel ID',
  _sctr: 'Snapchat Ads tracker',
  uuid2: 'AppNexus / Xandr ad tracking ID',
  tuuid: 'BidSwitch ad tracking ID',
  khaos: 'Rubicon / Magnite ad exchange ID',
  demdex: 'Adobe Audience Manager data broker ID',
  bkdc: 'Oracle BlueKai data broker cookie',
  bku: 'Oracle BlueKai user ID',
  _mkto_trk: 'Adobe Marketo marketing tracker',
  _kuid_: 'Salesforce Krux tracking ID',
  _pbjs_userid_consent_data: 'Prebid header-bidding ad tracker',
  _sharedid: 'Prebid cross-site ad ID',
  _lr_env: 'LiveRamp identity envelope',
  _lr_retry_request: 'LiveRamp identity sync',
  _ym_uid: 'Yandex Metrica visitor tracker',
  _ym_d: 'Yandex Metrica first-visit tracker',
  _ym_isad: 'Yandex Metrica ad-blocker probe',
};

/** Prefix patterns for dynamic tracking cookie names (e.g., `_ga_ABC123`, `_hjSession_12345`). */
const TRACKING_COOKIE_PREFIXES = [
  { prefix: '_ga_', reason: 'Google Analytics 4 measurement ID' },
  { prefix: '_gat_', reason: 'Google Analytics tracker' },
  { prefix: '_gcl_', reason: 'Google Ads conversion tracker' },
  { prefix: '_hjsession', reason: 'Hotjar session recording tracker' },
  { prefix: '_hjincludedin', reason: 'Hotjar sampling tracker' },
  { prefix: 'amcv_', reason: 'Adobe Experience Cloud visitor ID' },
  { prefix: 'amcvs_', reason: 'Adobe Experience Cloud session tracker' },
  { prefix: 'amp_', reason: 'Amplitude behavioral analytics' },
  { prefix: 'mp_', reason: 'Mixpanel analytics tracker' },
  { prefix: '_vwo_', reason: 'VWO A/B testing tracker' },
  { prefix: 'optimizely', reason: 'Optimizely experimentation tracker' },
];

/**
 * Normalizes a raw browser cookie host key (e.g., `.ad.doubleclick.net`,
 * `www.bbc.co.uk`) into a clean displayable root domain (`doubleclick.net`,
 * `bbc.co.uk`).
 *
 * @param {unknown} rawHost
 * @returns {string}
 */
function extractRootDomain(rawHost) {
  if (typeof rawHost !== 'string') return '';
  const cleaned = rawHost.trim().toLowerCase().replace(/^\.+/, '').replace(/\.+$/, '');
  if (!cleaned) return '';

  // Keep IPv4, IPv6, or single-label hosts (e.g. `localhost`) as-is.
  if (
    !cleaned.includes('.') ||
    /^\d{1,3}(?:\.\d{1,3}){3}$/.test(cleaned) ||
    cleaned.includes(':')
  ) {
    return cleaned;
  }

  const parts = cleaned.split('.').filter(Boolean);
  if (parts.length <= 2) {
    return parts.join('.');
  }

  const lastTwo = `${parts[parts.length - 2]}.${parts[parts.length - 1]}`;
  if (MULTI_PART_TLDS.has(lastTwo) && parts.length >= 3) {
    return parts.slice(-3).join('.');
  }
  return lastTwo;
}

/**
 * Classifies whether a raw host key / root domain belongs to a known ad network,
 * analytics platform, session recorder, or data broker.
 *
 * @param {string} rawHost
 * @returns {{ isKnownTracker: boolean, label?: string, rootDomain: string }}
 */
function classifyDomain(rawHost) {
  const cleanedHost = String(rawHost || '').trim().toLowerCase().replace(/^\.+/, '');
  const rootDomain = extractRootDomain(cleanedHost);
  if (!rootDomain) {
    return { isKnownTracker: false, rootDomain: '' };
  }

  // 1. Check exact host match first (handles tracking subdomains like `bat.bing.com` or `ads.linkedin.com`).
  if (KNOWN_TRACKER_DOMAINS[cleanedHost]) {
    return {
      isKnownTracker: true,
      label: KNOWN_TRACKER_DOMAINS[cleanedHost],
      rootDomain: cleanedHost,
    };
  }

  // 2. Check subdomain suffix matches for known tracking subdomains.
  const segments = cleanedHost.split('.');
  for (let i = 1; i < segments.length - 1; i++) {
    const suffix = segments.slice(i).join('.');
    if (KNOWN_TRACKER_DOMAINS[suffix]) {
      return {
        isKnownTracker: true,
        label: KNOWN_TRACKER_DOMAINS[suffix],
        rootDomain: suffix,
      };
    }
  }

  // 3. Check normalized root domain.
  if (KNOWN_TRACKER_DOMAINS[rootDomain]) {
    return {
      isKnownTracker: true,
      label: KNOWN_TRACKER_DOMAINS[rootDomain],
      rootDomain,
    };
  }

  return { isKnownTracker: false, rootDomain };
}

/**
 * Classifies an individual cookie name as a tracking/advertising cookie.
 *
 * @param {string} cookieName
 * @param {{ isKnownTrackerDomain?: boolean, domainTrackerLabel?: string }} [ctx]
 * @returns {{ isTracker: boolean, reason?: string }}
 */
function classifyCookieName(cookieName, ctx = {}) {
  const lower = String(cookieName || '').trim().toLowerCase();
  if (!lower) {
    return { isTracker: Boolean(ctx.isKnownTrackerDomain), reason: ctx.domainTrackerLabel };
  }

  if (EXACT_TRACKING_COOKIE_NAMES[lower]) {
    return { isTracker: true, reason: EXACT_TRACKING_COOKIE_NAMES[lower] };
  }

  for (const rule of TRACKING_COOKIE_PREFIXES) {
    if (lower.startsWith(rule.prefix)) {
      return { isTracker: true, reason: rule.reason };
    }
  }

  if (ctx.isKnownTrackerDomain) {
    return { isTracker: true, reason: ctx.domainTrackerLabel || 'Known ad / tracking domain' };
  }

  return { isTracker: false };
}

module.exports = {
  KNOWN_TRACKER_DOMAINS,
  EXACT_TRACKING_COOKIE_NAMES,
  extractRootDomain,
  classifyDomain,
  classifyCookieName,
};
