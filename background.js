/* =========================================================
   IG 貼文與媒體收集器 — Background Service Worker
   負責管理跨分頁暫存的抓取結果與徽章計數
========================================================= */
const DEFAULT_SETTINGS = {
  maxItems: 150,
  mediaFilter: 'all' // 'all' | 'video' | 'image' | 'carousel'
};

function updateBadge(count) {
  try {
    chrome.action.setBadgeText({ text: count > 0 ? String(count > 999 ? '999+' : count) : '' });
    chrome.action.setBadgeBackgroundColor({ color: '#C13584' });
  } catch {
    // ignore
  }
}

function mergeTwoItems(existing, incoming) {
  if (!existing) return incoming;
  if (!incoming) return existing;

  const exNet = existing._source === 'network';
  const inNet = incoming._source === 'network';

  const uniq = (arr) => [...new Set((arr || []).filter(Boolean))];
  const imageUrls = uniq([...(existing.imageUrls || []), ...(incoming.imageUrls || [])]);
  const videoUrls = uniq([...(existing.videoUrls || []), ...(incoming.videoUrls || [])]);
  const mediaUrls = uniq([...(existing.mediaUrls || []), ...(incoming.mediaUrls || []), ...videoUrls, ...imageUrls]);

  const content = (inNet && !exNet)
    ? (incoming.content || existing.content)
    : ((exNet && !inNet) ? (existing.content || incoming.content)
      : (incoming.content.length > existing.content.length ? incoming.content : existing.content));

  const tags = uniq([...(existing.tags || []), ...(incoming.tags || [])]).slice(0, 15);
  const mediaType = videoUrls.length > 0 && imageUrls.length > 1
    ? 'carousel'
    : (inNet ? (incoming.mediaType || existing.mediaType) : (existing.mediaType || incoming.mediaType));

  return {
    ...existing,
    url: incoming.url.length >= existing.url.length ? incoming.url : existing.url,
    author: incoming.author || existing.author,
    authorName: incoming.authorName || existing.authorName,
    content,
    mediaType,
    coverUrl: (inNet && incoming.coverUrl) ? incoming.coverUrl : (existing.coverUrl || incoming.coverUrl || imageUrls[0] || ''),
    imageUrls,
    videoUrls,
    mediaUrls,
    tags,
    likes: Math.max(existing.likes || 0, incoming.likes || 0),
    comments: Math.max(existing.comments || 0, incoming.comments || 0),
    postDate: (inNet && incoming.postDate) ? incoming.postDate : (existing.postDate || incoming.postDate),
    sourcePage: existing.sourcePage || incoming.sourcePage,
    _source: exNet || inNet ? 'network' : 'dom'
  };
}

async function mergeIntoStaging(incomingItems = []) {
  const store = await chrome.storage.local.get(['stagedItems']);
  const map = new Map();
  for (const item of (store.stagedItems || [])) {
    if (item && item.canonicalUrl) map.set(item.canonicalUrl, item);
  }
  for (const item of incomingItems) {
    if (!item || !item.canonicalUrl) continue;
    map.set(item.canonicalUrl, mergeTwoItems(map.get(item.canonicalUrl), item));
  }
  const merged = [...map.values()];
  await chrome.storage.local.set({ stagedItems: merged });
  updateBadge(merged.length);
  return merged;
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || !msg.type) return;

  if (msg.type === 'IG_CAPTURE_UPDATE') {
    mergeIntoStaging(msg.items || []).then((staged) => {
      sendResponse({ ok: true, totalStaged: staged.length });
    });
    return true;
  }

  if (msg.type === 'IG_GET_STATE') {
    chrome.storage.local.get(['settings', 'stagedItems']).then((store) => {
      const settings = { ...DEFAULT_SETTINGS, ...(store.settings || {}) };
      const stagedItems = Array.isArray(store.stagedItems) ? store.stagedItems : [];
      updateBadge(stagedItems.length);
      sendResponse({ settings, stagedItems });
    });
    return true;
  }

  if (msg.type === 'IG_SAVE_SETTINGS') {
    chrome.storage.local.get(['settings']).then((store) => {
      const next = { ...DEFAULT_SETTINGS, ...(store.settings || {}), ...(msg.settings || {}) };
      return chrome.storage.local.set({ settings: next }).then(() => sendResponse({ ok: true, settings: next }));
    });
    return true;
  }

  if (msg.type === 'IG_CLEAR_STAGED') {
    chrome.storage.local.set({ stagedItems: [] }).then(() => {
      updateBadge(0);
      sendResponse({ ok: true });
    });
    return true;
  }
});
