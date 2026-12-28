# 省錢羅盤

台灣消費優惠與理財資訊整理站。消費前選通路、填金額，就能比較本站收錄的信用卡與行動支付的估算回饋、上限、條件與到期日；另外整理數位帳戶活存利率、通路會員疊加攻略與理財制度資訊。「附近」頁（`/nearby/`）用地圖與清單列出附近有哪些本站收錄的連鎖通路、在那裡刷哪張卡的回饋率（店點來自 OpenStreetMap）；「我的羅盤」把查詢、看條件、比較這些動作記成等級與徽章，只存在使用者自己的瀏覽器。另外有「店家活動」：品牌自己辦、和付款方式無關的門市活動（買一送一、第二件優惠這類），由總開關決定要不要出現，見下面「店家活動」一節。

- 每筆資料都附**官方來源連結、查核日（或整理日）、有效期間**，過期自動標示且不參與排行。
- 排行只比較本站收錄的卡片與支付工具，金額是依輸入金額估算；需要達成資格、任務或登錄才有的回饋會標出條件，並另外標出「不需資格或登錄」的最高回饋。
- 中立：沒有辦卡導流連結、推薦碼、廣告或追蹤程式。「我的羅盤」的進度要使用者同意才儲存，只存在使用者自己的瀏覽器，不回傳；地圖沒有付費露出，圖釘不因通路而異。
- 純靜態網站，零相依，Node 20 以上即可建置。

## 指令

