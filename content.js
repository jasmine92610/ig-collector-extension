/* =========================================================
   IG 貼文與媒體收集器 — Content Script 控制器
   管理：網路層緩衝 + DOM 掃描 + 自動捲動 + 即時進度膠囊
========================================================= */
(function initIgContentCollector() {
  if (window.__IG_EXT_CONTENT_COLLECTOR__) return;
  window.__IG_EXT_CONTENT_COLLECTOR__ = true;

  const E = window.IgExtractor;
  if (!E) return;

  const networkMap = new Map();
  const collectedMap = new Map();

  let status = 'idle'; // 'idle' | 'running' | 'paused' | 'done'
  let stopReason = '';
  let maxItems = 150;
  let staleCycles = 0;
  let lastScrollHeight = 0;
  let scrollTimer = null;

  // 接收 MAIN world 攔截到的 Instagram API / GraphQL 資料
  window.addEventListener('message', (ev) => {
    if (ev.source !== window || !ev.data || ev.data.source !== 'IG_EXT_NET') return;
    try {
      const parsed = E.parseNetworkPayload(ev.data.url || '', ev.data.payload);
      if (!Array.isArray(parsed) || !parsed.length) return;

      let changed = false;
      for (const item of parsed) {
        if (!item || !item.canonicalUrl) continue;
        networkMap.set(item.canonicalUrl, E.mergeIgItems(networkMap.get(item.canonicalUrl), item));

        // 只有在抓取中、暫停、或該貼文已被收錄（補齊媒體）時才寫入本次結果
        if (status === 'running' || status === 'paused') {
          if (maxItems <= 0 || collectedMap.size < maxItems || collectedMap.has(item.canonicalUrl)) {
            collectedMap.set(item.canonicalUrl, E.mergeIgItems(collectedMap.get(item.canonicalUrl), item));
            changed = true;
          }
        }
      }
      if (changed) {
        syncToBackground();
        renderHud();
      }
    } catch {
      // ignore malformed payload
    }
  });

  // 通知 MAIN world 釋放早期緩衝封包
  window.postMessage({ source: 'IG_EXT_COLLECTOR_READY' }, '*');

  function scanVisibleNow(includeNetworkBuffer = true) {
    let added = 0;

    if (includeNetworkBuffer) {
      for (const item of networkMap.values()) {
        if (maxItems > 0 && collectedMap.size >= maxItems && !collectedMap.has(item.canonicalUrl)) break;
        const existed = collectedMap.has(item.canonicalUrl);
        collectedMap.set(item.canonicalUrl, E.mergeIgItems(collectedMap.get(item.canonicalUrl), item));
        if (!existed) added++;
      }
    }

    try {
      const domItems = E.extractFromDom();
      for (const item of domItems) {
        if (maxItems > 0 && collectedMap.size >= maxItems && !collectedMap.has(item.canonicalUrl)) break;
        const existed = collectedMap.has(item.canonicalUrl);
        // 若網路緩衝已有該貼文的完整版本，優先合併進來
        const netVer = networkMap.get(item.canonicalUrl);
        const enriched = netVer ? E.mergeIgItems(item, netVer) : item;
        collectedMap.set(item.canonicalUrl, E.mergeIgItems(collectedMap.get(item.canonicalUrl), enriched));
        if (!existed) added++;
      }
    } catch {
      // ignore
    }

    return added;
  }

  function performScroll() {
    const docEl = document.scrollingElement || document.documentElement;
    const step = Math.round(window.innerHeight * (0.75 + Math.random() * 0.25));
    window.scrollBy({ top: step, behavior: 'smooth' });
    return docEl.scrollHeight;
  }

  function scheduleNextTick() {
    clearTimeout(scrollTimer);
    if (status !== 'running') return;
    const delay = 1600 + Math.floor(Math.random() * 1100);
    scrollTimer = setTimeout(runTick, delay);
  }

  function runTick() {
    if (status !== 'running') return;

    const added = scanVisibleNow(true);
    syncToBackground();
    renderHud();

    if (maxItems > 0 && collectedMap.size >= maxItems) {
      finishCapture(`已達上限 ${maxItems} 篇`);
      return;
    }

    const currentHeight = performScroll();
    if (added === 0 && Math.abs(currentHeight - lastScrollHeight) < 30) {
      staleCycles++;
    } else {
      staleCycles = 0;
    }
    lastScrollHeight = currentHeight;

    if (staleCycles >= 4) {
      finishCapture('已捲動至頁面底部');
      return;
    }

    scheduleNextTick();
  }

  function startCapture(opts = {}) {
    maxItems = typeof opts.maxItems === 'number' ? opts.maxItems : 150;
    if (opts.reset !== false) {
      collectedMap.clear();
    }
    status = 'running';
    stopReason = '';
    staleCycles = 0;
    lastScrollHeight = (document.scrollingElement || document.documentElement).scrollHeight;

    scanVisibleNow(true);
    syncToBackground();
    renderHud();

    if (maxItems > 0 && collectedMap.size >= maxItems) {
      finishCapture(`已達上限 ${maxItems} 篇`);
      return;
    }
    scheduleNextTick();
  }

  let isEnriching = false;
  let enrichProgress = '';

  async function enrichMissingDetails() {
    if (isEnriching || typeof E.enrichItemFromPermalink !== 'function') return;
    const targets = [...collectedMap.values()].filter(it =>
      !it.content || (it.mediaType === 'video' && (!it.videoUrls || !it.videoUrls.length))
    );
    if (!targets.length) return;

    isEnriching = true;
    const total = targets.length;
    let done = 0;

    try {
      const CONCURRENCY = 2;
      for (let i = 0; i < targets.length; i += CONCURRENCY) {
        if (status === 'idle') break;
        const batch = targets.slice(i, i + CONCURRENCY);
        await Promise.all(batch.map(async (item) => {
          const updated = await E.enrichItemFromPermalink(item);
          if (updated && updated.canonicalUrl) {
            collectedMap.set(updated.canonicalUrl, updated);
          }
          done++;
        }));
        enrichProgress = `正在補齊內文與影片連結 (${done}/${total})…`;
        syncToBackground();
        renderHud();
        if (i + CONCURRENCY < targets.length) {
          await new Promise(r => setTimeout(r, 250));
        }
      }
    } finally {
      isEnriching = false;
      enrichProgress = '';
      syncToBackground();
      renderHud();
    }
  }

  async function captureCurrentOnly() {
    maxItems = 0;
    const prevStatus = status;
    scanVisibleNow(true);
    if (prevStatus === 'idle') {
      status = 'done';
      stopReason = '已擷取目前畫面貼文';
    }
    syncToBackground();
    renderHud();
    await enrichMissingDetails();
  }

  function pauseCapture() {
    if (status !== 'running') return;
    status = 'paused';
    clearTimeout(scrollTimer);
    syncToBackground();
    renderHud();
  }

  function resumeCapture() {
    if (status !== 'paused') return;
    status = 'running';
    staleCycles = 0;
    syncToBackground();
    renderHud();
    scheduleNextTick();
  }

  async function finishCapture(reason = '已停止抓取') {
    status = 'done';
    stopReason = reason;
    clearTimeout(scrollTimer);
    scanVisibleNow(true);
    syncToBackground();
    renderHud();
    await enrichMissingDetails();
  }

  function getStats(items) {
    let imageCount = 0;
    let videoCount = 0;
    for (const it of items) {
      imageCount += (it.imageUrls || []).length;
      videoCount += (it.videoUrls || []).length;
    }
    return { imageCount, videoCount };
  }

  function getSnapshot() {
    const items = [...collectedMap.values()];
    const pageInfo = E.detectPageInfo();
    const { imageCount, videoCount } = getStats(items);
    return {
      pageType: pageInfo.type,
      pageLabel: pageInfo.label,
      status,
      stopReason,
      count: items.length,
      imageCount,
      videoCount,
      networkBuffered: networkMap.size
    };
  }

  function syncToBackground() {
    const items = [...collectedMap.values()];
    if (!items.length) return;
    try {
      chrome.runtime.sendMessage({
        type: 'IG_CAPTURE_UPDATE',
        items
      }).catch(() => {});
    } catch {
      // ignore
    }
  }

  /* =========================================================
     Shadow DOM 懸浮進度膠囊
  ========================================================= */
  let hudHost = null;
  let hudRoot = null;

  function ensureHud() {
    if (hudHost && document.documentElement.contains(hudHost)) return;
    hudHost = document.createElement('div');
    hudHost.id = 'ig-collector-hud-host';
    hudHost.style.cssText = 'position:fixed;right:20px;bottom:20px;z-index:2147483646;font-family:-apple-system,BlinkMacSystemFont,"Noto Sans TC",sans-serif;';
    hudRoot = hudHost.attachShadow({ mode: 'open' });
    hudRoot.innerHTML = `
      <style>
        .pill {
          display: flex;
          align-items: center;
          gap: 10px;
          padding: 10px 14px;
          background: #FFFFFF;
          color: #262626;
          border: 1.5px solid #DBDBDB;
          border-radius: 16px;
          box-shadow: 0 10px 28px rgba(0,0,0,0.14);
          font-size: 13px;
          line-height: 1.35;
          user-select: none;
        }
        .dot {
          width: 9px;
          height: 9px;
          border-radius: 999px;
          background: #C13584;
          flex-shrink: 0;
        }
        .dot.running { animation: pulse 1.2s ease-in-out infinite; }
        .dot.paused { background: #F58529; }
        .dot.done { background: #2ECC71; }
        @keyframes pulse {
          0%, 100% { transform: scale(1); opacity: 1; }
          50% { transform: scale(1.35); opacity: 0.5; }
        }
        .info { display: flex; flex-direction: column; min-width: 140px; }
        .title { font-weight: 700; color: #262626; }
        .sub { font-size: 11px; color: #737373; }
        .actions { display: flex; align-items: center; gap: 6px; }
        button {
          appearance: none;
          border: 1px solid #DBDBDB;
          background: #FAFAFA;
          color: #262626;
          font-size: 12px;
          font-weight: 600;
          padding: 5px 10px;
          border-radius: 9px;
          cursor: pointer;
        }
        button:hover { background: #EFEFEF; }
        button.close {
          border: none;
          background: transparent;
          color: #737373;
          padding: 4px 6px;
          font-size: 14px;
        }
      </style>
      <div class="pill">
        <span class="dot" id="dot"></span>
        <div class="info">
          <span class="title" id="title">IG 收集器</span>
          <span class="sub" id="sub">準備就緒</span>
        </div>
        <div class="actions" id="actions"></div>
      </div>
    `;
    document.documentElement.appendChild(hudHost);
  }

  function removeHud() {
    if (hudHost) {
      hudHost.remove();
      hudHost = null;
      hudRoot = null;
    }
  }

  function renderHud() {
    if (status === 'idle') {
      removeHud();
      return;
    }
    ensureHud();
    const snap = getSnapshot();
    const dot = hudRoot.getElementById('dot');
    const title = hudRoot.getElementById('title');
    const sub = hudRoot.getElementById('sub');
    const actions = hudRoot.getElementById('actions');

    dot.className = `dot ${status}`;
    title.textContent = `已抓取 ${snap.count} 篇（圖 ${snap.imageCount} · 影 ${snap.videoCount}）`;

    if (status === 'running') {
      sub.textContent = `${snap.pageLabel} · 自動捲動中…`;
      actions.innerHTML = '';
      const pauseBtn = document.createElement('button');
      pauseBtn.textContent = '暫停';
      pauseBtn.onclick = pauseCapture;
      const stopBtn = document.createElement('button');
      stopBtn.textContent = '停止';
      stopBtn.onclick = () => finishCapture('已手動停止');
      actions.append(pauseBtn, stopBtn);
    } else if (status === 'paused') {
      sub.textContent = '已暫停（點右上角擴充圖示可匯出）';
      actions.innerHTML = '';
      const resumeBtn = document.createElement('button');
      resumeBtn.textContent = '繼續';
      resumeBtn.onclick = resumeCapture;
      const stopBtn = document.createElement('button');
      stopBtn.textContent = '完成';
      stopBtn.onclick = () => finishCapture('已完成抓取');
      actions.append(resumeBtn, stopBtn);
    } else if (status === 'done') {
      sub.textContent = enrichProgress || `${snap.stopReason || '抓取完成'}，請點右上角擴充圖示匯出`;
      actions.innerHTML = '';
      const closeBtn = document.createElement('button');
      closeBtn.className = 'close';
      closeBtn.textContent = '✕';
      closeBtn.onclick = () => {
        status = 'idle';
        removeHud();
      };
      actions.append(closeBtn);
    }
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || !msg.type) return;

    if (msg.type === 'IG_GET_STATUS') {
      sendResponse(getSnapshot());
      return true;
    }
    if (msg.type === 'IG_CAPTURE_NOW') {
      captureCurrentOnly();
      sendResponse(getSnapshot());
      return true;
    }
    if (msg.type === 'IG_START_CAPTURE') {
      startCapture(msg.options || {});
      sendResponse(getSnapshot());
      return true;
    }
    if (msg.type === 'IG_PAUSE_CAPTURE') {
      pauseCapture();
      sendResponse(getSnapshot());
      return true;
    }
    if (msg.type === 'IG_RESUME_CAPTURE') {
      resumeCapture();
      sendResponse(getSnapshot());
      return true;
    }
    if (msg.type === 'IG_STOP_CAPTURE') {
      finishCapture('已手動停止');
      sendResponse(getSnapshot());
      return true;
    }
    if (msg.type === 'IG_RESET_TAB') {
      collectedMap.clear();
      status = 'idle';
      stopReason = '';
      removeHud();
      sendResponse(getSnapshot());
      return true;
    }
  });
})();
