# 省錢羅盤｜資料規格

> 目前資料的唯一來源是 `data/catalog/<領域>.json`，格式與本文件描述的 research 檔相同，另多兩個檔案層級的欄位：`verified`（false 代表整份未經獨立查核，合併時信心降一級）與 `polished`。驗證指令：`npm run validate`。下文提到的 `data/research/` 是首次建站時的原始紀錄。更新流程見 [AUTO_UPDATE.md](AUTO_UPDATE.md)。

所有研究檔放在 `data/research/<key>.json`，查核後另存 `data/research/<key>.verified.json`。
寫完一定要執行 `node scripts/validate-research.mjs <檔案>`，通過才算完成。

## 共通原則（務必遵守）

1. **只收官方一手來源查得到的事實**：銀行、支付業者、商家、政府機關的官方頁面或官方 PDF。
   部落格、比較網站、新聞只能拿來「找線索」，不能當 `source`。不要爬取或照抄任何整理站的表格。
2. **讀不到官方頁就降級或不收**：`source.method` 如實填寫。
   - `page`：你親自用 curl／Playwright／WebFetch 讀到官方頁面，且 `quote` 是頁面上的原文短句。
   - `pdf`：親自讀到官方 PDF。
   - `search`：只從 WebSearch 摘要得知（官方網域被擋或頁面讀不到）。此時 `confidence` 最高只能填 `medium`，數字有疑慮就填 `low`。
3. **不臆造**：查不到的欄位填 `null`，不要猜。回饋率、上限、期限三者任何一項沒把握，就把 `confidence` 降為 `low` 並在 `note` 說明。
4. **文字自行改寫**，不要整段貼官方文案。`quote` 是唯一可逐字引用的欄位，最多 80 個字，只放能佐證數字或期限的那一句。
5. **日期**一律 `YYYY-MM-DD`。今天是 2026-12-23。很多權益在 2026-12-31 到期：
   - 目前有效的權益照實填 `validUntil`。
   - 官方若已公告 2027 年新權益，**另外新增一筆** reward（`validFrom: "2027-01-01"`），不要覆蓋現行那筆。
   - 官方未載明期限填 `null`。
6. **回饋率 `rate` 是「總回饋率」**（含基本回饋），單位 %，數字型別。分級或有條件時填「一般人做得到的最高檔」，並在 `requirements` 寫清楚條件。
7. `channels` 只能用 `data/channels.json` 內的 id（通路 id 或 `cat-*` 類別 id）。找不到對應通路時，放進檔案最上層的 `newChannels`（`{id,name,category,aliases}`），並照樣在 reward 使用該 id。
   - 「國內一般消費」基本回饋用 `cat-general`；「海外消費」基本回饋用 `cat-overseas`。
8. 被網路政策擋下、但你認為是官方來源的網域，列在最上層 `blockedHosts`。

## source 物件（每筆 reward／tier／promo／fact 都必填）

```json
{
  "url": "https://官方頁面的穩定網址",
  "title": "頁面或公告名稱",
  "type": "official | gov | merchant",
  "method": "page | pdf | search",
  "verifiedAt": "2026-12-23",
  "confidence": "high | medium | low",
  "quote": "頁面原文短句（method 為 page／pdf 時必填，≤80 字）",
  "note": "補充說明（可省略）"
}
```

## kind = "cards"

