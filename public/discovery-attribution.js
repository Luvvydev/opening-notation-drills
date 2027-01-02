/* First-touch and entry attribution shared by the static guides and SPA.
 * Keep only coarse source categories and known public landing paths.
 * Never store referrer URLs, query strings, usernames or campaign identifiers.
 */
(function () {
  'use strict';
  var host = window.location.hostname;
  if (['localhost', '127.0.0.1', '[::1]'].indexOf(host) !== -1) return;
  var key = 'chessdrills.discovery.v1';
  var sessionKey = 'chessdrills.discovery.entry.v1';
  var knownPaths = [
    '/', '/home', '/my-games', '/review', '/openings', '/openings/library', '/demo', '/training', '/practice', '/about', '/guides', '/signup',
    '/free-chess-game-review', '/chess-fair-play-scanner', '/chess-board-vision-training', '/practice-chess-mistakes', '/identify-chess-weaknesses', '/chess-pattern-recognition', '/improve-chess-under-1000',
    '/how-to-remember-chess-openings', '/best-chess-opening-trainer-for-beginners', '/chess-opening-drills', '/london-system-training', '/sicilian-defense-training'
  ];
  var now = Date.now();
  var day = 86400000;
  function domain(h, name) { return h === name || h.endsWith('.' + name); }
  function platformSource(h) {
    if (h === 'youtube' || domain(h, 'youtube.com') || domain(h, 'youtu.be')) return ['organic_video', 'youtube'];
    if (h === 'tiktok' || domain(h, 'tiktok.com')) return ['organic_video', 'tiktok'];
    if (h === 'reddit' || domain(h, 'reddit.com') || domain(h, 'redd.it')) return ['organic_social', 'reddit'];
    return null;
  }
  function taggedPlatform(params) {
    var medium = (params.get('utm_medium') || '').toLowerCase();
    var source = (params.get('utm_source') || '').toLowerCase();
    if (!/^(|organic|organic_video|organic_social|video|social|social_media|referral)$/.test(medium)) return null;
    return platformSource(source);
  }
  function classify() {
    var params = new URLSearchParams(window.location.search);
    var medium = (params.get('utm_medium') || '').toLowerCase();
    var campaignSource = (params.get('utm_source') || '').toLowerCase();
    if (params.has('gclid') || params.has('msclkid') || /^(cpc|ppc|paid|paid_search|paid_social|display)$/.test(medium)) return ['paid', 'campaign'];
    if (/^(chatgpt|chatgpt\.com|perplexity|perplexity\.ai|gemini|copilot|claude)$/.test(campaignSource)) return ['ai', campaignSource.replace(/\.(com|ai)$/, '')];
    var tagged = taggedPlatform(params);
    if (tagged) return tagged;
    // Unknown tagged traffic should not be silently classified as organic.
    if (medium && medium !== 'organic') return ['campaign', 'other'];
    if (medium === 'organic') {
      if (/^(google|google\.com|bing|bing\.com|duckduckgo|duckduckgo\.com)$/.test(campaignSource)) {
        return ['organic_search', campaignSource.replace(/\.com$/, '')];
      }
    }
    var ref = document.referrer ? new URL(document.referrer).hostname.toLowerCase() : '';
    if (domain(ref, 'chatgpt.com') || domain(ref, 'chat.openai.com')) return ['ai', 'chatgpt'];
    if (domain(ref, 'perplexity.ai')) return ['ai', 'perplexity'];
    if (domain(ref, 'gemini.google.com')) return ['ai', 'gemini'];
    if (domain(ref, 'copilot.microsoft.com')) return ['ai', 'copilot'];
    if (domain(ref, 'claude.ai')) return ['ai', 'claude'];
    var platform = platformSource(ref);
    if (platform) return platform;
    if (/(^|\.)google\.(com|[a-z]{2}|com\.[a-z]{2}|co\.[a-z]{2})$/.test(ref)) return ['organic_search', 'google'];
    if (domain(ref, 'bing.com')) return ['organic_search', 'bing'];
    if (domain(ref, 'duckduckgo.com')) return ['organic_search', 'duckduckgo'];
    if (ref && !domain(ref, 'chessdrills.net') && ref !== host) return ['referral', 'other'];
    return ['direct_or_unknown', 'unknown'];
  }
  try {
    var refHost = document.referrer ? new URL(document.referrer).hostname.toLowerCase() : '';
    var source = classify();
    var pathname = window.location.pathname.replace(/\/+$/, '') || '/';
    var entry = { channel: source[0], source: source[1], landing: knownPaths.indexOf(pathname) !== -1 ? pathname : 'other', at: now };
    var first = JSON.parse(localStorage.getItem(key) || 'null');
    if (!first || !first.at || now - first.at > 90 * day) localStorage.setItem(key, JSON.stringify(entry));
    var session = JSON.parse(sessionStorage.getItem(sessionKey) || 'null');
    var internal = refHost && (domain(refHost, 'chessdrills.net') || refHost === host);
    if (!session || now - session.at > 30 * 60000 || (!internal && source[0] !== 'direct_or_unknown')) {
      sessionStorage.setItem(sessionKey, JSON.stringify(entry));
    }
  } catch (_) { /* Storage may be unavailable; training must still work. */ }

  function readAttribution(store, name) {
    try { return JSON.parse(store.getItem(name) || 'null'); } catch (_) { return null; }
  }

  function guideParams(category) {
    var landing = window.location.pathname.replace(/\/+$/, '') || '/';
    var first, session;
    try {
      first = readAttribution(localStorage, key);
      session = readAttribution(sessionStorage, sessionKey);
    } catch (_) { /* Continue without stored attribution. */ }
    var params = {
      guide_path: knownPaths.indexOf(landing) !== -1 ? landing : 'other',
      entry_channel: session ? session.channel : category[0],
      entry_source: session ? session.source : category[1],
      entry_landing: session ? session.landing : landing
    };
    if (first && first.at && now - first.at <= 90 * day) {
      params.discovery_channel = first.channel;
      params.discovery_source = first.source;
      params.discovery_landing = first.landing;
    }
    return params;
  }

  // Only standalone guides receive this meta tag at build time. The React
  // workspace continues using its existing Firebase Analytics integration.
  var configured = document.querySelector('meta[name="chessdrills-measurement-id"]');
  var measurement = configured && configured.content;
  if (measurement && /^G-[A-Z0-9]+$/i.test(measurement)) {
    try {
      var page = window.location.origin + window.location.pathname;
      var referrer = document.referrer ? new URL(document.referrer).origin : '';
      var tag = document.createElement('script');
      tag.async = true;
      tag.src = 'https://www.googletagmanager.com/gtag/js?id=' + measurement;
      window.dataLayer = window.dataLayer || [];
      function guideGtag() { window.dataLayer.push(arguments); }
      guideGtag('js', new Date());
      var category = classify();
      var config = { page_location: page, page_referrer: referrer, send_page_view: true };
      // page_location intentionally excludes query strings. Retain only the
      // recognized platform and coarse medium for tagged organic video/social
      // traffic instead of forwarding arbitrary campaign or private URL data.
      var tagged = taggedPlatform(new URLSearchParams(window.location.search));
      if (tagged && category[0] === tagged[0] && category[1] === tagged[1]) {
        config.campaign_source = tagged[1];
        config.campaign_medium = tagged[0] === 'organic_video' ? 'video' : 'social';
      }
      guideGtag('config', measurement, config);
      guideGtag('event', 'guide_view', guideParams(category));
      document.head.appendChild(tag);
      // Do not block or delay navigation, and never send the link query string.
      document.addEventListener('click', function (event) {
        try {
          var link = event.target && event.target.closest && event.target.closest('a.seo-button, a[data-guide-cta]');
          if (!link) return;
          var url = new URL(link.href, window.location.origin);
          var target = url.pathname.replace(/\/+$/, '') || '/';
          var tools = ['/my-games', '/openings', '/openings/library', '/demo', '/training', '/practice', '/signup', '/about'];
          if (url.origin !== window.location.origin || tools.indexOf(target) === -1) return;
          guideGtag('event', 'guide_cta_click', Object.assign(guideParams(category), { cta_target: target }));
        } catch (_) { /* Tracking must not interfere with the link. */ }
      });
    } catch (_) { /* Analytics must not prevent guide access. */ }
  }
})();
