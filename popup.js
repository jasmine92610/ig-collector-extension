/* =========================================================
   IG 貼文與媒體收集器 — Popup 控制邏輯
========================================================= */
(() => {
  const XlsxWriter = window.IgXlsxWriter;

  let activeTab = null;
  let collectorState = null;
  let stagedItems = [];
  let mediaFilter = 'all';
  let previewExpanded = false;
  let pollTimer = null;

  const $ = (id) => document.getElementById(id);

  function showToast(msg, isError = false) {
    const el = $('toastBanner');
    el.textContent = msg;
    el.className = `toast${isError ? ' error' : ''}`;
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => el.classList.add('hidden'), 4500);
  }

  function isIgUrl(url) {
    try {
      const h = new URL(url).hostname.replace(/^www\./i, '').toLowerCase();
      return h === 'instagram.com' || h.endsWith('.instagram.com');
    } catch {
      return false;
    }
  }

  function getFilteredItems() {
    if (mediaFilter === 'all') return stagedItems;
    return stagedItems.filter(it => it.mediaType === mediaFilter);
  }

  async function refreshState() {
    const res = await chrome.runtime.sendMessage({ type: 'IG_GET_STATE' });
    if (!res) return;
    stagedItems = Array.isArray(res.stagedItems) ? res.stagedItems : [];
    const settings = res.settings || {};
    $('selectMaxItems').value = String(settings.maxItems ?? 150);
    mediaFilter = settings.mediaFilter || 'all';
    $('selectMediaFilter').value = mediaFilter;
    renderStaged();
  }

  async function queryTabStatus() {
    if (!activeTab?.id || !activeTab?.url || !isIgUrl(activeTab.url)) return null;
    try {
      return await chrome.tabs.sendMessage(activeTab.id, { type: 'IG_GET_STATUS' });
    } catch {
      return { status: 'needs_reload', pageLabel: 'Instagram' };
    }
  }

  function renderPageCard() {
    const dot = $('statusDot');
    const title = $('pageTitle');
    const sub = $('pageSubtitle');
    const btnShortcut = $('btnActionShortcut');
    const quickNav = $('quickNav');
    const controls = $('captureControls');
    const liveNote = $('liveNote');

    if (!collectorState) {
      dot.className = 'dot';
      title.textContent = '目前不在 Instagram 頁面';
      sub.textContent = '請開啟 IG 首頁、個人檔案、探索或珍藏頁';
      btnShortcut.textContent = '開啟 IG';
      btnShortcut.classList.remove('hidden');
      btnShortcut.onclick = () => {
        chrome.tabs.create({ url: 'https://www.instagram.com/' });
        window.close();
      };
      quickNav.classList.remove('hidden');
      controls.classList.add('hidden');
      return;
    }

    quickNav.classList.add('hidden');

    if (collectorState.status === 'needs_reload') {
      dot.className = 'dot warn';
      title.textContent = '請重新整理此 IG 分頁';
      sub.textContent = '剛安裝或更新擴充功能，按 F5 重整即可開始抓取';
      btnShortcut.textContent = '重新整理';
      btnShortcut.classList.remove('hidden');
      btnShortcut.onclick = () => {
        chrome.tabs.reload(activeTab.id);
        window.close();
      };
      controls.classList.add('hidden');
      return;
    }

    btnShortcut.classList.add('hidden');
    controls.classList.remove('hidden');

    const isRunning = collectorState.status === 'running';
    const isPaused = collectorState.status === 'paused';

    $('rowIdle').classList.toggle('hidden', isRunning || isPaused);
    $('rowRunning').classList.toggle('hidden', !isRunning);
    $('rowPaused').classList.toggle('hidden', !isPaused);

    if (isRunning) {
      dot.className = 'dot running';
      title.textContent = `正在抓取：${collectorState.pageLabel}`;
      sub.textContent = `已擷取 ${collectorState.count} 篇（圖 ${collectorState.imageCount} · 影 ${collectorState.videoCount}）`;
      liveNote.classList.remove('hidden');
      liveNote.textContent = `自動捲動中… 網路層已緩衝 ${collectorState.networkBuffered || 0} 篇完整媒體資料`;
    } else if (isPaused) {
      dot.className = 'dot warn';
      title.textContent = `已暫停：${collectorState.pageLabel}`;
      sub.textContent = `已擷取 ${collectorState.count} 篇，可繼續或直接匯出`;
      liveNote.classList.remove('hidden');
      liveNote.textContent = `已暫停於 ${collectorState.count} 篇`;
    } else {
      dot.className = 'dot ready';
      title.textContent = `${collectorState.pageLabel} 就緒`;
      sub.textContent = collectorState.status === 'done'
        ? `${collectorState.stopReason || '抓取完成'}（本次 ${collectorState.count} 篇）`
        : (collectorState.networkBuffered > 0
          ? `已預載 ${collectorState.networkBuffered} 篇網路媒體資料，可立即抓取`
          : '支援自動捲動批次抓取，或單次擷取目前畫面');
      liveNote.classList.toggle('hidden', collectorState.status !== 'done');
      if (collectorState.status === 'done') {
        liveNote.textContent = `✔ ${collectorState.stopReason || '完成'}，圖 ${collectorState.imageCount} 張 · 影 ${collectorState.videoCount} 支`;
      }
    }
  }

  function typeLabel(t) {
    if (t === 'video') return '🎬 影片';
    if (t === 'carousel') return '📑 輪播';
    return '🖼️ 圖片';
  }

  function renderStaged() {
    const filtered = getFilteredItems();
    const total = stagedItems.length;
    const count = filtered.length;

    let imgCount = 0;
    let vidCount = 0;
    filtered.forEach((it) => {
      imgCount += (it.imageUrls || []).length;
      vidCount += (it.videoUrls || []).length;
    });

    $('totalBadge').textContent = mediaFilter === 'all' ? `${total} 篇` : `${count} / ${total} 篇`;
    $('statImages').textContent = `圖片 ${imgCount}`;
    $('statVideos').textContent = `影片 ${vidCount}`;
    $('statsRow').classList.toggle('hidden', total === 0);
    $('emptyHint').classList.toggle('hidden', total > 0);
    $('btnTogglePreview').classList.toggle('hidden', total === 0);

    $('btnExportXlsx').disabled = count === 0;
    $('btnExportCsv').disabled = count === 0;
    $('btnExportJson').disabled = count === 0;
    $('btnClearAll').disabled = total === 0;

    const previewEl = $('previewList');
    previewEl.classList.toggle('hidden', !previewExpanded || count === 0);
    $('btnTogglePreview').textContent = previewExpanded ? '收合清單' : '預覽清單';

    if (previewExpanded && count > 0) {
      previewEl.innerHTML = '';
      filtered.slice(0, 40).forEach((item) => {
        const card = document.createElement('div');
        card.className = 'preview-item';

        const top = document.createElement('div');
        top.className = 'preview-top';
        const badge = document.createElement('span');
        badge.className = 'type-badge';
        badge.textContent = typeLabel(item.mediaType);

        const mediaInfo = document.createElement('span');
        const iCnt = (item.imageUrls || []).length;
        const vCnt = (item.videoUrls || []).length;
        mediaInfo.textContent = `${item.author ? '@' + item.author + ' · ' : ''}圖${iCnt} 影${vCnt}`;

        top.append(badge, mediaInfo);

        const cap = document.createElement('div');
        cap.className = 'preview-caption';
        cap.textContent = item.content || item.url;

        card.append(top, cap);
        previewEl.appendChild(card);
      });
    }
  }

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  }

  function escapeCsvCell(val) {
    const s = String(val ?? '');
    if (/[",\r\n]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
    return s;
  }

  function formatIso(ts) {
    if (!ts) return '';
    const d = new Date(Number(ts));
    return Number.isNaN(d.getTime()) ? '' : d.toISOString();
  }

  async function syncTick() {
    collectorState = await queryTabStatus();
    renderPageCard();
    await refreshState();
  }

  function startPolling() {
    clearInterval(pollTimer);
    pollTimer = setInterval(async () => {
      if (!collectorState || (collectorState.status !== 'running' && collectorState.status !== 'paused')) return;
      await syncTick();
    }, 1100);
  }

  function bindEvents() {
    document.querySelectorAll('[data-open-url]').forEach((btn) => {
      btn.addEventListener('click', () => {
        chrome.tabs.create({ url: btn.dataset.openUrl });
        window.close();
      });
    });

    $('btnCaptureNow').addEventListener('click', async () => {
      if (!activeTab?.id) return;
      collectorState = await chrome.tabs.sendMessage(activeTab.id, { type: 'IG_CAPTURE_NOW' });
      await syncTick();
      showToast('已擷取目前畫面的貼文與媒體連結！');
    });

    $('btnStart').addEventListener('click', async () => {
      if (!activeTab?.id) return;
      const maxItems = Number($('selectMaxItems').value || 150);
      await chrome.runtime.sendMessage({ type: 'IG_SAVE_SETTINGS', settings: { maxItems } });
      collectorState = await chrome.tabs.sendMessage(activeTab.id, {
        type: 'IG_START_CAPTURE',
        options: { maxItems, reset: true }
      });
      renderPageCard();
      startPolling();
    });

    $('btnPause').addEventListener('click', async () => {
      if (!activeTab?.id) return;
      collectorState = await chrome.tabs.sendMessage(activeTab.id, { type: 'IG_PAUSE_CAPTURE' });
      renderPageCard();
    });

    $('btnResume').addEventListener('click', async () => {
      if (!activeTab?.id) return;
      collectorState = await chrome.tabs.sendMessage(activeTab.id, { type: 'IG_RESUME_CAPTURE' });
      renderPageCard();
      startPolling();
    });

    const stopHandler = async () => {
      if (!activeTab?.id) return;
      collectorState = await chrome.tabs.sendMessage(activeTab.id, { type: 'IG_STOP_CAPTURE' });
      await syncTick();
    };
    $('btnStop').addEventListener('click', stopHandler);
    $('btnFinish').addEventListener('click', stopHandler);

    $('selectMediaFilter').addEventListener('change', async () => {
      mediaFilter = $('selectMediaFilter').value || 'all';
      await chrome.runtime.sendMessage({ type: 'IG_SAVE_SETTINGS', settings: { mediaFilter } });
      renderStaged();
    });

    $('btnTogglePreview').addEventListener('click', () => {
      previewExpanded = !previewExpanded;
      renderStaged();
    });

    $('btnExportXlsx').addEventListener('click', () => {
      const items = getFilteredItems();
      if (!items.length || !XlsxWriter) return;
      const blob = XlsxWriter.createIgXlsxBlob(items);
      const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
      downloadBlob(blob, `IG_貼文與媒體_${stamp}.xlsx`);
      showToast(`已下載 ${items.length} 筆 XLSX 檔案`);
    });

    $('btnExportCsv').addEventListener('click', () => {
      const items = getFilteredItems();
      if (!items.length) return;
      const headers = ['貼文連結', '類型', '作者帳號', '內文', '圖片連結', '影片連結', '所有媒體連結', '封面圖連結', '標籤', '按讚數', '留言數', '發布時間', '來源頁面'];
      const rows = items.map((it) => [
        it.url || '',
        it.mediaType || '',
        it.author ? `@${it.author}` : '',
        it.content || '',
        (it.imageUrls || []).join(' | '),
        (it.videoUrls || []).join(' | '),
        (it.mediaUrls || []).join(' | '),
        it.coverUrl || '',
        (it.tags || []).join(', '),
        it.likes || 0,
        it.comments || 0,
        formatIso(it.postDate),
        it.sourcePage || ''
      ]);
      const csv = '\uFEFF' + [headers, ...rows].map(r => r.map(escapeCsvCell).join(',')).join('\r\n');
      const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
      downloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `IG_貼文與媒體_${stamp}.csv`);
      showToast(`已下載 ${items.length} 筆 CSV 檔案`);
    });

    $('btnExportJson').addEventListener('click', () => {
      const items = getFilteredItems();
      if (!items.length) return;
      const clean = items.map(({ _source, canonicalUrl, ...rest }) => rest);
      const payload = {
        app: 'IG 貼文與媒體收集器',
        exportedAt: new Date().toISOString(),
        total: clean.length,
        posts: clean
      };
      const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
      downloadBlob(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' }), `IG_貼文與媒體_${stamp}.json`);
      showToast(`已下載 ${items.length} 筆 JSON 檔案`);
    });

    $('btnClearAll').addEventListener('click', async () => {
      await chrome.runtime.sendMessage({ type: 'IG_CLEAR_STAGED' });
      if (activeTab?.id && collectorState && collectorState.status !== 'needs_reload') {
        await chrome.tabs.sendMessage(activeTab.id, { type: 'IG_RESET_TAB' }).catch(() => {});
      }
      await syncTick();
      showToast('已清空收集清單');
    });
  }

  async function init() {
    bindEvents();
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    activeTab = tabs[0] || null;

    await refreshState();
    collectorState = await queryTabStatus();
    renderPageCard();
    startPolling();
  }

  init();
})();