```bash
npm run merge      # data/catalog/*.json → data/site/*.json（合併、去除過期、去重、套用覆寫）
npm run validate   # 驗證 data/catalog 是否符合 docs/DATA_SCHEMA.md
npm run freshness  # 比對官方來源頁面，列出有變動、即將到期、查核過久的資料
npm run refresh    # 合併 → 驗證 → 測試 → 建置 → 檢查，一次跑完
npm test           # 單元測試：回饋試算引擎、合併腳本、資料驗證、店點管線、店家活動、建置與遊戲化規則
npm run geo        # 向 Overpass 取得店點、把關後寫回 data/geo/（平常由 geo.yml 每週執行；要連得到 overpass-api.de）
node scripts/fetch-places.mjs --from-dir=<存了各批原始回應的資料夾> --out=/tmp/geo-try --report=/tmp/geo-try/report.md  # 不連線，重播已存的 Overpass 回應（校正對照表用）
npm run promos:probe -- --today         # 店家活動今天還要不要對照（不連網）；其他用法見 docs/PROMOS_RUNBOOK.md
npm run promos:precheck                 # 店家活動送出前的整串檢查，和資料合併請求的檢查同一組；比較基準用 PROMO_BASE 指定，預設 origin/main
node scripts/promo-audit.mjs            # 每週抽查這次要核對哪幾筆（讀 GitHub 上的抽查議題，不連品牌官網）
node scripts/promo-switch.mjs --set=on  # 打開店家活動的總開關（off 是關掉）；只改 promos.config.json 的 enabled
npm run build      # 產生 dist/（先跑過 npm run merge，店家活動才有資料）
npm run check      # 檢查 dist/ 的連結、必要標記、內容安全政策、無外部資源與追蹤碼
node scripts/serve.mjs dist 4173        # 本機預覽（只監聽 127.0.0.1；要讓區域網路的裝置連線時加 HOST=0.0.0.0）
node scripts/make-og.mjs                # 重新產生分享預覽圖 src/assets/og.png（需 Playwright；圖是自製的，不含任何機構標誌。標語取自 promo-text.js 的 home.metaTitle，改了那一句就要重跑，單元測試會核對）
node tests/e2e.mjs http://localhost:4173 # 桌機與手機的實機驗收（需 Playwright）
SPA=1 OUT_DIR=dist-spa node build.mjs && node tests/e2e-spa.mjs http://localhost:4174 # 單頁版（只用 #hash 路由）的實機驗收，需先用 serve.mjs 服務 dist-spa
node tests/e2e-game.mjs http://localhost:4173 # 「我的羅盤」的實機驗收（約七分鐘；會自己另外建置「預設關閉」與單頁版兩份來驗）
node tests/e2e-rollover.mjs <舊頁面網址> <重建版網址> # 換期日的實機驗收：還沒重建的舊頁面、當天重建的版本、開著跨日的分頁要說同樣的話
node tests/e2e-promos.mjs               # 店家活動的實機驗收（自己用固定資料建置與預覽，不需要先開伺服器）
# 地圖的實機驗收用示範店點（tests/fixtures/geo，虛構的門市），不依賴 repo 裡的真實快照，也不連外部圖磚：
GEO_DIR=tests/fixtures/geo OUT_DIR=dist-map node build.mjs && node scripts/serve.mjs dist-map 4175 &
node tests/e2e-map.mjs http://localhost:4175            # 單頁版的示範建置加 --spa；真實快照的建置也可以直接跑
node tests/make-geo-osm.mjs && GEO_DIR=tests/.tmp/geo-osm OUT_DIR=dist-map-osm node build.mjs   # 把示範店點的檔頭換成真實資料的寫法，再用 --only=M35,M39 驗出處與外部連結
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
| `GEO_DIR` | 店點資料夾（`places.json`、`meta.json`、`areas.json`、`brands.json`），預設 `<DATA_DIR>/geo`。只讀不寫，不限制路徑。指到 `tests/fixtures/geo` 就是示範店點的建置（畫面有「示範資料」標示）。**示範資料不上正式站**：建置讀得到正式網址（`SITE_URL` 或代管平台提供的網域）時不輸出地圖、建置照常完成，`check-dist` 再擋一次 |
| `GEO_STRICT=1` | 店點快照不可用（結構錯誤，或壞掉的資料超過 1%）時中止。**沒設定時只印警告、這次建置不輸出地圖，其餘頁面照常**，免得店點資料拖垮每日重建。CI 與 `geo.yml` 用嚴格模式，Vercel 的建置不用 |
| `CONTACT_URL` | 聯絡管道，`https://` 網址或 `mailto:` 加信箱，顯示在關於頁。沒設而有 `REPO_URL` 時用 repo 的議題頁。**正式網址的建置、或在代管平台上的建置（有 `VERCEL` 或 `CF_PAGES`）兩者都沒有時不輸出地圖**（有定位功能就要有地方讓使用者聯絡站方）；`check-dist` 在代管平台上看到有地圖而沒有聯絡管道也會失敗 |
| `SITE_OPERATOR`、`HOSTING_NAME` | 關於頁的經營者名稱（預設「省錢羅盤站方」）與代管商名稱（沒設時依 `VERCEL`、`CF_PAGES`、`GITHUB_ACTIONS` 判斷）。各 40 字以內的純文字 |
| `PROMOS_STRICT=1` | 店家活動的資料、設定或合併結果有問題時直接失敗。**沒設定時只印警告、這次不輸出店家活動，其餘頁面照常**。CI、資料合併請求的檢查與 `promos:precheck` 用嚴格模式；Vercel 的建置、`npm run validate`、`npm run refresh` 不用 |
| `PROMOS_PREVIEW=1` | 總開關關著也把店家活動畫出來，給檢查用。只能搭配 `dist` 以外的 `OUT_DIR` |
| `PROMOS_OFF=1` | 這次建置不輸出店家活動，不管總開關。Vercel 的建置在產物檢查失敗時用它重建一次當退路 |
| `PROMO_CONFIG`、`PROMO_STATE` | 改用別的店家活動設定檔、狀態檔，給測試用；單靠它們打不開店家活動，建置看的是合併結果 |
| `MAP_CONFIG`、`GAME_CONFIG` | 改用別的設定檔取代根目錄的 `map.config.json`、`game.config.json`，給測試用 |

`geo.yml`（每週店點更新）另外讀這幾個 **repo 變數**（Settings → Secrets and variables → Actions → Variables，都是選用）：

