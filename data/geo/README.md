# data/geo：連鎖通路的店點資料

這個資料夾放的是地圖用的店點：哪個通路在哪個位置有門市。

## 授權：ODbL 1.0，不是 MIT

`places.json`、`meta.json` 與 `areas.json` 是 **OpenStreetMap 的衍生資料**，採 [Open Database License（ODbL）1.0](https://opendatacommons.org/licenses/odbl/1-0/)。repo 其餘部分的 MIT 授權**不適用**於這三個檔，以及建置時由它們切出來的 `dist/data/geo/`。`tests/fixtures/overpass/` 裡的樣本同樣來自 OpenStreetMap，也採 ODbL 1.0。

- 出處寫法：**© OpenStreetMap contributors**，連到 <https://www.openstreetmap.org/copyright>。凡是顯示這些店點的畫面都要看得到這一行。
- 再散布或改作這份資料時，要保留出處、註明採 ODbL 1.0，改作後的資料庫也要用同樣的授權釋出。
- `brands.json`、`overrides.json`、`areas.seed.json` 是本專案自己寫的對照表、人工判斷與種子地名，隨 repo 採 MIT。

**OpenStreetMap 任何人都能編輯。** 這些檔案裡來自外部的文字只有門市名與鄉鎮市區地名，都要過正面表列才會寫進來；新出現的門市與新名稱先觀察一輪才上線。即使如此，每週的報告還是要有人看。發現不該出現的內容時怎麼下架，見 [docs/AUTO_UPDATE.md](../../docs/AUTO_UPDATE.md) 的「發現惡意內容時怎麼下架」。

店點是志工畫的地圖資料，可能有漏、有舊、位置有偏差；畫面上一律寫「地圖資料顯示附近有」，不寫成保證。

## 各檔用途

| 檔案 | 誰寫 | 內容 |
| --- | --- | --- |
| `places.json` | 管線 | 店點快照。一筆一行：`["通路 id","來源元素",緯度×100000,經度×100000,"門市名"]`，依通路、來源元素排序。來源元素是 OpenStreetMap 的元素（`n` 節點、`w` 路徑、`r` 關係加編號），`x` 開頭的是 `overrides.json` 人工新增的 |
| `meta.json` | 管線 | 每個通路的筆數、資料是哪一天取得的（`fetchedAt`）、這一輪是不是沿用舊資料（`carried`）；待觀察的新門市與新名稱（`pending`，不會出現在網站上）；種子地名是不是都通過檢核（`areasChecked`） |
| `brands.json` | 人 | 品牌對照表：OpenStreetMap 上的哪些寫法算哪個通路。27 個通路 |
| `overrides.json` | 人 | 人工覆寫：排除某個元素、把某個元素指定給某個通路、新增 OpenStreetMap 沒有的據點。每一筆都要寫 `reason` |
| `areas.seed.json` | 人 | 種子地名：各縣市的中心與主要車站，地圖「選一個地區」用。座標只到小數 2 位，管線每次執行都檢核（1 公里內沒有超商的列為待確認） |
| `areas.json` | 管線 | 鄉鎮市區地名表：OpenStreetMap 上的鄉鎮市區中心點，加上種子裡通過檢核的項目。有這個檔時建置用它，沒有就用種子。地名批失敗或結果不合理時不產生、不更新 |

各檔的欄位格式見 [docs/DATA_SCHEMA.md](../../docs/DATA_SCHEMA.md) 的「店點資料（data/geo）」。

第一次執行 `geo.yml` 之前沒有 `places.json` 與 `meta.json`，網站建置時就不輸出地圖。

`places.json` 的 `fixture` 是 `true` 表示那是示範資料（測試用的一小塊樣本）。管線不會把示範資料寫進這個資料夾。

## 管線怎麼跑

```bash
npm run geo -- --report=geo-report.md --names=geo-names.txt             # 連線取得（等於 node scripts/fetch-places.mjs；部分網路環境連不到 Overpass）
node scripts/fetch-places.mjs --dry-run --report=geo-report.md          # 只出報告，不寫檔
node scripts/fetch-places.mjs --save-raw=geo-raw                        # 順便把各批的原始回應存成 geo-raw/A.json…
node scripts/fetch-places.mjs --from-dir=geo-raw --out=/tmp/geo-try     # 不連網路，重播存下來的原始回應，寫到別的資料夾
node scripts/fetch-places.mjs --from-dir=tests/fixtures/overpass --out=/tmp/geo-demo   # 重播示範資料
```

流程：依 `brands.json` 的批次（A 超商、B 超市量販、C 藥妝、D 百貨、E 加油、F 速食咖啡）向 Overpass 查六次（有種子地名時再加一次地名批 G）→ 比對出通路 → 清理門市名 → 擋掉台灣範圍以外的 → 去重 → 和上一份快照比較（把關、新東西先觀察一輪）→ 檢核種子地名、產生鄉鎮市區地名表 → 寫檔。

- 結束碼 `0`：已寫檔，或沒有變動。`2`：這一輪整次放棄，舊檔原封不動。其他：程式或設定有錯。
- 參數：`--budget-min`（整次連線的時間預算，預設 20 分鐘；用完時沒做完的批次當作失敗，照常出報告）、`--names`（把這一輪新增、轉正、改名的門市名寫成純文字清單）、`--accept-drop`、`--accept-new`（見下）、`--min-pending-days`（待觀察至少放幾天，預設 6）、`--no-areas`（不做地名的部分）。完整清單在 `scripts/fetch-places.mjs` 開頭。
- 環境變數：`OVERPASS_URLS`（端點清單，逗號分隔，預設只有 `https://overpass-api.de/api/interpreter`）、`OVERPASS_CONTACT`（接在 User-Agent 後面的聯絡方式；沒有就用 `SITE_URL` 加 `about/`，都沒有就不帶）、`GEO_NO_AREAS`（設成 `1` 等同 `--no-areas`）。
- 對 Overpass 的禮貌：一律循序、兩批之間等 15 秒；查詢先宣告 90 秒與 128 MB，伺服器說逾時或記憶體不足才調高一次到 180 秒與 256 MB；每批最多試 3 次；送出前先查 `/api/status` 有沒有名額；被限流（429）先看名額何時釋出，再看 `Retry-After`。
- 外部資料只拿來比對：寫進快照的只有通路 id、元素編號、座標，以及通過正面表列的門市名（漢字、字母、數字、空白、連字號、括號，最多 24 個字，結尾要是店、門市、館、站、餐廳、藥局等；數字最多 3 個、英文字只能是清單裡的幾個或零散的一兩個字母；不含禁用字樣。完整規則見 `docs/DATA_SCHEMA.md`）。不合規則的門市名留空白。

把關規則（細節在 `scripts/geo-match.mjs` 的 `gate()`）：

| 情況 | 處理 |
| --- | --- |
| 某一批查詢失敗 | 那一批的通路沿用上一份的資料，`fetchedAt` 保留原本的日期，待觀察清單原樣保留 |
| 通路上一份有 20 筆以上，新資料不到八成 | 沿用上一份（`accept_drop` 可放行） |
| 通路上一份不到 20 筆，新資料少了超過 3 筆 | 沿用上一份（`accept_drop` 可放行） |
| 新資料比上一份多出超過 10 筆而且超過一成 | 沿用上一份（`accept_new` 可放行） |
| 有舊資料的通路合計多出超過一成 | 整次放棄 |
| 上一份沒有的門市；既有門市改名或移動超過 50 公尺 | 先記在 `meta.json` 的 `pending` 觀察一輪，下一輪（至少隔 6 天）沒變才上線（`accept_new` 可直接放行） |
| 上一份有、這一輪沒有的門市 | 當輪移除 |
| 同一家店有兩個元素 | 留上一份快照已有的那一個；新加在旁邊的元素不會把既有的擠掉 |
| 隔離之後通路剩下的筆數低於門檻（整批重畫） | 這一輪沿用上一份；期滿的也留在 `pending`，等一起期滿的那一輪再換 |
| 沿用的通路裡有元素已經歸到別的通路 | 沿用的那幾列拿掉，同一個元素不出現兩次 |
| 通路沒有舊資料，新資料不在 `expect` 的範圍內 | 這一輪不收 |
| 通路沒有舊資料，新資料在 `expect` 的範圍內 | 全收，不觀察；全量門市名列在 `geo-names.txt` |
| 套用以上之後，總筆數不到上一份的 85% | 整次放棄 |
| 結果是 0 筆 | 整次放棄，不寫出空檔 |

## 手動執行 `geo.yml`

GitHub 的 Actions 頁 → **Refresh store locations** → Run workflow。

- `dry_run`：勾選後只出報告，不寫檔、不提交（議題內文照樣換成這一次的報告）。報告在那次執行的 Artifacts（`geo-report`），執行摘要頁也看得到。
- `accept_drop`：填通路 id（逗號分隔，例如 `carrefour,amart`；`all` 是全部）。這些通路這一次不套用「掉太多就沿用」與 `expect` 的下限。**確認筆數下降是真的**（品牌改名、門市收掉、OpenStreetMap 上被重新整理）才填；單純是比對規則漏掉新寫法時，應該改 `brands.json`。
- `accept_new`：填法相同。這些通路這一次不套用「多太多就沿用」與 `expect` 的上限，待觀察的門市與新名稱也直接上線。**先看過報告與 `geo-names.txt` 裡的名稱與位置**才填。校正對照表之後多收進一批門市時用。

平常每週一台灣時間 03:10 自動執行；`brands.json`、`overrides.json`、`areas.seed.json` 或 `geo.yml` 有變動推上 `main` 時也會跑一次。每次執行都會把報告更新到同一則標籤 `geo-refresh` 的議題；需要人處理時另外留一則留言。Artifacts（`geo-report`，保留 14 天）裡有報告 `geo-report.md`、門市名清單 `geo-names.txt` 與各批的原始回應 `geo-raw/`。

改到這個資料夾的合併請求不會自動合併（`data-pr.yml`），一律人工審核。

要加備援端點：在 repo 的 Settings → Secrets and variables → Actions → Variables 新增 `OVERPASS_URLS`，填逗號分隔的 https 網址（第一個是主要端點）。備援端點的資料時間比現在舊 3 天以上時，管線會當成鏡像落後、改問下一個。

## 怎麼校正 `brands.json`

每個通路一筆：

| 欄位 | 意思 |
| --- | --- |
| `channel` | 通路表（`data/site/channels.json`）的通路 id。對不上或是純線上通路時管線只印警告，建置時略過那個通路 |
| `abbr` | 地圖標記上的縮寫，1 到 4 個字 |
| `batch` | 查詢批次，`A` 到 `F` |
| `types` | 元素要有其中一個類型標記才算，例如 `shop=convenience`。7-ELEVEN 的 ATM、好市多的加油站因此不會算成門市 |
| `wikidata` | `brand:wikidata` 的值，最可靠的比對依據 |
| `match` | 選填。`prefix`（預設）：名稱或品牌欄位**開頭**是 `names` 之一就算；`contains`：**包含** `names` 之一就算。名稱常帶地名或母品牌前綴的百貨（「台中大遠百」「統一夢時代購物中心」）用 `contains`；`names` 裡有很短的字（例如微風的「微風」）時不要用，太容易誤中 |
| `names` | 要比對的寫法。要先正規化（見下） |
| `exclude` | 名稱或品牌欄位**包含**其中一個就不算。例如全家的 `全家福`、SOGO 的 `廣三`、微風的 `醫院` |
| `operator` | `true` 時也比對經營者欄位（只有加油站通路開） |
| `expect` | `[下限, 上限]`。還沒有舊資料時，筆數不在這個範圍就不收。訂成實測筆數的一半到兩倍左右 |
| `dedupeM` | 同通路在這個距離（公尺）內只留一筆 |
| `dedupeSameBranch` | `true` 時只有門市名相同、或其中一筆沒有門市名才合併（百貨、量販、加油站：相鄰的不同館、不同站不可以併掉） |
| `branchSuffix` | 選填，門市名允許的結尾字之一。名稱去掉品牌後是純地名時補上它再檢查（百貨通路填 `店`：「微風信義」→「信義店」） |
| `note` | 選填，畫面上顯示的一句提醒（60 字內，純文字） |

正規化：轉半形與小寫、「臺」改「台」、去掉空白與 `-－‐·・.'’_`。`7-ELEVEN` 要寫成 `7eleven`，`MOS Burger` 寫成 `mosburger`。寫法不對時管線會直接中止並指出是哪一筆。

比對的優先順序是 `brand:wikidata` → 品牌欄位 → 名稱欄位 → 經營者；同一層有兩個通路符合時取表裡排前面的。報告的「同時符合兩個通路的元素」會列出這些情況。

每次看報告時：

1. **沒比對到的名稱**（各批前 50 名）：有該收的寫法就加進 `names`；不該收的（例如院內商店街、同名的別家店）確認有被 `exclude` 擋住。
2. **同時符合兩個通路**、**被台灣範圍擋掉**的元素逐筆看。個別元素標錯時，用 `overrides.json` 的 `assign` 或 `exclude` 處理，並寫清楚 `reason`。
3. **各通路筆數**離譜時查原因；確認沒問題再調整 `expect`。
4. 改了 `types` 要同時改 `scripts/fetch-places.mjs` 的 `BATCHES`（查詢條件）與 `scripts/geo-match.mjs` 的 `BATCH_TYPES`，否則那個類型根本不會被查回來。單元測試會檢查三邊一致。
5. 不必每次都連 Overpass：下載最近一次執行的 artifact，用 `--from-dir=<解開的 geo-raw 資料夾> --out=<別的資料夾>` 在本機重播，改到滿意為止。
6. 改完跑 `node --test tests/geo-match.test.mjs`，推上去之後 `geo.yml` 會自己跑一次。校正後某個通路多出一大批門市時會被「多太多就沿用」擋下，看過名稱沒問題再用 `accept_new` 手動執行一次。

2026-12-24 用一份全台實測資料校正過的重點：

- 家樂福在 2026 年改名後，量販店是「萬家福」、超市是「樂家康」，都算在 `carrefour`；「頂好」不算。
- 大全聯（原大潤發）算在 `pxmart`。
- 微風只收標成商場或百貨的據點，醫院、研究院裡的「微風商店街」「微風市集」不算。
- 「廣三SOGO」是另一家公司，不算 `sogo`。
- 加油站只收中油、台塑、全國三個品牌；山隆、台糖、速邁樂等其他品牌不算。中油的直營站與加盟站在地圖資料上分不出來，所以畫面上加註「部分優惠限直營站」。
- 台北 101 購物中心在 OpenStreetMap 上是 `shop=mall`，直接比對得到，不必用 `overrides.json` 新增。
- SOGO、遠百、新光三越、三井、統一時代用 `contains`（實測和 `prefix` 的結果只差在同一家店的兩個元素留哪一個）；微風與台北 101 維持 `prefix`。