```json
{
  "kind": "cards",
  "cards": [
    {
      "id": "cathay-cube",
      "issuer": "國泰世華銀行",
      "name": "CUBE 卡",
      "networks": ["Visa", "Mastercard", "JCB"],
      "annualFee": "年費規則的自寫摘要",
      "rewardCurrency": "小樹點（1 點折 1 元）",
      "summary": "一句話定位（自寫，≤40 字）",
      "officialUrl": "https://…",
      "notes": ["重要注意事項（自寫）"],
      "rewards": [
        {
          "id": "cathay-cube-digital",
          "title": "玩數位 3%",
          "channels": ["momo", "shopee", "cat-streaming"],
          "rate": 3.0,
          "baseRate": 0.3,
          "cap": {"type": "reward | spend | none | unknown", "scope": "bonus | total", "amount": 500, "period": "month | quarter | half | year | campaign | statement | transaction", "text": "加碼 2.7% 部分每月上限 500 點；基本 0.3% 無上限（自寫）"},
          "minSpend": null,
          "requirements": ["需在 App 切換到該方案"],
          "needRegistration": false,
          "paymentNote": "限實體卡或綁定 Apple Pay；綁 LINE Pay 不適用（沒有就填 null）",
          "exclusions": "排除項目摘要（沒有就填 null）",
          "audience": "all | new | condition",
          "validFrom": "2026-07-01",
          "validUntil": "2026-12-31",
          "source": { "…": "…" }
        }
      ]
    }
  ],
  "newChannels": [],
  "blockedHosts": [],
  "researchNotes": "研究過程的限制與沒收錄的原因"
}
```

- `cap.type`：`reward`＝回饋金額／點數上限；`spend`＝可享優惠的消費金額上限；`none`＝官方明載無上限；`unknown`＝沒寫或查不到。`amount` 是數字（元或點）。
- `cap.scope`（`type` 為 `reward` 時填；有 `baseRate` 時必填）說明這個上限管到哪裡，試算結果會差很多，請對照條款原文判斷：
  - `bonus`：上限**只限加碼部分**（`rate − baseRate`），基本回饋沒有上限。條款常見寫法：「加碼 2% 部分每月上限 500 點」「基本 1% 無上限」。試算為 `金額 × baseRate ＋ min(金額 × (rate − baseRate), amount)`。`rate` 必須大於 `baseRate`，而且 `rate − baseRate` 要等於條款所說的加碼比率（上限以外的回饋都算進 `baseRate`）。
  - `total`：上限**含基本回饋**的合計上限。條款常見寫法：「3%（含基本 1%）每期合計上限 2,000 點」。試算為先以 `rate` 算到 `amount` 為止，超出的消費只剩 `baseRate`。
  - 條款看不出來、或同一筆有兩層各自的加碼上限而無法用單一數字表示時，填 `total`（寧可低估），並在 `cap.text` 把實際規則寫清楚。
  - **每筆固定加碼**（例：單筆滿 1,000 元每筆加碼 45 點）：`rate` 填剛好達門檻時的總回饋率、`minSpend` 填門檻、`cap` 填 `{"type": "reward", "scope": "bonus", "amount": 45, "period": "transaction"}`，每月筆數限制寫在 `cap.text`。這樣金額再高也只會算一次固定加碼。
- `cap.period`：上限的計算週期；`transaction`＝每筆交易。
- `audience`：`all` 所有持卡人；`new` 限新戶；`condition` 需達成特定條件（帳戶自扣、指定等級等，條件寫在 `requirements`）。`all` 的回饋會出現在「不需資格或登錄，估算最高」的答案裡，所以**要另外申請或設定才拿得到的回饋不可填 `all`**：`requirements` 寫了須申請／申辦、電子帳單（帳單 e 化）、自動扣繳這類門檻，而 `audience` 是 `all`、`needRegistration` 是 `false` 時，驗證會失敗（`scripts/validate-research.mjs` 的 `gatedRequirement`）。
- 每張卡至少要有一筆 `cat-general` 的基本回饋；有海外回饋的卡加一筆 `cat-overseas`。
- 每家銀行只收「主流、現行可申辦」的卡，寧少勿錯。停發卡不收。

## kind = "accounts"（數位帳戶／高利活存）

```json
{
  "kind": "accounts",
  "accounts": [
    {
      "id": "taishin-richart",
      "bank": "台新銀行",
      "name": "Richart 數位帳戶",
      "summary": "一句話（自寫）",
      "officialUrl": "https://…",
      "tiers": [
        {
          "rate": 2.0,
          "from": 0,
          "upTo": 300000,
          "audience": "all | new | condition",
          "condition": "條件（自寫；沒有就填 null）",
          "validFrom": null,
          "validUntil": "2026-12-31",
          "source": { "…": "…" }
        }
      ],
      "perks": {"freeTransfers": "跨行轉帳每月 5 次免手續費", "freeWithdrawals": "跨行提款每月 5 次免手續費", "other": []},
      "notes": []
    }
  ],
  "blockedHosts": [],
  "researchNotes": ""
}
```