| 變數 | 用途 |
| --- | --- |
| `OVERPASS_CONTACT` | 接在 Overpass 請求的 User-Agent 後面的聯絡方式（網址或電子郵件）。沒設時用 `SITE_URL` 加 `about/`；兩個都沒有時退回預設正式網址的關於頁（不會送出沒有聯絡資訊的請求），報告會多一行提醒 |
| `SITE_URL` | 同上的退路；和建置用的 `SITE_URL` 是同一個意思，但這裡要設成 repo 變數，工作流程才讀得到 |
| `OVERPASS_URLS` | 逗號分隔的 https 端點，依序嘗試。沒設時只用 `https://overpass-api.de/api/interpreter` |
| `GEO_NO_AREAS=1` | 不查鄉鎮市區地名、不產生 `areas.json`（那一批一直失敗時用；網站會退回種子地名） |

改用 GitHub Pages 時，`pages.yml` 會把 repo 變數 `CONTACT_URL`、`SITE_OPERATOR` 傳給建置。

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
| `data/catalog/promos-*.json`、`data/promo-state.json` | 店家活動的資料與執行紀錄，只由每日店家活動複查寫入 |
| `promos.config.json` | 店家活動的設定：總開關、收哪些品牌、不收的原因、各種上限。放在根目錄，不會被自動合併 |
| `data/geo/` | 地圖用的店點：`places.json`、`meta.json`、`areas.json` 由每週的店點更新寫入（OpenStreetMap 的衍生資料，**ODbL 1.0**）；`brands.json`（品牌對照表）、`overrides.json`（人工調整）、`areas.seed.json`（種子地名）是人工維護的。說明在 `data/geo/README.md` |
| `map.config.json`、`game.config.json` | 街道底圖的圖磚來源與地圖範圍；「我的羅盤」預設是先問再記（`ask`）還是關閉（`off`）。放在根目錄而不是 `data/`：圖磚網域決定內容安全政策放行誰，不能走資料的自動合併 |
| `docs/DATA_SCHEMA.md` | 資料規格 |
| `docs/AUTO_UPDATE.md` | 自動更新機制與資料更新作業手冊 |
| `docs/PROMOS_RUNBOOK.md` | 店家活動的作業手冊：每天的流程、上線與回復、看門狗議題、排程指示全文 |
| `src/assets/engine.js` | 回饋試算與排序（建置與瀏覽器共用） |
| `src/assets/render.js` | 共用版面片段 |
| `src/assets/app.js` | 瀏覽器端互動：查詢器、到期重算、我的卡、利息試算；頁面需要時才動態載入下面兩組模組，載入失敗不影響查詢器 |
| `src/assets/geo.js` | 地理的純函式（格子、距離、方位、台灣範圍、門市名檢查），建置、管線、瀏覽器共用 |
| `src/assets/nearby.js`、`nearby-map.js` | 「附近」頁（`/nearby/`）：定位與選地區、店點檔載入、清單、這一頁自己的估算設定；首頁只有入口，不載入這兩個檔。地圖（Leaflet）、總覽泡泡、底圖載入與失敗時退回簡圖。`nearby-map.js` 裡的 `COAST` 是簡圖用的台灣輪廓（示意），取自 Natural Earth 1:10m 陸地資料（公共領域），簡化後直接寫在程式裡，不連任何第三方 |
| `src/assets/game.js`、`game-ui.js` | 「我的羅盤」：計分規則（純函式，規則寫成資料）；先問再記、通知、任務條與 `me/` 頁 |
| `src/vendor/leaflet/` | Leaflet 1.9.4 原檔（BSD 二條款授權，不修改）；建置時核對雜湊，只在有店點資料時複製到 `dist/assets/vendor/leaflet/`。`check-dist` 另外用寫死在 `scripts/check-dist.mjs` 裡的官方發行檔雜湊核對產物（不讀同一個資料夾的 `VERSION.json`），升級 Leaflet 時那份清單要一起改 |
| `src/assets/promos.js`、`promo-core.js`、`promo-render.js`、`promo-text.js` | 店家活動：瀏覽器端的換日與收起、日期與新鮮度的純函式（建置、合併、瀏覽器共用）、卡片、固定文案。由 `app.js` 在這次建置有輸出店家活動時才動態載入，總開關關著時不下載；載入失敗只影響店家活動 |
| `src/assets/theme.js` | 在畫面出現前套用深淺色與 `js` 標記（獨立檔案，頁面裡沒有行內指令） |
| `src/assets/og.png` | 分享預覽圖（`scripts/make-og.mjs` 產生） |
| `build.mjs` | 靜態網站產生器 |
| `scripts/` | 驗證、合併、檢查、讀取官方動態頁面的工具；`site-url.mjs` 決定正式網址；`site-config.mjs` 檢查兩個設定檔與聯絡管道；`fetch-places.mjs`、`geo-match.mjs` 是店點管線（取得、比對、把關）；`promo-*.mjs` 與 `promo-adapters/` 是店家活動的讀取、護欄、看門狗、總開關與「找出自己之前的合併請求」 |
| `tests/` | 單元測試與實機驗收 |

