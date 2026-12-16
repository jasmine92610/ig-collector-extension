# IG 貼文與媒體收集器（獨立 Chrome 擴充功能）

專屬於 Instagram 的資料與媒體收集擴充功能（Manifest V3），可獨立使用、不依賴任何外部網站。

## 功能特色

1. **支援所有 Instagram 頁面**
   - **首頁動態**（`instagram.com/`）
   - **個人檔案**（`instagram.com/<帳號>/`、`Reels`、`被標註`）
   - **探索頁面**（`instagram.com/explore/`）
   - **珍藏／收藏夾**（`instagram.com/.../saved/...`）
   - **單篇貼文 / Reels**（`/p/...`、`/reel/...`）
2. **一併抓取貼文內的圖片與影片連結**
   - 採用 **網路 API 被動攔截 + DOM 備援** 雙引擎，自動取得最高畫質的圖片連結（`imageUrls`）、影片 / Reels 直連網址（`videoUrls`）、輪播多圖／多影片全部媒體連結（`mediaUrls`）與封面圖（`coverUrl`）。
3. **三種匯出格式**
   - **XLSX**（標準 Excel 檔，表頭凍結、繁體中文與 Emoji 正常顯示）
   - **CSV**（UTF-8 BOM，Excel 開啟不亂碼）
   - **JSON**（含完整陣列結構，適合程式再處理）
4. **支援單次「擷取目前畫面」與「自動捲動批次抓取」**，並可依類型篩選（全部 / 僅影片 / 僅單圖 / 僅輪播）。

## 安裝方式

1. 開啟 Chrome 網址列：`chrome://extensions/`
2. 打開右上角 **開發人員模式**
3. 點擊 **載入未封裝項目**，選擇本資料夾即可使用。