- `rate` 是年利率 %；`from`／`upTo` 是適用的存款金額級距（元），`upTo: null` 表示無上限。
- 活動利率與基本（牌告）利率分開成不同 tier。

## kind = "payments"（行動支付／電子支付／點數）

```json
{
  "kind": "payments",
  "payments": [
    {
      "id": "linepay",
      "name": "LINE Pay",
      "operator": "連加網路商業（LINE Pay）",
      "type": "epay | wallet | stored-value | points",
      "summary": "一句話（自寫）",
      "pointsCurrency": "LINE POINTS（1 點＝1 元）",
      "howItStacks": "與信用卡回饋如何疊加的說明（自寫）",
      "officialUrl": "https://…",
      "rewards": [ "與 cards 的 reward 相同結構" ],
      "notes": []
    }
  ],
  "blockedHosts": [],
  "researchNotes": ""
}
```

## kind = "merchants"（通路會員制度與省錢攻略）

```json
{
  "kind": "merchants",
  "merchants": [
    {
      "channelId": "pxmart",
      "program": "會員制度與點數規則摘要（自寫）",
      "ownPay": "自有支付（例如 PX Pay／全支付）與特色",
      "tips": [
        {"text": "一條可執行的省錢作法（自寫）", "validFrom": null, "validUntil": null, "source": { "…": "…" }}
      ],
      "stacking": ["步驟 1：…", "步驟 2：…"]
    }
  ],
  "blockedHosts": [],
  "researchNotes": ""
}
```

- `stacking` 是「疊加順序」：商家會員／點數 → 支付工具 → 信用卡 → 導購平台，各寫一句。只寫一般性作法，不寫特定卡的回饋率（卡的回饋率由 cards 資料計算）。
- `tips` 每條都要有官方 `source`。

## kind = "invest"（理財資訊：只放一般性知識與官方數字）

```json
{
  "kind": "invest",
  "items": [
    {
      "id": "deposit-insurance",
      "section": "safety | deposit | tax | broker | basics",
      "title": "存款保險保障額度",
      "body": "2～4 句白話說明（自寫）",
      "facts": [
        {"label": "每家要保機構最高保額", "value": "新臺幣 300 萬元", "asOf": "2026-12-23", "source": { "…": "…" }}
      ]
    }
  ],
  "blockedHosts": [],
  "researchNotes": ""
}
```

- **嚴禁**個股、個別基金或 ETF 的買賣建議、目標價、推薦標的；也不寫保險商品推介。只能是制度、費用、利率、稅務門檻等事實。

## 補充欄位（整理階段加入）