## 版面與無障礙的慣例

- **沒有 JavaScript 也能用**：`<head>` 載入的 `assets/theme.js` 會替 `<html>` 加上 `js`。樣式只在有 `js` 時才把主選單的「更多」收起來，沒有 `js` 時全部攤開；查詢器、篩選框、「我有這張」等只靠指令運作的元件，在沒有 `js` 時不顯示（`.js-only` 同理）。各通路頁的排行前 12 名（`render.js` 的 `TOP_STATIC`）、帳戶利息估算都是建置時就寫進 HTML。
- **程式沒載入成功時退回沒有 JavaScript 的樣子**：`assets/app.js` 一執行就在 `<html>` 留下 `data-app`；`theme.js` 在 `DOMContentLoaded` 時沒看到這個記號（模組或它匯入的 `engine.js`、`render.js` 載入失敗、瀏覽器不支援模組）就把 `js` 收回，「更多」攤開、查詢器與按鈕不顯示。只給這種情況看的說明用 `.no-js-only`（有 `js` 時隱藏），不用 `<noscript>`，因為後者在「有 JavaScript 但程式沒載入」時不會顯示。單頁版沒有程式就無法換頁，所以它的說明只請讀者開啟 JavaScript 後重新整理，不把人引到走不通的連結。
- **主選單只有四個入口**：店家活動、附近、刷哪張卡、更多，手機上和標誌同一列（寬度 360 像素以上頁首不超過 64 像素）。其餘頁面分三組收在「更多」裡；目前這一頁在裡面時，按鈕也標示目前位置（首頁除外：只標面板裡的「首頁」，免得一打開網站就像停在「更多」）。店家活動的總開關關著時少「店家活動」，沒有輸出地圖時少「附近」。單頁版的「附近」是路由（`#nearby`）。深淺色切換在手機收進「更多」。只有「首頁 › 這一頁」一層的麵包屑在手機不顯示，結構化資料照樣輸出。
- **收合不刪除**：結果卡與帳戶列預設只顯示回饋率／利率、估算金額、上限或適用金額、到期日與提醒標籤；條件、排除項目、官方來源與查核日收在 `<details>` 裡，列印時自動展開。信用卡排行在瀏覽器端先列 5 張（`TOP_LIVE`），其餘收在「顯示其餘 N 張」；展開之後改金額或勾選條件都維持展開。
- **播報只講重點**：整份排行不放進 live region。查詢器用 `#r-status`（`role="status"`）播報一句摘要；通路搜尋是 combobox＋listbox，焦點留在輸入框；活動資料在打字途中才載到時，只把活動類型接在清單最後，已列出與選到的選項不動。
- **單頁版的 hash 就是路由**：頁內連結（跳到主要內容、看排行）由 `app.js` 接手捲動與移動焦點，不改 hash。

## 內容與安全的慣例

