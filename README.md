# 省錢羅盤

台灣消費優惠與理財資訊整理站。消費前選通路、填金額，就能比較本站收錄的信用卡與行動支付的估算回饋、上限、條件與到期日；另外整理數位帳戶活存利率、通路會員疊加攻略與理財制度資訊。

- 每筆資料都附**官方來源連結、查核日（或整理日）、有效期間**，過期自動標示且不參與排行。
- 排行只比較本站收錄的卡片與支付工具，金額是依輸入金額估算；需要達成資格、任務或登錄才有的回饋會標出條件，並另外標出「不需資格或登錄」的最高回饋。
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
npm run check      # 檢查 dist/ 的連結、必要標記、內容安全政策、無外部資源與追蹤碼
node scripts/serve.mjs dist 4173        # 本機預覽（只監聽 127.0.0.1；要讓區域網路的裝置連線時加 HOST=0.0.0.0）
node scripts/make-og.mjs                # 重新產生分享預覽圖 src/assets/og.png（需 Playwright；圖是自製的，不含任何機構標誌）
node tests/e2e.mjs http://localhost:4173 # 桌機與手機的實機驗收（需 Playwright）
SPA=1 OUT_DIR=dist-spa node build.mjs && node tests/e2e-spa.mjs http://localhost:4174 # 單頁版（只用 #hash 路由）的實機驗收，需先用 serve.mjs 服務 dist-spa
```

建置時可用的環境變數：

| 變數 | 用途 |
| --- | --- |
| `SITE_URL` | 正式網址，用於 canonical、`og:url`、`og:image`、sitemap 與 robots.txt。沒設定時依序採用 Vercel 的 `VERCEL_PROJECT_PRODUCTION_URL`、Cloudflare Pages 的 `CF_PAGES_URL`（取專案固定的 `pages.dev` 網域）；都沒有才用預設值，並在 CI 環境印出提醒。GitHub Pages 由 `pages.yml` 傳入。**綁自訂網域時請明確設定** |
| `REPO_URL` | 原始碼所在的 repo（只接受 https）。**有設定才會輸出**頁尾的「回報錯誤」、關於頁的「原始碼與資料」與回報管道；沒設定就不輸出這些連結，避免把讀者帶到不存在的頁面。GitHub Pages 由 `pages.yml` 傳入，Vercel、Cloudflare Pages 要自己在專案的環境變數裡設定（沒設定時建置會印出提醒） |
| `BUILD_DATE` | 以指定日期建置（`YYYY-MM-DD`），用來模擬換期日等情況 |
| `LINK_STYLE=explicit` | 連結補上 `index.html`，供不支援目錄索引的代管環境 |
| `SPA=1` | 產生單頁版（單一 `index.html`、只用 `#hash` 路由） |
| `OUT_DIR`、`DATA_DIR` | 輸出資料夾（必須在專案底下）與資料來源資料夾，主要給測試用 |

`scripts/check-dist.mjs` 用同一套規則（`scripts/site-url.mjs` 的 `resolveSiteUrl`，含代管平台提供的網域）決定正式網址，產物的 canonical、sitemap、robots.txt 指向別的網域時會失敗；讀不到任何設定（本機、沒有傳入變數的 CI）時只檢查產物內部彼此一致。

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
| `src/assets/theme.js` | 在畫面出現前套用深淺色與 `js` 標記（獨立檔案，頁面裡沒有行內指令） |
| `src/assets/og.png` | 分享預覽圖（`scripts/make-og.mjs` 產生） |
| `build.mjs` | 靜態網站產生器 |
| `scripts/` | 驗證、合併、檢查、讀取官方動態頁面的工具；`site-url.mjs` 決定正式網址 |
| `tests/` | 單元測試與實機驗收 |

## 版面與無障礙的慣例