- reward 的 `excludeChannels`（選填，通路或類別 id 陣列）：條款**明確寫出不適用**的通路或類別。查詢器遇到被排除的通路時，這筆回饋不會出現（即使它是以 `cat-general` 回退適用）。只在官方文字明確排除時才填；同一個 id 不可同時出現在 `channels`。
- account tier 的 `durationMonths`（選填，正整數或 `null`）：優惠只給開戶或達成條件後的前幾個月時填寫。這時 `validUntil` 代表申請期限，利息試算會把這個利率計入前幾個月，不受 `validUntil` 截斷。**有月數限制就請明填**；`condition` 只要提到月數或天數（「N 個月」「N 天」，包含資格的回溯期、完成期限、回饋入帳時間），這個欄位就是必填：沒有月數限制時填 `null`，沒填驗證會失敗，該檔案不會被採用。條件文字沒有寫出月數或天數、也沒填這個欄位時，合併腳本才會從文字推測（例如「至次月底」），推得的結果列在 `data/site/merge-report.json` 的 `inferredDurations`，合併與驗證時會提醒補填。
- 利息試算（「放一年估算利息」）逐月計算：沒有 `durationMonths` 的級距只在 `validFrom`～`validUntil` 之間計入，到期後改用已收錄的下一期級距（另一筆 `validFrom` 較晚的 tier）或沒有期限的牌告利率級距。到期後沒有任何級距可接續時，那段期間不計息，頁面會註明從哪一天起未計入。所以官方已公告下一期利率時請另外新增一筆 tier，也盡量收錄牌告利率。
- `expired`（合併時自動加上，不要手填）：卡片、支付、帳戶、通路攻略底下被剔除的過期紀錄只留下 `validUntil` 與適用通路（`channels`、`excludeChannels`）。建置用它算 sitemap 的 `lastmod`：有回饋到期或新一期生效的頁面，`lastmod` 會前進到到期的隔天或生效日（不超過建置日），不只看查核日期。
- 所有會顯示給讀者的文字（title、summary、annualFee、cap.text、requirements、paymentNote、exclusions、condition、notes、tips、body）不得出現資料欄位名稱或整理過程的說明，這類說明請寫在 `source.note`（不顯示）。用語以台灣慣用說法為準（例：實體通路，不寫「線下」）。驗證會擋下這些字眼：本筆、同上、待複核、未能讀取、此處參照、低信心、搜尋摘要、搜尋結果摘要、線下（清單在 `scripts/validate-research.mjs` 的 `BANNED_WORDING`）。
- 同一個 id 不可出現在兩個檔案。合併時若遇到重複，會保留已查核檔案（`verified` 不是 `false`）的那一筆，其次取檔名在前者，並在合併報告與檢查輸出中提醒。

## 店點資料（data/geo）

地圖用的店點不走上面的 `data/catalog/` 流程，由每週的店點管線（`scripts/fetch-places.mjs`）維護。怎麼運作、怎麼看報告見 [AUTO_UPDATE.md](AUTO_UPDATE.md) 的「店點資料的每週更新」，怎麼校正對照表見 [data/geo/README.md](../data/geo/README.md)。這一節只講檔案格式。

`places.json`、`meta.json`、`areas.json` 是 **OpenStreetMap 的衍生資料，採 ODbL 1.0**（不是 MIT）；`brands.json`、`overrides.json`、`areas.seed.json` 是本站自編。OpenStreetMap 任何人都能編輯，所以這些檔案裡來自外部的字串只有「門市名」與「鄉鎮市區地名」兩種，而且都要過正面表列；讀這些檔的程式（管線、建置、瀏覽器）用的是同一組檢查函式（`src/assets/geo.js`、`scripts/geo-match.mjs`）。

### `data/geo/places.json`（管線寫入）

```json
{"v":1,"fixture":false,"license":"ODbL-1.0","attribution":"© OpenStreetMap contributors",
"generatedAt":"2026-12-28","osmBase":"2026-12-27T19:02:11Z","places":[
["familymart","n111",2503300,12156500,"市府店"],
["seven-eleven","w222",2504780,12151700,""]
]}
```

