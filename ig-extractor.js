/* =========================================================
   IG 貼文與媒體收集器 — 核心解析引擎（網路層 + DOM 雙引擎）
   支援：首頁動態、個人檔案、探索、珍藏、單篇貼文 / Reels
   並完整擷取貼文內的圖片、影片與輪播多媒體高畫質連結。
========================================================= */
(function initIgExtractor(globalScope) {
  function detectPageInfo(urlStr = location.href) {
    try {
      const u = new URL(urlStr);
      const path = u.pathname.replace(/\/+$/, '') || '/';
      const segs = path.split('/').filter(Boolean);

      if (path === '/') {
        return { type: 'feed', label: '首頁動態' };
      }
      if (/^\/(p|reel|reels|tv)\//i.test(path)) {
        return { type: 'post', label: path.startsWith('/reel') ? '單篇 Reels' : '單篇貼文' };
      }
      if (path.startsWith('/explore')) {
        return { type: 'explore', label: '探索頁面' };
      }
      if (segs.includes('saved')) {
        const idx = segs.indexOf('saved');
        const col = segs[idx + 1] ? decodeURIComponent(segs[idx + 1]) : '';
        const colLabel = col && col !== 'all-posts' && !/^\d+$/.test(col) ? ` · ${col}` : '';
        return { type: 'saved', label: `珍藏頁面${colLabel}` };
      }
      const reserved = new Set(['accounts', 'direct', 'stories', 'reels', 'explore', 'directory', 'about', 'legal']);
      if (segs.length >= 1 && !reserved.has(segs[0].toLowerCase())) {
        const username = segs[0];
        if (segs[1] === 'reels') return { type: 'profile_reels', label: `個人檔案 Reels (@${username})` };
        if (segs[1] === 'tagged') return { type: 'profile_tagged', label: `個人檔案 被標註 (@${username})` };
        return { type: 'profile', label: `個人檔案 (@${username})` };
      }
      if (path.startsWith('/reels')) {
        return { type: 'reels', label: 'Reels 動態' };
      }
      return { type: 'other', label: 'Instagram 頁面' };
    } catch {
      return { type: 'other', label: 'Instagram 頁面' };
    }
  }

  function uniqUrls(arr) {
    const seen = new Set();
    const out = [];
    for (const raw of (arr || [])) {
      if (!raw || typeof raw !== 'string') continue;
      const u = raw.trim();
      if (!/^https?:\/\//i.test(u)) continue;
      if (!seen.has(u)) {
        seen.add(u);
        out.push(u);
      }
    }
    return out;
  }

  function pickBestCandidate(candidates) {
    if (!Array.isArray(candidates) || !candidates.length) return '';
    let best = null;
    let bestScore = -1;
    for (const c of candidates) {
      if (!c || !c.url) continue;
      const w = Number(c.width || 0);
      const h = Number(c.height || 0);
      const score = w * h || w || 0;
      if (score > bestScore) {
        bestScore = score;
        best = c.url;
      }
    }
    return best || candidates[0]?.url || '';
  }

  function pickBestVideoVersion(versions) {
    if (!Array.isArray(versions) || !versions.length) return '';
    let best = null;
    let bestScore = -1;
    for (const v of versions) {
      if (!v || !v.url) continue;
      const w = Number(v.width || 0);
      const h = Number(v.height || 0);
      const score = (w * h) || Number(v.bandwidth || 0) || 0;
      if (score > bestScore) {
        bestScore = score;
        best = v.url;
      }
    }
    return best || versions[0]?.url || '';
  }

  function parseSrcsetLargest(srcset) {
    if (!srcset || typeof srcset !== 'string') return '';
    let bestUrl = '';
    let bestWidth = -1;
    const parts = srcset.split(',');
    for (const p of parts) {
      const segs = p.trim().split(/\s+/);
      const url = segs[0];
      if (!url || !/^https?:\/\//i.test(url)) continue;
      const wMatch = (segs[1] || '').match(/^(\d+)w$/i);
      const w = wMatch ? Number(wMatch[1]) : 0;
      if (w >= bestWidth) {
        bestWidth = w;
        bestUrl = url;
      }
    }
    return bestUrl;
  }

  function extractHashtags(text, maxCount = 12) {
    if (!text) return [];
    const seen = new Set();
    const tags = [];
    const re = /#([^\s#\[\]【】()（）,，。!！?？:：;；/\\]{1,28})/g;
    let m;
    while ((m = re.exec(text)) !== null) {
      const t = m[1].trim();
      if (t && !/^\d+$/.test(t) && !seen.has(t.toLowerCase())) {
        seen.add(t.toLowerCase());
        tags.push(t);
        if (tags.length >= maxCount) break;
      }
    }
    return tags;
  }

  function parseCount(raw) {
    if (typeof raw === 'number' && Number.isFinite(raw)) return Math.max(0, Math.round(raw));
    const s = String(raw || '').trim().replace(/,/g, '');
    if (!s) return 0;
    const m = s.match(/([\d.]+)\s*(萬|万|億|亿|k|m)?/i);
    if (!m) return 0;
    const n = parseFloat(m[1]);
    if (Number.isNaN(n)) return 0;
    const u = (m[2] || '').toLowerCase();
    if (u === 'k') return Math.round(n * 1000);
    if (u === 'm') return Math.round(n * 1000000);
    if (u === '萬' || u === '万') return Math.round(n * 10000);
    if (u === '億' || u === '亿') return Math.round(n * 100000000);
    return Math.round(n);
  }

  function parseTimestamp(raw) {
    if (!raw) return 0;
    if (typeof raw === 'number' && Number.isFinite(raw)) {
      return raw < 1e12 ? Math.round(raw * 1000) : Math.round(raw);
    }
    const p = Date.parse(String(raw));
    return Number.isNaN(p) ? 0 : p;
  }

  function normalizeIgItem(raw) {
    const code = String(raw.code || '').trim();
    const url = raw.url || (code ? `https://www.instagram.com/${raw.isReel ? 'reel' : 'p'}/${code}/` : '');
    if (!url) return null;

    let canonical = '';
    try {
      const u = new URL(url);
      const m = u.pathname.match(/\/(p|reel|tv)\/([A-Za-z0-9_-]+)/i);
      canonical = m ? `instagram.com/${m[1].toLowerCase()}/${m[2]}` : `instagram.com${u.pathname.replace(/\/+$/, '')}`;
    } catch {
      canonical = url.toLowerCase();
    }

    const imageUrls = uniqUrls(raw.imageUrls || []);
    const videoUrls = uniqUrls(raw.videoUrls || []);
    const mediaUrls = uniqUrls([...(raw.mediaUrls || []), ...videoUrls, ...imageUrls]);
    const coverUrl = raw.coverUrl && /^https?:\/\//i.test(raw.coverUrl)
      ? raw.coverUrl
      : (imageUrls[0] || '');

    let mediaType = raw.mediaType || 'image';
    if (!raw.mediaType) {
      if (mediaUrls.length > 1 || imageUrls.length > 1 || videoUrls.length > 1) mediaType = 'carousel';
      else if (videoUrls.length > 0 || url.includes('/reel/')) mediaType = 'video';
      else mediaType = 'image';
    }

    const content = String(raw.content || '').trim();
    const tags = uniqUrls.length ? [] : [];
    const tagSet = new Set();
    const finalTags = [];
    const addTag = (t) => {
      const c = String(t || '').trim().replace(/^#+/, '');
      if (c && !tagSet.has(c.toLowerCase())) {
        tagSet.add(c.toLowerCase());
        finalTags.push(c);
      }
    };
    if (Array.isArray(raw.tags)) raw.tags.forEach(addTag);
    extractHashtags(content, 10).forEach(addTag);

    return {
      id: code || canonical,
      code,
      url,
      canonicalUrl: canonical,
      mediaType,
      author: String(raw.author || '').trim().replace(/^@+/, ''),
      authorName: String(raw.authorName || '').trim(),
      content,
      coverUrl,
      imageUrls,
      videoUrls,
      mediaUrls,
      tags: finalTags.slice(0, 12),
      likes: parseCount(raw.likes || 0),
      comments: parseCount(raw.comments || 0),
      postDate: parseTimestamp(raw.postDate),
      sourcePage: raw.sourcePage || detectPageInfo().label,
      collectedAt: Date.now(),
      _source: raw._source || 'dom'
    };
  }

  function mergeIgItems(existing, incoming) {
    if (!existing) return incoming;
    if (!incoming) return existing;

    const exNet = existing._source === 'network';
    const inNet = incoming._source === 'network';

    const imageUrls = uniqUrls([...(existing.imageUrls || []), ...(incoming.imageUrls || [])]);
    const videoUrls = uniqUrls([...(existing.videoUrls || []), ...(incoming.videoUrls || [])]);
    const mediaUrls = uniqUrls([...(existing.mediaUrls || []), ...(incoming.mediaUrls || []), ...videoUrls, ...imageUrls]);

    const content = (inNet && !exNet)
      ? (incoming.content || existing.content)
      : ((exNet && !inNet) ? (existing.content || incoming.content)
        : (incoming.content.length > existing.content.length ? incoming.content : existing.content));

    const tagSet = new Set();
    const tags = [];
    [...(existing.tags || []), ...(incoming.tags || [])].forEach(t => {
      if (t && !tagSet.has(t.toLowerCase())) {
        tagSet.add(t.toLowerCase());
        tags.push(t);
      }
    });

    const mediaType = (existing.mediaType === 'carousel' || incoming.mediaType === 'carousel' || imageUrls.length > 1 || videoUrls.length > 1)
      ? 'carousel'
      : ((videoUrls.length > 0 || existing.mediaType === 'video' || incoming.mediaType === 'video') ? 'video' : 'image');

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
      tags: tags.slice(0, 12),
      likes: Math.max(existing.likes || 0, incoming.likes || 0),
      comments: Math.max(existing.comments || 0, incoming.comments || 0),
      postDate: (inNet && incoming.postDate) ? incoming.postDate : (existing.postDate || incoming.postDate),
      sourcePage: existing.sourcePage || incoming.sourcePage,
      _source: exNet || inNet ? 'network' : 'dom'
    };
  }

  function extractSlideMedia(slide) {
    if (!slide || typeof slide !== 'object') return { img: '', vid: '' };
    const img =
      pickBestCandidate(slide.image_versions2?.candidates) ||
      pickBestCandidate(slide.display_resources) ||
      slide.display_url ||
      '';
    const vid =
      pickBestVideoVersion(slide.video_versions) ||
      slide.video_url ||
      '';
    return { img, vid };
  }

  function mediaNodeToItem(node, pageLabel) {
    if (!node || typeof node !== 'object') return null;
    const code = node.code || node.shortcode;
    if (!code || typeof code !== 'string') return null;

    const isReel = node.product_type === 'clips' ||
      node.media_type === 2 ||
      node.__typename === 'GraphVideo' ||
      node.__typename === 'XDTGraphVideo' ||
      Boolean(node.is_video);

    const imageUrls = [];
    const videoUrls = [];
    const mediaUrls = [];

    // 輪播貼文（REST carousel_media 或 GraphQL edge_sidecar_to_children）
    const carouselSlides = Array.isArray(node.carousel_media)
      ? node.carousel_media
      : (Array.isArray(node.edge_sidecar_to_children?.edges)
        ? node.edge_sidecar_to_children.edges.map(e => e?.node).filter(Boolean)
        : []);

    if (carouselSlides.length > 0) {
      for (const slide of carouselSlides) {
        const { img, vid } = extractSlideMedia(slide);
        if (img) imageUrls.push(img);
        if (vid) videoUrls.push(vid);
        if (vid) mediaUrls.push(vid);
        else if (img) mediaUrls.push(img);
      }
    } else {
      const { img, vid } = extractSlideMedia(node);
      if (img) imageUrls.push(img);
      if (vid) videoUrls.push(vid);
      if (vid) mediaUrls.push(vid);
      else if (img) mediaUrls.push(img);
    }

    const coverUrl =
      pickBestCandidate(node.image_versions2?.candidates) ||
      pickBestCandidate(node.display_resources) ||
      node.display_url ||
      imageUrls[0] ||
      '';

    const caption =
      (typeof node.caption === 'string' ? node.caption : node.caption?.text) ||
      node.edge_media_to_caption?.edges?.[0]?.node?.text ||
      node.accessibility_caption ||
      '';

    const userObj = node.user || node.owner || {};
    const author = userObj.username || '';
    const authorName = userObj.full_name || '';

    const likes =
      node.like_count ??
      node.edge_liked_by?.count ??
      node.edge_media_preview_like?.count ??
      0;

    const comments =
      node.comment_count ??
      node.edge_media_to_comment?.count ??
      node.edge_media_preview_comment?.count ??
      0;

    const postDate = node.taken_at || node.taken_at_timestamp || 0;

    const mediaType = carouselSlides.length > 0
      ? 'carousel'
      : (videoUrls.length > 0 || isReel ? 'video' : 'image');

    const url = isReel && mediaType === 'video'
      ? `https://www.instagram.com/reel/${code}/`
      : `https://www.instagram.com/p/${code}/`;

    return normalizeIgItem({
      code,
      url,
      isReel: mediaType === 'video',
      mediaType,
      author,
      authorName,
      content: caption,
      coverUrl,
      imageUrls,
      videoUrls,
      mediaUrls,
      likes,
      comments,
      postDate,
      sourcePage: pageLabel,
      _source: 'network'
    });
  }

  function decodeJsonStringLiteral(raw) {
    try {
      return JSON.parse(`"${raw}"`);
    } catch {
      return raw.replace(/\\n/g, '\n').replace(/\\"/g, '"').replace(/\\\//g, '/');
    }
  }

  function decodeHtmlEntities(str) {
    return String(str || '')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
      .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)));
  }

  // 當個人檔案 Reels 格狀 API 回傳 caption: null 時，從同源貼文頁面補齊內文與影片連結
  async function enrichItemFromPermalink(item) {
    if (!item || !item.url) return item;
    try {
      const res = await fetch(item.url, { credentials: 'include' });
      if (!res.ok) return item;
      const html = await res.text();

      let caption = '';
      const capMatch = html.match(/"caption"\s*:\s*\{\s*"text"\s*:\s*"((?:\\.|[^"\\])*)"/);
      if (capMatch && capMatch[1]) {
        caption = decodeJsonStringLiteral(capMatch[1]).trim();
      }

      if (!caption) {
        const metaMatch =
          html.match(/<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']*)["']/i) ||
          html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)["']/i);
        if (metaMatch && metaMatch[1]) {
          let desc = decodeHtmlEntities(metaMatch[1]).trim();
          // 移除 IG meta description 前綴，例如 "123 likes, 4 comments - user on Date: \"實際內文\""
          const colonQuote = desc.match(/:\s*[「"']([\s\S]*?)[」"']\.?$/);
          if (colonQuote && colonQuote[1]) {
            desc = colonQuote[1].trim();
          }
          caption = desc;
        }
      }

      const extraVideos = [];
      const vidUrlMatches = html.matchAll(/"video_url"\s*:\s*"((?:\\.|[^"\\])+)"/g);
      for (const m of vidUrlMatches) {
        const u = decodeJsonStringLiteral(m[1]);
        if (/^https?:\/\//i.test(u)) extraVideos.push(u);
      }
      const vidVerMatches = html.matchAll(/"video_versions"\s*:\s*\[\s*\{[^}]*"url"\s*:\s*"((?:\\.|[^"\\])+)"/g);
      for (const m of vidVerMatches) {
        const u = decodeJsonStringLiteral(m[1]);
        if (/^https?:\/\//i.test(u)) extraVideos.push(u);
      }

      const extraImages = [];
      if (!item.coverUrl) {
        const ogImg = html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']*)["']/i);
        if (ogImg && ogImg[1]) extraImages.push(decodeHtmlEntities(ogImg[1]));
      }

      if (!caption && !extraVideos.length && !extraImages.length) return item;

      return mergeIgItems(item, normalizeIgItem({
        code: item.code,
        url: item.url,
        isReel: item.mediaType === 'video',
        mediaType: item.mediaType,
        author: item.author,
        content: caption || item.content,
        imageUrls: extraImages,
        videoUrls: extraVideos,
        sourcePage: item.sourcePage,
        _source: 'network'
      }));
    } catch {
      return item;
    }
  }

  function walkNetworkNode(node, results, visited, pageLabel, depth = 0) {
    if (!node || typeof node !== 'object' || depth > 20 || visited.has(node)) return;
    visited.add(node);

    if (Array.isArray(node)) {
      for (const el of node) walkNetworkNode(el, results, visited, pageLabel, depth + 1);
      return;
    }

    // 常見 IG 包裝結構：{ media: { code, ... } }
    if (node.media && typeof node.media === 'object' && (node.media.code || node.media.shortcode)) {
      const item = mediaNodeToItem(node.media, pageLabel);
      if (item) results.push(item);
      return;
    }

    // 直接貼文節點
    if ((node.code || node.shortcode) && (
      node.image_versions2 ||
      node.video_versions ||
      node.carousel_media ||
      node.display_url ||
      node.video_url ||
      node.edge_sidecar_to_children ||
      node.caption !== undefined ||
      node.edge_media_to_caption
    )) {
      const item = mediaNodeToItem(node, pageLabel);
      if (item) results.push(item);
      return;
    }

    for (const val of Object.values(node)) {
      if (val && typeof val === 'object') {
        walkNetworkNode(val, results, visited, pageLabel, depth + 1);
      }
    }
  }

  function parseNetworkPayload(_reqUrl, payload) {
    const pageLabel = detectPageInfo().label;
    const results = [];
    walkNetworkNode(payload, results, new WeakSet(), pageLabel, 0);
    return results;
  }

  function isLikelyAvatarImg(img) {
    const alt = (img.getAttribute('alt') || '').toLowerCase();
    if (alt.includes('大頭貼') || alt.includes('profile picture') || alt.includes('avatar')) return true;
    const w = img.naturalWidth || img.width || 0;
    const h = img.naturalHeight || img.height || 0;
    if (w > 0 && w <= 64 && h > 0 && h <= 64) return true;
    return false;
  }

  function extractFromArticle(article, pageLabel) {
    const postLink = article.querySelector('a[href*="/p/"] time, a[href*="/reel/"] time')?.closest('a')
      || article.querySelector('a[href*="/p/"], a[href*="/reel/"]');

    let code = '';
    let url = '';
    if (postLink) {
      const m = (postLink.getAttribute('href') || '').match(/\/(p|reel|tv)\/([A-Za-z0-9_-]+)/i);
      if (m) {
        code = m[2];
        url = `https://www.instagram.com/${m[1].toLowerCase()}/${code}/`;
      }
    } else if (/^\/(p|reel|tv)\/([A-Za-z0-9_-]+)/i.test(location.pathname)) {
      const m = location.pathname.match(/^\/(p|reel|tv)\/([A-Za-z0-9_-]+)/i);
      code = m[2];
      url = `https://www.instagram.com/${m[1].toLowerCase()}/${code}/`;
    }
    if (!url) return null;

    // 作者
    let author = '';
    const headerLink = article.querySelector('header a[href^="/"]');
    if (headerLink) {
      const m = (headerLink.getAttribute('href') || '').match(/^\/([A-Za-z0-9._]+)\/?$/);
      if (m) author = m[1];
    }

    // 圖片與影片連結
    const imageUrls = [];
    const videoUrls = [];

    article.querySelectorAll('img').forEach((img) => {
      if (isLikelyAvatarImg(img)) return;
      const best = parseSrcsetLargest(img.getAttribute('srcset')) || img.getAttribute('src') || '';
      if (best && /^https?:\/\//i.test(best)) imageUrls.push(best);
    });

    article.querySelectorAll('video').forEach((vid) => {
      const poster = vid.getAttribute('poster') || '';
      if (poster && /^https?:\/\//i.test(poster)) imageUrls.push(poster);
      const src = vid.getAttribute('src') || vid.querySelector('source')?.getAttribute('src') || '';
      if (src && /^https?:\/\//i.test(src)) videoUrls.push(src);
    });

    // 內文
    let content = '';
    const captionCandidates = article.querySelectorAll('h1, span[dir="auto"]');
    for (const el of captionCandidates) {
      const t = (el.innerText || el.textContent || '').trim();
      if (t.length > content.length && t.length > 6 && t !== author) {
        content = t;
      }
    }

    const timeEl = article.querySelector('time[datetime]');
    const postDate = timeEl?.getAttribute('datetime') || 0;

    return normalizeIgItem({
      code,
      url,
      author,
      content,
      imageUrls,
      videoUrls,
      postDate,
      sourcePage: pageLabel,
      _source: 'dom'
    });
  }

  function extractFromDom() {
    const pageInfo = detectPageInfo();
    const pageLabel = pageInfo.label;
    const items = [];
    const seen = new Set();

    // 1. 先掃描 article（首頁動態 / 單篇貼文）
    document.querySelectorAll('article').forEach((article) => {
      const item = extractFromArticle(article, pageLabel);
      if (item && !seen.has(item.canonicalUrl)) {
        seen.add(item.canonicalUrl);
        items.push(item);
      }
    });

    // 2. 再掃描格狀列表（個人檔案 / 探索 / 珍藏）
    const profileAuthorMatch = location.pathname.match(/^\/([A-Za-z0-9._]+)\/(?:reels|tagged)?\/?$/);
    const reserved = new Set(['explore', 'saved', 'reels', 'direct', 'accounts', 'stories']);
    const fallbackAuthor = (profileAuthorMatch && !reserved.has(profileAuthorMatch[1].toLowerCase()))
      ? profileAuthorMatch[1]
      : '';

    const root = document.querySelector('main') || document;
    root.querySelectorAll('a[href*="/p/"], a[href*="/reel/"], a[href*="/tv/"]').forEach((a) => {
      const href = a.getAttribute('href') || '';
      const m = href.match(/\/(p|reel|tv)\/([A-Za-z0-9_-]+)/i);
      if (!m) return;
      const kind = m[1].toLowerCase();
      const code = m[2];
      const url = `https://www.instagram.com/${kind}/${code}/`;
      const canon = `instagram.com/${kind}/${code}`;
      if (seen.has(canon)) return;
      seen.add(canon);

      const img = a.querySelector('img');
      const imgUrl = img ? (parseSrcsetLargest(img.getAttribute('srcset')) || img.getAttribute('src') || '') : '';
      const alt = (img?.getAttribute('alt') || '').trim();

      let author = fallbackAuthor;
      if (!author && alt) {
        const byMatch = alt.match(/(?:Photo|Video|Post|Reel)\s+by\s+([A-Za-z0-9._]+)/i);
        if (byMatch) author = byMatch[1];
      }

      const item = normalizeIgItem({
        code,
        url,
        isReel: kind === 'reel',
        mediaType: kind === 'reel' ? 'video' : 'image',
        author,
        content: alt,
        coverUrl: imgUrl,
        imageUrls: imgUrl ? [imgUrl] : [],
        sourcePage: pageLabel,
        _source: 'dom'
      });
      if (item) items.push(item);
    });

    return items;
  }

  globalScope.IgExtractor = {
    detectPageInfo,
    normalizeIgItem,
    mergeIgItems,
    parseNetworkPayload,
    extractFromDom,
    enrichItemFromPermalink
  };
})(typeof self !== 'undefined' ? self : window);