- **沒有 JavaScript 也能用**：`<head>` 載入的 `assets/theme.js` 會替 `<html>` 加上 `js`。樣式只在有 `js` 時才收合手機選單；查詢器、篩選框、「我有這張」等只靠指令運作的元件，在沒有 `js` 時不顯示（`.js-only` 同理）。各通路頁的排行前 12 名、帳戶利息估算都是建置時就寫進 HTML。
- **程式沒載入成功時退回沒有 JavaScript 的樣子**：`assets/app.js` 一執行就在 `<html>` 留下 `data-app`；`theme.js` 在 `DOMContentLoaded` 時沒看到這個記號（模組或它匯入的 `engine.js`、`render.js` 載入失敗、瀏覽器不支援模組）就把 `js` 收回，選單展開、查詢器與按鈕不顯示。只給這種情況看的說明用 `.no-js-only`（有 `js` 時隱藏），不用 `<noscript>`，因為後者在「有 JavaScript 但程式沒載入」時不會顯示。單頁版沒有程式就無法換頁，所以它的說明只請讀者開啟 JavaScript 後重新整理，不把人引到走不通的連結。
- **收合不刪除**：結果卡與帳戶列預設只顯示回饋率／利率、估算金額、上限或適用金額、到期日與提醒標籤；條件、排除項目、官方來源與查核日收在 `<details>` 裡，列印時自動展開。
- **播報只講重點**：整份排行不放進 live region。查詢器用 `#r-status`（`role="status"`）播報一句摘要；通路搜尋是 combobox＋listbox，焦點留在輸入框。
- **單頁版的 hash 就是路由**：頁內連結（跳到主要內容、看排行）由 `app.js` 接手捲動與移動焦點，不改 hash。

## 內容與安全的慣例

- **「最高」一定帶範圍與條件**：標題與說明文字不點名單一卡片，只寫「本站收錄的 N 張卡中，以消費 NT$1,000 估算」的金額；第一名需要資格、任務或登錄時，答案分成「不需資格或登錄，估算最高」與「達成條件後最高」兩列。信用卡列表寫「收錄的回饋中最高 X%」，並帶條件標籤與有效狀態（過期後瀏覽器端會改標）。
- **沒有資料就不做頁面**：整個類別都沒有適用回饋的類別，不出現在通路清單；底下只有一個通路的不產生類別頁，有多個通路的改成不列入 sitemap 的導覽頁。搜尋這些類別的名稱時，直接建議底下的通路。
- **輸出一律跳脫、網址只接受 https**：`build.mjs` 與 `render.js` 自己把關（`safeUrl`），不依賴資料驗證先跑過；通路、卡片等 id 格式不對時建置直接中止。`npm run validate` 另外檢查通路表、`freshness.json` 與 `source-state.json`。
- **內容安全政策不含 `unsafe-inline`**：頁面沒有行內指令、行內樣式與事件屬性。政策寫在每頁的 `<meta http-equiv>`（GitHub Pages、Cloudflare Pages 沒有回應標頭可設時也有效），Vercel 另外在 `vercel.json` 設定回應標頭（多一條 `frame-ancestors`）。單頁版要在第三方代管環境裡執行、必須保留 `src/hot-snippet.html` 的行內片段，所以不加這個 meta。
- **靜態資產帶內容版本**：`assets/*.js`、`style.css` 的網址帶 `?v=<內容雜湊>`，模組之間的 `import` 也一樣，更新後不會混到舊檔。
- **資料檔只帶用得到的欄位**：`dist/data/site-data.json` 不含查核摘錄等只在建置時用到的欄位；通路頁的下拉選單只先輸出目前這一項，其餘由瀏覽器端補上。

## 更新資料

網站設計成自動保持最新，完整說明與作業手冊在 [docs/AUTO_UPDATE.md](docs/AUTO_UPDATE.md)。下面是**設計上的排程**；排程要在代管平台上啟用才會執行，實際最近一次的建置日與來源比對日以網站「關於」頁顯示的日期為準：