- `places` 一筆一行：`[通路 id, 來源元素, 緯度×100000, 經度×100000, 門市名]`，依通路 id、來源元素（先比字母 `n`、`r`、`w`、`x`，再比編號大小）排序。同一份輸入產生的檔案逐位元相同。
- 來源元素：OpenStreetMap 的節點 `n`、路徑 `w`、關係 `r` 加編號；`x` 開頭的是 `overrides.json` 人工新增的。同一個來源元素只會出現一次。
- 座標是四捨五入的整數（約 1 公尺），必須通過 `inTaiwan()`（一個外框加上本島、澎湖、金門、馬祖與其餘離島的幾條粗略規則，用來擋掉對岸沿海的同品牌門市）。
- 門市名是空字串或通過 `validBranch()` 的字串：只能有漢字、英數字、空白、連字號、括號，1 到 24 個字，結尾是「店、門市、館、站、中心、廣場、百貨、商場、大樓、航廈、服務區、餐廳、藥局」之一（後面可以再接一個括號）；數字合計最多 3 個（不論連不連續）、中文數字不可以連續 4 個以上、數字加中文數字合計最多 5 個；英文字只能是清單裡的幾個（SOGO、Outlet、LaLaport、Mitsui、Formosa 等），其餘零散的英文字母合計最多 2 個（「A9」「B1」這種）；不可以有 NFKC 正規化會變形的相容字元（全形字母、㈱、① 這種）；也不可以含禁用字樣（LINE、加賴、微信、回饋、貸款、徵才、網址、粗話等）。空字串在畫面上顯示成「未命名門市」。
- `fixture`：`true` 表示示範資料（測試用的一小塊樣本）；這時 `license` 是 `none`、`attribution` 是「示範用的虛構店點」。管線不會把示範資料寫進 `data/geo/`。
- `generatedAt`：這份快照產生的日期（台灣時間）。`osmBase`：各批查詢回報的 OpenStreetMap 資料時間裡最舊的那一個，沒有就是 `null`。格式固定是 `YYYY-MM-DDTHH:MM:SSZ`；Overpass 回的字串不是這個格式就當成沒有（這個值會進報告與公開的索引檔，不讓任意文字跟著進去），`validatePlaces()` 與 `validateMeta()` 也照這個格式檢查。
- 讀取時用 `validatePlaces()`：結構不對（`v`、排序、重複的來源元素）整份不用；個別壞掉的列（座標在範圍外、門市名不合規則、通路 id 格式不對）略過那一列，壞列超過 1% 整份不用。

### `data/geo/meta.json`（管線寫入）

```json
{"v":1,"generatedAt":"2026-12-28","osmBase":"2026-12-27T19:02:11Z","total":2,
"channels":{
 "familymart":{"count":1,"fetchedAt":"2026-12-28","carried":false},
 "seven-eleven":{"count":1,"fetchedAt":"2026-12-21","carried":true}
},
"pending":[
["familymart","n222",2503500,12156600,"市府二店","2026-12-28"]
],
"areasChecked":true}
```

- `channels`：每個通路在 `places.json` 裡的筆數、資料是哪一天取得的（`fetchedAt`）、這一輪是不是沿用上一份（`carried`）。`total` 是 `places.json` 的總筆數。筆數對不上時建置會把快照當成壞的。
- `pending`：**待觀察**的新門市，或既有門市的新名稱、新位置。欄位同 `places.json`，最後多一欄「第一次看到的日期」，排序相同。**這裡的東西不會出現在網站上**；下一輪（至少隔 6 天）沒變才移進 `places.json`。
- `areasChecked`：種子地名（`areas.seed.json`）是不是全部通過這一輪的檢核（縣市中心與車站 1 公里內有超商）。不是 `true` 時，地區選單會多一句「位置為近似值」。
- `areasPending`（有內容才出現）：待觀察的鄉鎮市區地名，每筆是 `[地名 id, 名稱, 第一次看到的日期]`。

### `data/geo/brands.json`（品牌對照表，人工維護）

```json
{"v":1,"brands":[
 {"channel":"seven-eleven","abbr":"7-11","batch":"A","types":["shop=convenience"],"wikidata":["Q259340"],
  "names":["7eleven","711","seveneleven","統一超商"],"exclude":["蝦皮"],"operator":false,"expect":[3000,12000],"dedupeM":25,"note":""},
 {"channel":"sogo","abbr":"SOGO","batch":"D","types":["shop=department_store","shop=mall"],"match":"contains","wikidata":[],
  "names":["遠東sogo","太平洋sogo","太平洋崇光","sogo","遠東gardencity"],"exclude":["廣三"],"operator":false,"expect":[4,16],"dedupeM":200,"note":"","dedupeSameBranch":true}
]}
```