- **「最高」一定帶範圍與條件**：標題與說明文字不點名單一卡片，只寫「本站收錄的 N 張卡中，以消費 NT$1,000 估算」的金額；第一名需要資格、任務或登錄時，答案分成「不需資格或登錄，估算最高」與「達成條件後最高」兩列。信用卡列表寫「收錄的回饋中最高 X%」，並帶條件標籤與有效狀態（過期後瀏覽器端會改標）。
- **沒有資料就不做頁面**：整個類別都沒有適用回饋的類別，不出現在通路清單；底下只有一個通路的不產生類別頁，有多個通路的改成不列入 sitemap 的導覽頁。搜尋這些類別的名稱時，直接建議底下的通路。
- **輸出一律跳脫、網址只接受 https**：`build.mjs` 與 `render.js` 自己把關（`safeUrl`），不依賴資料驗證先跑過；通路、卡片等 id 格式不對時建置直接中止。`npm run validate` 另外檢查通路表、`freshness.json` 與 `source-state.json`。
- **內容安全政策不含 `unsafe-inline`**：頁面沒有行內指令、行內樣式與事件屬性。政策寫在每頁的 `<meta http-equiv>`（GitHub Pages、Cloudflare Pages 沒有回應標頭可設時也有效），Vercel 另外在 `vercel.json` 設定回應標頭（多一條 `frame-ancestors`）。單頁版要在第三方代管環境裡執行、必須保留 `src/hot-snippet.html` 的行內片段，所以不加這個 meta。
- **靜態資產帶內容版本**：`assets/*.js`、`style.css` 的網址帶 `?v=<內容雜湊>`，模組之間的 `import` 也一樣，更新後不會混到舊檔。
- **頁面本身不載入任何外部資源**：唯一的例外是使用者在「附近」頁開啟街道底圖之後，瀏覽器向 `map.config.json` 設定的圖磚網域要圖片，內容安全政策的 `img-src` 只為這一個網域放寬。政策寫在兩個地方：每頁的 meta（建置時依 `map.config.json` 產生）與 `vercel.json` 的回應標頭（寫死）。**換圖磚網域要兩邊一起改**，`check-dist` 與 `tests/build.test.mjs` 會比對兩者，對不上建置就失敗。`vercel.json` 的 `Permissions-Policy` 是 `geolocation=(self)`，改回 `()` 定位就不能用。
- **位置只在瀏覽器裡用**：座標不寫進儲存空間、不放進網址與事件。找附近時固定下載所在方格與周圍 8 格的店點檔（和半徑、格內位置無關），代管商的連線紀錄最多看得出是哪一格。用過定位之後第一次載入街道底圖要先問；選地區、示範、點地圖時直接載入。這些行為和「附近」頁（直接看得到的短版、收在「了解詳情」的完整版）、關於頁的說明文字是成對的，改一邊要改另一邊。
- **「附近」頁的估算金額要寫明從哪裡來**：使用者同意「我的羅盤」記錄時，沿用查詢器存在瀏覽器裡的金額與篩選（`luopan.finder`）；其餘情況用預設金額，寫「以 NT$1,000 估算（預設金額）」。在這一頁改的只留在記憶體，不寫入任何儲存空間。首頁的 `#nearby` 是入口，舊連結 `/#nearby` 停在那裡；互動區是「附近」頁上帶 `data-geo-ver` 的 `#nearby`。
- **不啟用代管商的流量分析、效能分析與 log drain**（Vercel Web Analytics、Speed Insights、Cloudflare Web Analytics 等）。關於頁對使用者承諾了「沒有流量分析」，後台打開就等於違反；`check-dist` 會擋被注入的指令檔，但後台開關要靠人守住。
- **遊戲化的硬規則**（要改必須先經站主與法遵檢視；`src/assets/game.js` 的檔頭有同一份）：
  1. 經驗值、等級、徽章**永遠不得兌換任何有價物**；不辦抽獎；不做排行榜與分享；不與任何機構合作發放。
  2. 只計「消費前先查、看條件、換條件比較、整理自己的卡」。**不計**：消費金額、省下多少、持卡張數、去過幾家店或幾個行政區、允許定位、連續天數、每日報到、點擊任何外部連結（包含官方來源）。
  3. `award()` 的輸入沒有金額、座標、定位狀態；多傳了也不讀、不存。
  4. 文案不得出現催促字眼（清單是 `scripts/site-config.mjs` 的 `URGENCY_WORDS`；`check-dist` 會檢查 `game.js`、`game-ui.js` 與 `me/` 頁）。
  5. 經驗值、等級、徽章不會減少；沒有任何因為沒來或資料消失而受罰的機制。
