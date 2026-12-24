# data/geo：連鎖通路的店點資料

這個資料夾放的是地圖用的店點：哪個通路在哪個位置有門市。

## 授權：ODbL 1.0，不是 MIT

`places.json` 與 `meta.json` 是 **OpenStreetMap 的衍生資料**，採 [Open Database License（ODbL）1.0](https://opendatacommons.org/licenses/odbl/1-0/)。repo 其餘部分的 MIT 授權**不適用**於這兩個檔，以及建置時由它們切出來的 `dist/data/geo/`。`tests/fixtures/overpass/` 裡的樣本同樣來自 OpenStreetMap，也採 ODbL 1.0。

- 出處寫法：**© OpenStreetMap contributors**，連到 <https://www.openstreetmap.org/copyright>。凡是顯示這些店點的畫面都要看得到這一行。
- 再散布或改作這份資料時，要保留出處、註明採 ODbL 1.0，改作後的資料庫也要用同樣的授權釋出。
- `brands.json`、`overrides.json` 是本專案自己寫的對照表與人工判斷，隨 repo 採 MIT。

店點是志工畫的地圖資料，可能有漏、有舊、位置有偏差；畫面上一律寫「地圖資料顯示附近有」，不寫成保證。

## 各檔用途

| 檔案 | 誰寫 | 內容 |
| --- | --- | --- |
| `places.json` | 管線 | 店點快照。一筆一行：`["通路 id","來源元素",緯度×100000,經度×100000,"門市名"]`，依通路、來源元素排序。來源元素是 OpenStreetMap 的元素（`n` 節點、`w` 路徑、`r` 關係加編號），`x` 開頭的是 `overrides.json` 人工新增的 |
| `meta.json` | 管線 | 每個通路的筆數、資料是哪一天取得的（`fetchedAt`）、這一輪是不是沿用舊資料（`carried`） |
| `brands.json` | 人 | 品牌對照表：OpenStreetMap 上的哪些寫法算哪個通路。27 個通路 |
| `overrides.json` | 人 | 人工覆寫：排除某個元素、把某個元素指定給某個通路、新增 OpenStreetMap 沒有的據點。每一筆都要寫 `reason` |
| `areas.json` | 人 | 地圖「選一個地區」用的地名表（由建置流程讀取，不經過這條管線） |

第一次執行 `geo.yml` 之前沒有 `places.json` 與 `meta.json`，網站建置時就不輸出地圖。

`places.json` 的 `fixture` 是 `true` 表示那是示範資料（測試用的一小塊樣本）。管線不會把示範資料寫進這個資料夾。

## 管線怎麼跑

```bash
node scripts/fetch-places.mjs --report=geo-report.md                    # 連線取得（GitHub Actions 上跑；部分網路環境連不到 Overpass）
node scripts/fetch-places.mjs --dry-run --report=geo-report.md          # 只出報告，不寫檔
node scripts/fetch-places.mjs --from-dir=tests/fixtures/overpass --out=/tmp/geo-demo   # 離線重播示範資料，寫到別的資料夾
```

流程：依 `brands.json` 的批次（A 超商、B 超市量販、C 藥妝、D 百貨、E 加油、F 速食咖啡）向 Overpass 查六次 → 比對出通路 → 清理門市名 → 擋掉台灣範圍以外的 → 去重 → 和上一份快照比較（把關）→ 寫檔。

- 結束碼 `0`：已寫檔，或沒有變動。`2`：這一輪整次放棄，舊檔原封不動。其他：程式或設定有錯。
- 環境變數：`OVERPASS_URLS`（端點清單，逗號分隔，預設只有 `https://overpass-api.de/api/interpreter`）、`OVERPASS_CONTACT`（接在 User-Agent 後面的聯絡網址）、`OVERPASS_BUDGET_S`（整次連線的時間預算，預設 1200 秒）。
- 外部資料只拿來比對：寫進快照的只有通路 id、元素編號、座標，以及通過字元白名單的門市名（漢字、字母、數字、空白、連字號、括號，最多 24 個字，而且至少要有一個漢字）。不合規則的門市名留空白。

把關規則（細節在 `scripts/geo-match.mjs` 的 `gate()`）：

| 情況 | 處理 |
| --- | --- |
| 某一批查詢失敗 | 那一批的通路沿用上一份的資料，`fetchedAt` 保留原本的日期 |
| 通路上一份有 20 筆以上，新資料不到八成 | 沿用上一份 |
| 通路上一份不到 20 筆，新資料少了超過 3 筆 | 沿用上一份 |
| 通路沒有舊資料，新資料不在 `expect` 的範圍內 | 這一輪不收 |
| 套用沿用之後，總筆數不到上一份的 85% | 整次放棄 |
| 結果是 0 筆 | 整次放棄，不寫出空檔 |

## 手動執行 `geo.yml`

GitHub 的 Actions 頁 → **Refresh store locations** → Run workflow。

- `dry_run`：勾選後只出報告，不寫檔、不提交、不開議題。報告在那次執行的 Artifacts（`geo-report`），執行摘要頁也看得到。
- `accept_drop`：填通路 id（逗號分隔，例如 `carrefour,amart`）。這些通路這一次不套用「掉太多就沿用」與 `expect`。**確認筆數下降是真的**（品牌改名、門市收掉、OpenStreetMap 上被重新整理）才填；單純是比對規則漏掉新寫法時，應該改 `brands.json`。

平常每週一台灣時間 03:10 自動執行。有批次失敗、有通路沿用舊資料或整次放棄時，會開（或更新）一張標籤 `geo-refresh` 的議題，內文就是報告。

要加備援端點：在 repo 的 Settings → Secrets and variables → Actions → Variables 新增 `OVERPASS_URLS`，填逗號分隔的 https 網址（第一個是主要端點）。備援端點的資料時間比現在舊 3 天以上時，管線會當成鏡像落後、改問下一個。

## 怎麼校正 `brands.json`

每個通路一筆：

| 欄位 | 意思 |
| --- | --- |
| `channel` | `data/channels.json` 的通路 id（不可以是純線上通路） |
| `abbr` | 地圖標記上的縮寫，1 到 4 個字 |
| `batch` | 查詢批次，`A` 到 `F` |
| `types` | 元素要有其中一個類型標記才算，例如 `shop=convenience`。7-ELEVEN 的 ATM、好市多的加油站因此不會算成門市 |
| `wikidata` | `brand:wikidata` 的值，最可靠的比對依據 |
| `names` | 名稱或品牌欄位**開頭**是其中一個就算。要先正規化（見下） |
| `exclude` | 名稱或品牌欄位**包含**其中一個就不算。例如全家的 `全家福`、SOGO 的 `廣三`、微風的 `醫院` |
| `operator` | `true` 時也比對經營者欄位（只有加油站通路開） |
| `expect` | `[下限, 上限]`。還沒有舊資料時，筆數不在這個範圍就不收。訂成實測筆數的一半到兩倍左右 |
| `dedupeM` | 同通路在這個距離（公尺）內只留一筆 |
| `dedupeSameBranch` | `true` 時只有門市名相同、或其中一筆沒有門市名才合併（百貨、量販、加油站：相鄰的不同館、不同站不可以併掉） |
| `note` | 選填，畫面上顯示的一句提醒（60 字內，純文字） |

正規化：轉半形與小寫、「臺」改「台」、去掉空白與 `-－‐·・.'’_`。`7-ELEVEN` 要寫成 `7eleven`，`MOS Burger` 寫成 `mosburger`。寫法不對時管線會直接中止並指出是哪一筆。

比對的優先順序是 `brand:wikidata` → 品牌欄位 → 名稱欄位 → 經營者；同一層有兩個通路符合時取表裡排前面的。報告的「同時符合兩個通路的元素」會列出這些情況。

每次看報告時：

1. **沒比對到的名稱**（各批前 50 名）：有該收的寫法就加進 `names`；不該收的（例如院內商店街、同名的別家店）確認有被 `exclude` 擋住。
2. **同時符合兩個通路**、**被台灣範圍擋掉**的元素逐筆看。個別元素標錯時，用 `overrides.json` 的 `assign` 或 `exclude` 處理，並寫清楚 `reason`。
3. **各通路筆數**離譜時查原因；確認沒問題再調整 `expect`。
4. 改了 `types` 要同時改 `scripts/fetch-places.mjs` 的 `BATCHES`（查詢條件），否則那個類型根本不會被查回來。單元測試會檢查兩邊一致。
5. 改完跑 `node --test tests/geo-match.test.mjs`，再手動執行一次 `dry_run` 確認。

2026-12-24 用一份全台實測資料校正過的重點：

- 家樂福在 2026 年改名後，量販店是「萬家福」、超市是「樂家康」，都算在 `carrefour`；「頂好」不算。
- 大全聯（原大潤發）算在 `pxmart`。
- 微風只收標成商場或百貨的據點，醫院、研究院裡的「微風商店街」「微風市集」不算。
- 「廣三SOGO」是另一家公司，不算 `sogo`。
- 加油站只收中油、台塑、全國三個品牌；山隆、台糖、速邁樂等其他品牌不算。中油的直營站與加盟站在地圖資料上分不出來，所以畫面上加註「部分優惠限直營站」。
- 台北 101 購物中心在 OpenStreetMap 上是 `shop=mall`，直接比對得到，不必用 `overrides.json` 新增。