| 欄位 | 必填 | 說明 |
|---|---|---|
| `channel` | 是 | 通路 id。不在通路表裡、或是純線上通路時管線只印警告（照常抓，建置時略過那個通路） |
| `abbr` | 是 | 地圖標記上的縮寫，1 到 4 個字（字母、數字、連字號） |
| `batch` | 建議 | 查詢批次 `A` 到 `F`。有寫時，那一批失敗這個通路就沿用舊資料；沒寫（或 `null`）時由 `types` 推算依賴哪幾批 |
| `types` | 是 | 元素要有其中一個類型標記才算，例如 `shop=convenience` |
| `match` | 否 | `prefix`（預設）：名稱或品牌欄位正規化後**以 `names` 之一開頭**；`contains`：**包含 `names` 之一**。名稱常帶地名或母品牌前綴的百貨用 `contains` |
| `wikidata` | 是 | `brand:wikidata` 的值（`Q` 加數字），可以是空陣列 |
| `names` | 是 | 要比對的寫法，**必須先正規化**（`norm(x) === x`：半形、小寫、「臺」改「台」、去掉空白與 `-·.'_` 等符號） |
| `exclude` | 是 | 名稱或品牌欄位包含其中一個就不算；同樣要先正規化 |
| `operator` | 是 | `true` 時也比對經營者欄位（只有加油站通路開） |
| `expect` | 是 | `[下限, 上限]`，兩個遞增的非負整數。還沒有舊資料時，筆數不在範圍內就不收 |
| `dedupeM` | 是 | 同通路在這個距離（公尺）內只留一筆。留哪一筆：上一份快照已有的 → 有門市名的 → 節點 → 編號小的。兩筆都有合格的門市名而且不一樣時不合併；門市名相同（先正規化、去掉結尾字再比，至少兩個字）的兩筆在 100 公尺內也合併 |
| `dedupeSameBranch` | 否 | `true` 時只有門市名相同、或其中一筆沒有門市名才合併（比的是清理前的名稱，不合正面表列而輸出成空白的也算） |
| `branchSuffix` | 否 | 門市名允許的結尾字之一（目前百貨通路填 `店`）。元素的名稱去掉品牌之後是純地名（2 到 8 個漢字，後面可以接一個 `A13` 這種館別）而不合正面表列時，補上這個結尾字再檢查一次 |
| `note` | 是 | 畫面上顯示的一句提醒（60 字內，純文字），沒有就給空字串 |

格式錯誤（上表的規則）管線會中止並指出是哪一筆；這是人工維護的檔，錯了要修。

### `data/geo/overrides.json`（人工覆寫）

```json
{"v":1,
 "exclude":[{"osm":"n123","reason":"已歇業，OpenStreetMap 尚未更新"}],
 "assign":[{"osm":"w456","channel":"breeze","branch":"台北車站店","reason":"名稱比對不到"}],
 "add":[{"channel":"taipei101","lat":25.0340,"lng":121.5645,"branch":"購物中心","reason":"大樓本體不是商場標記"}]}
```

- `exclude`：不收這個來源元素。也是發現惡意修改時的下架工具。
- `assign`：把這個來源元素指定給某個通路（`branch` 選填）。
- `add`：新增 OpenStreetMap 上沒有的據點，來源元素依陣列順序編成 `x1`、`x2`…。人工新增的點不必觀察一輪。
- 每一筆都必填 `reason`；`branch` 同樣要過 `validBranch()`；座標要過 `inTaiwan()`。

### `data/geo/areas.seed.json`（種子地名，人工維護）與 `data/geo/areas.json`（管線產生）

```json
{"v":1,"src":"seed","areas":[
 {"id":"taipei-main-station","name":"台北車站","group":"台北市","lat":25.05,"lng":121.52,"kind":"station"},
 {"id":"kaohsiung-city","name":"高雄市政府","group":"高雄市","lat":22.62,"lng":120.31,"kind":"city"}
]}
```

