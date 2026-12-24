# 省錢羅盤

台灣消費優惠與理財資訊整理站。消費前選通路、填金額，就能比較各信用卡與行動支付的估算回饋、上限、條件與到期日；另外整理數位帳戶活存利率、通路會員疊加攻略與理財制度資訊。

- 每筆資料都附**官方來源連結、查核日、有效期間**，過期自動標示且不參與排行。
- 中立：沒有辦卡導流連結、推薦碼、廣告或追蹤程式。
- 純靜態網站，零相依，Node 20 以上即可建置。

## 指令

```bash
npm run merge      # data/catalog/*.json → data/site/*.json（合併、去除過期、去重、套用覆寫）
npm run validate   # 驗證 data/catalog 是否符合 docs/DATA_SCHEMA.md
npm run freshness  # 比對官方來源頁面，列出有變動、即將到期、查核過久的資料
npm run refresh    # 合併 → 驗證 → 測試 → 建置 → 檢查，一次跑完
npm test           # 單元測試：回饋試算引擎、合併腳本與資料驗證
npm run build      # 產生 dist/
npm run check      # 檢查 dist/ 的連結、必要標記、無外部資源與追蹤碼
node scripts/serve.mjs dist 4173        # 本機預覽
node tests/e2e.mjs http://localhost:4173 # 桌機與手機的實機驗收（需 Playwright）
SPA=1 OUT_DIR=dist-spa node build.mjs && node tests/e2e-spa.mjs http://localhost:4174 # 單頁版（只用 #hash 路由）的實機驗收，需先用 serve.mjs 服務 dist-spa
```

建置時可用的環境變數：`SITE_URL`（正式網址，用於 canonical 與 sitemap）、`BUILD_DATE`、`LINK_STYLE=explicit`（連結補上 `index.html`，供不支援目錄索引的代管環境）。

## 結構

| 路徑 | 內容 |
| --- | --- |
| `data/channels.json` | 通路與類別分類表（含類別回退鏈） |
| `data/catalog/` | **唯一的資料來源**：各領域的卡片、帳戶、支付、通路、理財資料 |
| `data/overrides.json` | 人工覆寫層：補條款排除的通路、收窄適用範圍，每筆附理由 |
| `data/research/` | 首次建站時的蒐集、查核、整理原始紀錄（只供追溯，不參與建置） |
| `data/source-state.json`、`data/freshness.json` | 官方來源監看的狀態與結果（程式寫入） |
| `data/site/` | 合併後、網站實際使用的資料與合併報告 |
| `docs/DATA_SCHEMA.md` | 資料規格 |
| `docs/AUTO_UPDATE.md` | 自動更新機制與資料更新作業手冊 |
| `src/assets/engine.js` | 回饋試算與排序（建置與瀏覽器共用） |
| `src/assets/render.js` | 共用版面片段 |
| `src/assets/app.js` | 瀏覽器端互動：查詢器、到期重算、我的卡、利息試算 |
| `build.mjs` | 靜態網站產生器 |
| `scripts/` | 驗證、合併、檢查、讀取官方動態頁面的工具 |
| `tests/` | 單元測試與實機驗收 |

## 版面與無障礙的慣例

- **沒有 JavaScript 也能用**：`<head>` 的行內指令會替 `<html>` 加上 `js`。樣式只在有 `js` 時才收合手機選單；查詢器、篩選框、「我有這張」等只靠指令運作的元件，在沒有 `js` 時不顯示（`.js-only` 同理）。各通路頁的排行前 12 名、帳戶利息估算都是建置時就寫進 HTML。
- **收合不刪除**：結果卡與帳戶列預設只顯示回饋率／利率、估算金額、上限或適用金額、到期日與提醒標籤；條件、排除項目、官方來源與查核日收在 `<details>` 裡，列印時自動展開。
- **播報只講重點**：整份排行不放進 live region。查詢器用 `#r-status`（`role="status"`）播報一句摘要；通路搜尋是 combobox＋listbox，焦點留在輸入框。
- **單頁版的 hash 就是路由**：頁內連結（跳到主要內容、看排行）由 `app.js` 接手捲動與移動焦點，不改 hash。

## 更新資料

網站設計成自動保持最新，完整說明與作業手冊在 [docs/AUTO_UPDATE.md](docs/AUTO_UPDATE.md)：

- **每天**：`pages.yml` 依當天日期重新合併與建置，過期優惠自動下架；`watch.yml` 讀取每筆資料的官方來源比對內容，把有變動、即將到期、查核過久的資料列成待複查清單（`data/freshness.json` 與 `data-refresh` 議題），網站上同步標示「官方頁面有更新，待複查」。
- **每週與每月 1 日**：由 Claude Code 排程工作（或人工）依作業手冊複查清單上的資料、補上新一期權益，送出只含 `data/` 的合併請求。
- **自動合併**：只改 `data/` 且檢查全過的合併請求由 `data-pr.yml` 自動合併並重新部署（可用 repo 變數 `AUTO_MERGE_DATA=off` 改成人工審核）。

手動更新：

1. 依 `docs/DATA_SCHEMA.md` 修改 `data/catalog/<領域>.json`，每筆都要有官方來源、查核日與有效期間。
2. `npm run validate && npm run refresh`。
3. 推送後自動部署。

資料只採用銀行、支付業者、商家與政府機關的官方一手來源，不轉載其他比較網站的整理內容。文字為自行改寫的摘要，不使用卡面圖片與機構標誌。

## 部署

- **Vercel**：匯入此 repo 即可，設定在 `vercel.json`（建置指令 `node build.mjs`，輸出 `dist`）。Hobby 方案僅限非商業用途。
- **GitHub Pages**：Settings → Pages → Source 選「GitHub Actions」，`.github/workflows/pages.yml` 會在推送與每日排程時部署。
- **Cloudflare Pages**：建置指令 `node build.mjs`，輸出目錄 `dist`。

## 聲明

本站是民間獨立整理的資訊站，內容為一般性資訊，不構成個別的財務、投資、稅務或法律建議。優惠以各機構官方公告為準。程式碼採 MIT 授權。