- **先問再記**：使用者按「好，開始記錄」之前，`localStorage` 沒有 `luopan.game`。之前只有兩個關掉分頁就消失的 `sessionStorage` 註記可能出現（`luopan.asked`：通知區問過一次、沒有回答；`luopan.muted`：按過「清除所有資料」後這次瀏覽不記錄），都不含查詢內容，「我的羅盤」的「看看存了什麼」與關於頁都有列。
- **地圖上的圖釘一視同仁**：所有通路的標記大小、顏色、圖層順序相同，只有文字縮寫不同；清單只依距離排序。不得因通路、回饋高低或任何商業理由而異。
- **`data/geo/` 的合併請求不自動合併**：`brands.json`、`overrides.json` 決定地圖上出現什麼，要人看過。OpenStreetMap 任何人都能編輯，門市名採正面表列、新出現的門市先觀察一輪；每週的 `geo-refresh` 議題要有人看。
- **資料檔只帶用得到的欄位**：`dist/data/site-data.json` 不含查核摘錄等只在建置時用到的欄位；通路頁的下拉選單只先輸出目前這一項，其餘由瀏覽器端補上。

## 店家活動

品牌自己辦、走進門市就能用的活動：買一送一、第二件優惠、特價、組合價、贈品、加價購、會員日。只寫本站改寫過的摘要、期間、條件與官方連結，不放官方圖片；不併進刷卡回饋的排行，也不計算省多少。

- **收哪些品牌**：星巴克、路易莎、7-ELEVEN、摩斯漢堡、全聯、康是美，共 6 個。只在 App、LINE 或社群公告的，要累積才能換的集點，單一門市或外送限定的都不收。
- **不收哪些品牌**：萊爾富、全家、家樂福、肯德基、麥當勞、OK 超商、屈臣氏、寶雅、好市多。原因是官網擋下自動讀取、活動內容在更新環境連不到的網域，或使用條款禁止；本站不繞過防護。每個品牌的原因寫在 `promos.config.json` 的 `offReason` 與 `note`，網站的店家活動頁也會列出來並附官方入口。
- **店家活動頁**：每家先列當天適用、比較快結束的；可以篩選全部、今天、買一送一、快結束（3 天內），也可以用網址帶進來，例如 `promos/?show=bogo`。卡片平常收合，付款、會員、怎麼買、門市四種限制與可信度短標收合時就看得到，點開才列全部條件與官方來源。
- **首頁**：先寫今天有幾個品牌、幾項活動在期間內，接著是品牌格（點了到該品牌的活動），再列今天在期間內、已複核、不限付款方式的活動：先每個品牌一張、再輪第二張，每個品牌最多 2 張，總共最多 8 張，手機與桌機相同。沒有可以列的就寫明原因，不留空白；品牌太久沒對照而收起時寫「先不列在這裡，不代表沒有活動」，不說沒有活動。查詢器在活動清單下面，再往下是「附近」頁的入口（一句話加一顆按鈕）。「常用通路」不重複品牌格已經有的品牌。沒有 JavaScript 時不列活動與項數，品牌格與「看全部店家活動」照常可以點。
- **首頁的搜尋框**：打「買一送一」「今天」「快結束」會建議活動類型與項數，選了就到店家活動頁並套用那一種篩選；項數和篩選鈕用同一個判斷（`promos.js` 的 `marksOf`）。打品牌名時，後面寫今天有幾項活動。件數裡有限定付款方式的、未複核的，或官網清單還在確認中的品牌時，後面寫「含限卡」「含未複核」「含確認中」（首頁標題下那一行不算確認中的品牌，數字可能不同）。活動資料沒載到、品牌全部收起或一項都沒有時不出現，也不印 0。
- **通路清單**：有列出活動的品牌，磁磚上多一行「有店家活動」。
- **品牌頁與查詢結果**：有收錄活動的品牌頁，活動排在標題正下方，再往下是刷卡排行，標題下有兩個頁內連結；在首頁查一家店，也是先列活動（最多 3 張）再列排行。沒收錄的品牌只寫一行說明，不代表沒有活動。
- **「附近」頁的清單**：照距離排。有活動的店，收合時寫「活動 N 項｜一筆標題等」，下一行是今天幾項在期間內，其中有時段限制、限特定卡或支付、限會員的各幾項；展開後先列活動（最多 3 張），再列信用卡前 3 名。「今天」的算法和店家活動頁、首頁同一個函式（`promo-core.js` 的 `liveOn`）。未複核的卡片不列，只寫有幾項；整個品牌都未複核時寫「活動 N 項（未複核）」並連到品牌頁。品牌的活動收著沒列（待對照、確認中、暫停）時寫明原因與「不代表沒有活動」。清單上方的「只看有活動的」預設不勾，只放在記憶體。手機上清單離地圖很遠，所以地圖正下方的小卡也寫同樣的活動那兩行；小卡上的那一家沒有活動、附近別家有時，多一顆「只看有活動的 N 家」。按鈕下面那一行結果同時寫出其中幾家有收錄活動。
- **每天的節奏**（台灣時間）：11:23 對照各品牌官網的活動清單，沒完成的 15:07 補一次；00:12 重建網站，讓前一天結束的活動消失；16:37 看門狗檢查，有狀況就開議題。對照與補跑是 repo 以外的排程代理，**沒有另外建立就不會發生**；品牌四天沒有對照成功，網站會自動把它收起來。
- **怎麼打開與關掉**：總開關是 `promos.config.json` 的 `enabled`。改這一個值、開合併請求、CI 通過後合併，就會打開或關掉。這個檔不會自動合併。
- **出事時怎麼回復**：最快的是在 GitHub 網頁上把 `data/promo-state.json` 的 `paused` 改成 `true`。如果是程式問題影響到其他頁面，先把總開關關掉：關著時瀏覽器不下載店家活動的程式；關掉後還是不正常，再還原那次合併。

