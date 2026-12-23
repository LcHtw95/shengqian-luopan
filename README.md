# 省錢羅盤

台灣消費優惠與理財資訊整理站。消費前選通路、填金額，就能比較各信用卡與行動支付的估算回饋、上限、條件與到期日；另外整理數位帳戶活存利率、通路會員疊加攻略與理財制度資訊。

- 每筆資料都附**官方來源連結、查核日、有效期間**，過期自動標示且不參與排行。
- 中立：沒有辦卡導流連結、推薦碼、廣告或追蹤程式。
- 純靜態網站，零相依，Node 20 以上即可建置。

## 指令

```bash
npm run merge      # data/research/*.json → data/site/*.json（合併、去除過期、去重）
npm run validate   # 驗證研究檔是否符合 docs/DATA_SCHEMA.md
npm test           # 回饋試算引擎的單元測試
npm run build      # 產生 dist/
npm run check      # 檢查 dist/ 的連結、必要標記、無外部資源與追蹤碼
node scripts/serve.mjs dist 4173        # 本機預覽
node tests/e2e.mjs http://localhost:4173 # 桌機與手機的實機驗收（需 Playwright）
```

建置時可用的環境變數：`SITE_URL`（正式網址，用於 canonical 與 sitemap）、`BUILD_DATE`、`LINK_STYLE=explicit`（連結補上 `index.html`，供不支援目錄索引的代管環境）。

## 結構

| 路徑 | 內容 |
| --- | --- |
| `data/channels.json` | 通路與類別分類表（含類別回退鏈） |
| `data/research/` | 各領域的原始研究檔與查核後版本（`.verified.json`） |
| `data/site/` | 合併後、網站實際使用的資料與合併報告 |
| `docs/DATA_SCHEMA.md` | 資料規格 |
| `src/assets/engine.js` | 回饋試算與排序（建置與瀏覽器共用） |
| `src/assets/render.js` | 共用版面片段 |
| `src/assets/app.js` | 瀏覽器端互動：查詢器、到期重算、我的卡、利息試算 |
| `build.mjs` | 靜態網站產生器 |
| `scripts/` | 驗證、合併、檢查、讀取官方動態頁面的工具 |
| `tests/` | 單元測試與實機驗收 |

## 更新資料

1. 依 `docs/DATA_SCHEMA.md` 修改 `data/research/<領域>.verified.json`，每筆都要有官方來源、查核日與有效期間。
2. `npm run validate && npm run merge && npm test && npm run build && npm run check`。
3. 推送後由代管平台自動部署。

資料只採用銀行、支付業者、商家與政府機關的官方一手來源，不轉載其他比較網站的整理內容。文字為自行改寫的摘要，不使用卡面圖片與機構標誌。

## 部署

- **Vercel**：匯入此 repo 即可，設定在 `vercel.json`（建置指令 `node build.mjs`，輸出 `dist`）。Hobby 方案僅限非商業用途。
- **GitHub Pages**：Settings → Pages → Source 選「GitHub Actions」，`.github/workflows/pages.yml` 會在推送與每日排程時部署。
- **Cloudflare Pages**：建置指令 `node build.mjs`，輸出目錄 `dist`。

## 聲明

本站是民間獨立整理的資訊站，內容為一般性資訊，不構成個別的財務、投資、稅務或法律建議。優惠以各機構官方公告為準。程式碼採 MIT 授權。
