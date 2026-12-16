/* =========================================================
   IG 貼文與媒體收集器 — MAIN World 網路回應被動攔截器
   攔截 Instagram 首頁動態、個人檔案、探索、珍藏、Reels 與單篇
   貼文的 REST / GraphQL 回應，並緩衝早期封包直到收集器就緒。
========================================================= */
(function initIgPageInterceptor() {
  if (window.__IG_COLLECTOR_NET_INTERCEPTOR__) return;
  window.__IG_COLLECTOR_NET_INTERCEPTOR__ = true;

  function isIgDataEndpoint(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return false;
    const u = rawUrl.toLowerCase();
    return (
      u.includes('/api/v1/feed/') ||
      u.includes('/api/v1/clips/') ||
      u.includes('/api/v1/media/') ||
      u.includes('/api/v1/collections/') ||
      u.includes('/api/v1/users/') ||
      u.includes('/api/v1/discover/') ||
      u.includes('/graphql/query') ||
      u.includes('/api/graphql')
    );
  }

  function parseIgJsonPayloads(text) {
    if (!text || typeof text !== 'string') return [];
    const cleaned = text.replace(/^\s*for\s*\(\s*;\s*;\s*\)\s*;\s*/, '').trim();
    if (!cleaned) return [];
    try {
      return [JSON.parse(cleaned)];
    } catch {
      const results = [];
      const lines = cleaned.split(/\r?\n/);
      for (const line of lines) {
        const t = line.trim();
        if (!t || (t[0] !== '{' && t[0] !== '[')) continue;
        try {
          results.push(JSON.parse(t));
        } catch {
          // ignore unparseable line
        }
      }
      return results;
    }
  }

  let collectorReady = false;
  const earlyBuffer = [];
  const MAX_EARLY_BUFFER = 60;

  window.addEventListener('message', (ev) => {
    if (ev.source !== window || !ev.data || ev.data.source !== 'IG_EXT_COLLECTOR_READY') return;
    collectorReady = true;
    while (earlyBuffer.length > 0) {
      window.postMessage(earlyBuffer.shift(), '*');
    }
  });

  function dispatch(msg) {
    if (collectorReady) {
      window.postMessage(msg, '*');
    } else {
      earlyBuffer.push(msg);
      if (earlyBuffer.length > MAX_EARLY_BUFFER) earlyBuffer.shift();
    }
  }

  function emitPayload(url, text) {
    try {
      if (!text || text.length > 10 * 1024 * 1024) return;
      const payloads = parseIgJsonPayloads(text);
      for (const payload of payloads) {
        dispatch({
          source: 'IG_EXT_NET',
          url: String(url || ''),
          payload
        });
      }
    } catch {
      // never break host page
    }
  }

  const origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = function igWrappedFetch(input) {
      const reqUrl = typeof input === 'string'
        ? input
        : (input && typeof input.url === 'string' ? input.url : '');
      const promise = origFetch.apply(this, arguments);
      if (isIgDataEndpoint(reqUrl)) {
        promise.then((res) => {
          try {
            if (!res || !res.ok) return;
            const ct = (res.headers && res.headers.get('content-type')) || '';
            if (ct && !ct.includes('json') && !ct.includes('javascript') && !ct.includes('text/plain')) return;
            res.clone().text().then((txt) => emitPayload(reqUrl, txt)).catch(() => {});
          } catch {
            // ignore
          }
        }).catch(() => {});
      }
      return promise;
    };
  }

  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function igWrappedOpen(_method, url) {
    try {
      this.__igUrl = typeof url === 'string' ? url : String(url || '');
    } catch {
      this.__igUrl = '';
    }
    return origOpen.apply(this, arguments);
  };

  XMLHttpRequest.prototype.send = function igWrappedSend() {
    try {
      if (this.__igUrl && isIgDataEndpoint(this.__igUrl)) {
        this.addEventListener('load', function onIgLoad() {
          try {
            if (this.status >= 200 && this.status < 300) {
              if (!this.responseType || this.responseType === 'text') {
                emitPayload(this.__igUrl, this.responseText);
              } else if (this.responseType === 'json' && this.response) {
                dispatch({
                  source: 'IG_EXT_NET',
                  url: this.__igUrl,
                  payload: this.response
                });
              }
            }
          } catch {
            // ignore
          }
        });
      }
    } catch {
      // ignore
    }
    return origSend.apply(this, arguments);
  };
})();