完整步驟在 [docs/PROMOS_RUNBOOK.md](docs/PROMOS_RUNBOOK.md) 第 8 節，機制與已知限制在 [docs/AUTO_UPDATE.md](docs/AUTO_UPDATE.md)。

## 更新資料

網站設計成自動保持最新，完整說明與作業手冊在 [docs/AUTO_UPDATE.md](docs/AUTO_UPDATE.md)。下面是**設計上的排程**；排程要在代管平台上啟用才會執行，實際最近一次的建置日與來源比對日以網站「關於」頁顯示的日期為準：

- **每天**：代管平台依當天日期重新合併與建置，過期優惠自動下架。本站目前由 Vercel 代管：Vercel 專案連接這個 repo 之後，每次推送到 `main` 都會重新部署，`watch.yml` 每天把來源檢查的結果寫回 `main`，所以每天至少重建一次。沒有連接 repo 的平台，可以把平台提供的 Deploy Hook 網址存成 repo secret `DEPLOY_HOOK_URL`，`watch.yml` 每天檢查完會觸發一次重新部署；兩者都沒有就不會每天重建。沒有重新部署的期間，瀏覽器端仍會依當天日期標示或收起過期的資料，並在頁面超過兩天沒有重新產生時顯示提醒。
- **每天**：`watch.yml` 讀取可以自動比對的官方來源（目前 191 個來源中的 82 個；其餘需要執行程式才有內容或會擋自動讀取），把有變動、即將到期、查核過久的資料列成待複查清單（`data/freshness.json` 與 `data-refresh` 議題），網站上同步標示「官方頁面有更新，待複查」。
- **每週與每月 1 日**：由人工或另外設定的排程工作依作業手冊複查清單上的資料、補上新一期權益，送出只含 `data/` 的合併請求。這一層不在 repo 的工作流程裡，沒有設定就不會發生。
- **每週一**：`geo.yml` 向 Overpass 取得對照表裡 27 個連鎖通路在 OpenStreetMap 上的店點，把關後寫回 `data/geo/`（筆數驟減或暴增的通路沿用上一份、新門市先觀察一輪、整體不對勁就整次放棄），並把報告更新到 `geo-refresh` 議題。`data/geo/brands.json`、`overrides.json`、`areas.seed.json` 或 `geo.yml` 本身推上 `main` 時也會跑一次。失敗時網站沿用上一份快照；完全沒有快照時建置不輸出地圖，其他功能不受影響。把關規則、怎麼看議題、怎麼下架有問題的店點都在 `docs/AUTO_UPDATE.md`。
- **自動合併**：目標分支是 `main`、來自本 repo 分支、只改 `data/`（而且沒有改到 `data/geo/`）且檢查全過的合併請求，由 `data-pr.yml` 自動合併並重新部署；合併時鎖定檢查過的那個 commit（可用 repo 變數 `AUTO_MERGE_DATA=off` 改成人工審核）。