- `id` 符合 `^[a-z0-9][a-z0-9-]*$`；`kind` 是 `city`、`district`、`station` 之一；`group` 是縣市名（下拉選單的分組）；座標要過 `inTaiwan()`。
- **種子**（`src` 是 `seed`）：各縣市的中心與主要車站。座標只寫到小數 2 位（約 1 公里），畫面用語是「{地名}一帶」。管線每次執行都檢核，結果寫在報告與 `meta.json` 的 `areasChecked`。
- **管線產生的版本**（`src` 是 `osm`，ODbL）：鄉鎮市區的中心點（`kind` 是 `district`，`id` 是 `d-` 加 OpenStreetMap 節點編號，座標到小數 3 位，名稱要符合「一到五個漢字加區、鄉、鎮、市」），加上種子裡通過檢核的車站與縣市中心。合格的地名不在 150 到 500 筆之間、或查詢回應對不回 22 個縣市時不產生；新出現或改名的地名同樣先觀察一輪。
- 兩個檔都必須有 `taipei-main-station`。建置時有 `areas.json` 就用它，沒有就用 `areas.seed.json`。
- 建置輸出的 `dist/data/geo/areas.json`：來源是管線產生的版本（`src` 是 `osm`）而且不是示範資料時，檔頭多帶 `license`（`ODbL-1.0`）、`licenseUrl`、`attribution`、`source` 四個欄位（和同資料夾的 `index.json` 相同）；用種子（本站自編）或示範資料時不帶。

### `map.config.json` 與 `game.config.json`（repo 根目錄）

這兩個是設定檔，不是資料，所以不放在 `data/`（`data/` 的合併請求可以自動合併，而圖磚網址決定內容安全政策放行哪個網域）。格式不對時建置會中止。

```json
{ "v": 1,
  "tiles": { "name": "OpenStreetMap",
             "url": "https://tile.openstreetmap.org/{z}/{x}/{y}.png", "attribution": "© OpenStreetMap 貢獻者",
             "attributionUrl": "https://www.openstreetmap.org/copyright", "privacyUrl": "https://osmfoundation.org/wiki/Privacy_Policy",
             "provider": "OpenStreetMap 基金會及其內容傳遞服務商", "crossOrigin": "anonymous", "maxZoom": 19 },
  "minZoom": 7, "maxZoom": 18, "bounds": [[21.7, 117.9], [26.5, 122.3]], "center": [23.7, 121.0], "zoom": 7 }
```

- `tiles`：街道底圖的圖磚服務。`url` 必須是 https，含 `{z}`、`{x}`、`{y}`，不含 `*` 與 `{s}`（內容安全政策只放行這一個網域）；`attributionUrl`、`privacyUrl` 必須是 https；`crossOrigin` 是 `"anonymous"`（圖磚請求不帶 cookie）或 `null`；`maxZoom` 是 1 到 22 的整數。
- `tiles.name`（**必填**，1 到 20 個字的純文字）：畫面上稱呼圖磚來源的短名稱。告訴使用者「資料交給誰」的句子都用它（「街道底圖來自 {name}」「{name} 的伺服器會收到你的 IP 位址」「載入街道底圖（{name}）」），換供應者時才不會留著上一家的名字；`check-dist` 會檢查這幾句有沒有寫出設定的名稱。`provider` 是關於頁與詳細說明裡寫的提供者全名，`attribution` 是地圖角落的出處文字（各 1 到 60 個字）。
- `tiles` 設成 `null`：完全不連外部圖磚。地圖仍然顯示，畫的是簡圖（本站店點資料的泡泡與門市標記），清單不受影響；「載入街道底圖」勾選框與定位後的詢問不輸出。這是正式支援的模式，流量太大或圖磚服務出問題時用（見 AUTO_UPDATE.md）。
- 圖磚網域同時寫在 `vercel.json` 的 `Content-Security-Policy`（`img-src`）；改 `tiles.url` 的網域或把 `tiles` 設成 `null` 時要一起改，否則 `check-dist` 會失敗。
- `minZoom`、`maxZoom`、`bounds`、`center`、`zoom`：地圖的縮放範圍、可拖曳的範圍與一開始的位置。

```json
{ "v": 1, "default": "ask" }
```

- `game.config.json` 的 `default`：`ask`（先問再記）或 `off`（不問、不記，使用者要自己到「我的羅盤」打開）。沒有「不問就記」的選項。