- **每天**：代管平台依當天日期重新合併與建置，過期優惠自動下架。本站目前由 Vercel 代管：Vercel 專案連接這個 repo 之後，每次推送到 `main` 都會重新部署，`watch.yml` 每天把來源檢查的結果寫回 `main`，所以每天至少重建一次。沒有連接 repo 的平台，可以把平台提供的 Deploy Hook 網址存成 repo secret `DEPLOY_HOOK_URL`，`watch.yml` 每天檢查完會觸發一次重新部署；兩者都沒有就不會每天重建。沒有重新部署的期間，瀏覽器端仍會依當天日期標示或收起過期的資料，並在頁面超過兩天沒有重新產生時顯示提醒。
- **每天**：`watch.yml` 讀取可以自動比對的官方來源（目前 191 個來源中的 82 個；其餘需要執行程式才有內容或會擋自動讀取），把有變動、即將到期、查核過久的資料列成待複查清單（`data/freshness.json` 與 `data-refresh` 議題），網站上同步標示「官方頁面有更新，待複查」。
- **每週與每月 1 日**：由人工或另外設定的排程工作依作業手冊複查清單上的資料、補上新一期權益，送出只含 `data/` 的合併請求。這一層不在 repo 的工作流程裡，沒有設定就不會發生。
- **自動合併**：目標分支是 `main`、來自本 repo 分支、只改 `data/` 且檢查全過的合併請求，由 `data-pr.yml` 自動合併並重新部署；合併時鎖定檢查過的那個 commit（可用 repo 變數 `AUTO_MERGE_DATA=off` 改成人工審核）。

手動更新：

1. 依 `docs/DATA_SCHEMA.md` 修改 `data/catalog/<領域>.json`，每筆都要有官方來源、查核日與有效期間。
2. `npm run validate && npm run refresh`。
3. 推送後自動部署。

資料以銀行、支付業者、商家與政府機關的官方來源為依據，不轉載其他比較網站的整理內容。多數資料直接對照官方頁面或文件；官方頁面需要執行程式才顯示、無法直接讀取時，改依搜尋引擎顯示的官方頁面摘要整理（目前約四分之一的資料），這類資料在網站上逐筆標示「依官方資訊的搜尋摘要整理」，日期寫「整理」而不是「查核」；把握度低的另外標「待確認」，不列為估算最高。文字為自行改寫的摘要，不使用卡面圖片與機構標誌。

## 部署

每個平台的建置都是同一串：依當天日期合併資料 → 驗證 → 建置 → 檢查產物。

- **Vercel**：匯入此 repo 即可，設定在 `vercel.json`（建置指令 `node scripts/merge-research.mjs && node scripts/validate-site-data.mjs && node build.mjs && node scripts/check-dist.mjs`，輸出 `dist`）。正式網址取自 Vercel 提供的正式網域。Hobby 方案僅限非商業用途。
- **GitHub Pages**（選用，預設停用）：Settings → Pages → Source 選「GitHub Actions」，再把 `.github/workflows/pages.yml` 開頭註解掉的 push 與 schedule 兩段打開，之後會在推送與每日排程時部署，正式網址與 repo 連結由工作流程傳入。
- **Cloudflare Pages**：建置指令同 Vercel 那一串，輸出目錄 `dist`。正式網址預設取專案的 `pages.dev` 網域；綁自訂網域時請設定環境變數 `SITE_URL`。Cloudflare Pages 不讀 `vercel.json` 的回應標頭，內容安全政策由每頁的 meta 提供。

部署到 Vercel 或 Cloudflare Pages 時，請在專案的環境變數設定 `REPO_URL`（這個 repo 的 https 網址），頁尾的「回報錯誤」與關於頁的「原始碼與資料」才會出現；fork 或搬到別的 repo 時也是改這個變數。

## 聲明

本站是民間獨立整理的資訊站，內容為一般性資訊，不構成個別的財務、投資、稅務或法律建議。優惠以各機構官方公告為準。程式碼採 MIT 授權。