手動更新：

1. 依 `docs/DATA_SCHEMA.md` 修改 `data/catalog/<領域>.json`，每筆都要有官方來源、查核日與有效期間。
2. `npm run validate && npm run refresh`。
3. 推送後自動部署。

資料以銀行、支付業者、商家與政府機關的官方來源為依據，不轉載其他比較網站的整理內容。多數資料直接對照官方頁面或文件；官方頁面需要執行程式才顯示、無法直接讀取時，改依搜尋引擎顯示的官方頁面摘要整理（目前約四分之一的資料），這類資料在網站上逐筆標示「依官方資訊的搜尋摘要整理」，日期寫「整理」而不是「查核」；把握度低的另外標「待確認」，不列為估算最高。文字為自行改寫的摘要，不使用卡面圖片與機構標誌。

## 部署

每個平台的建置都是同一串：依當天日期合併資料 → 驗證 → 建置 → 檢查產物。

- **Vercel**：匯入此 repo 即可，設定在 `vercel.json`（建置指令就是裡面的 `buildCommand`，輸出 `dist`）。產物檢查沒過時會先用 `PROMOS_OFF=1` 重建一次、再檢查一次：店家活動出問題時只少掉店家活動，不拖住整站。正式網址取自 Vercel 提供的正式網域。Hobby 方案僅限非商業用途。
- **GitHub Pages**（選用，預設停用）：Settings → Pages → Source 選「GitHub Actions」，再把 `.github/workflows/pages.yml` 開頭註解掉的 push 與 schedule 兩段打開，之後會在推送與每日排程時部署，正式網址與 repo 連結由工作流程傳入。
- **Cloudflare Pages**：建置指令同 Vercel 那一串，輸出目錄 `dist`。正式網址預設取專案的 `pages.dev` 網域；綁自訂網域時請設定環境變數 `SITE_URL`。Cloudflare Pages 不讀 `vercel.json` 的回應標頭，內容安全政策由每頁的 meta 提供。

部署到 Vercel 或 Cloudflare Pages 時，請在專案的環境變數設定 `REPO_URL`（這個 repo 的 https 網址），頁尾的「回報錯誤」與關於頁的「原始碼與資料」才會出現；fork 或搬到別的 repo 時也是改這個變數。

**地圖要出現在正式站，要同時成立三件事**：`data/geo/places.json` 是可用的快照、建置讀得到聯絡管道（`CONTACT_URL`，或有 `REPO_URL` 時用它的議題頁）、`map.config.json` 合格。少任何一項，建置照常完成、只是沒有「附近」頁與它的入口，建置紀錄的最後一行會寫原因（`沒有輸出地圖：…`）。想指定聯絡信箱與經營者名稱，在代管商的專案設定加 `CONTACT_URL`、`SITE_OPERATOR`。

Vercel 每次推送都用 `vercel.json` 的 `buildCommand` 建置，任何一步失敗這次部署就不會上線（正式站停在上一版，過期優惠也就不會下架）。所以這一串裡沒有 `GEO_STRICT=1`，也不跑單元測試：測試與嚴格檢查由 `ci.yml` 在每次推送與合併請求時跑。

## 聲明

本站是民間獨立整理的資訊站，內容為一般性資訊，不構成個別的財務、投資、稅務或法律建議。優惠以各機構官方公告為準。程式碼採 MIT 授權。`data/geo/` 底下由管線產生的店點與地名（`places.json`、`meta.json`、`areas.json`）是 OpenStreetMap 的衍生資料，© OpenStreetMap 貢獻者，採開放資料庫授權（ODbL 1.0），不適用 MIT；同資料夾的對照表、人工調整與種子地名是本站自編。`src/vendor/leaflet/` 是 Leaflet 的原檔，採 BSD 二條款授權（授權條款隨檔案一併輸出）。
