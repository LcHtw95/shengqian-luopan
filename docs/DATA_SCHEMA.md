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

- `method` 另有 `image`（內容是看官方活動圖得到的），**只有 `kind = "promos"` 可以用**，其他種類填了會被擋下。店家活動的來源另有幾條比較嚴的規定（不接受 `search`、不接受 `low`、引句最多 80 字），見下面「kind = "promos"」一節。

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
          "applyUntil": "2026-12-31",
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
- `applyUntil`（選填，信用卡與支付工具的回饋都可用）：申辦或取得資格的截止日，`YYYY-MM-DD`，含當天；沒有就整個欄位不填。`validUntil` 仍填**回饋**的到期日，`applyUntil` 不可以晚於它。
  - 限某段期間內申辦才有的新戶、新申辦回饋，官方寫了申辦（申請、開戶）截止日就要填。核卡期限不是申辦截止日，寫在 `requirements`。
  - 過了那一天，這筆不再進排行與「估算最高」（勾了「包含新戶限定優惠」也一樣）；卡片頁與支付頁仍列出，標示「限 YYYY/MM/DD 前申辦者，現在申辦不適用」。沒有重建的頁面由瀏覽器依當天日期判斷。
- `audience`：`all` 所有持卡人；`new` 限新戶（「限某段期間內新申辦」的回饋也填 `new`，既有卡友首次申辦算不算寫在 `requirements`）；`condition` 需達成特定條件（帳戶自扣、指定等級等，條件寫在 `requirements`）。`all` 的回饋會出現在「不需資格或登錄，估算最高」的答案裡，所以**要另外申請或設定才拿得到的回饋不可填 `all`**：`requirements` 寫了須申請／申辦、電子帳單（帳單 e 化）、自動扣繳這類門檻，而 `audience` 是 `all`、`needRegistration` 是 `false` 時，驗證會失敗（`scripts/validate-research.mjs` 的 `gatedRequirement`）。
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
- `perks.freeTransfers`、`perks.freeWithdrawals`、`perks.other` 的每一項與 `notes` 的每一項，可以是純文字，也可以寫成有期限的物件：`{"text": "跨行轉帳每月 5 次免手續費", "validUntil": "2026-12-31"}`。
  - `validUntil` 是最後適用日（`YYYY-MM-DD`），沒有期限就填 `null` 或直接寫純文字；物件只能有這兩個鍵。
  - 畫面會在文字後面自動接「（至 2026/12/31 止）」，過了那一天改成「（已於 2026/12/31 到期）」，沒有重建的頁面也會依當天日期改寫。所以 `text` 裡不用再寫到期日。
  - 只在某個活動期間成立的權益、試算與說明，都請用有期限的寫法；純文字不會隨日期改變。
- 收錄的優利級距都到期、只剩沒有期限的 `audience: "all"` 級距時，列表會自動寫「優利已於 YYYY/MM/DD 到期，新一期尚未公告」，不用另外加說明。官方已公告下一期時請新增一筆 tier，這句就不會出現。
- 存款超過所有級距的額度時，超過的部分不計息，畫面會註明從多少錢以上未計入。查得到牌告利率時請補一筆 `upTo: null` 的級距。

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

- `notes` 的每一項可以是純文字，或有期限的 `{"text": "…", "validUntil": "YYYY-MM-DD"}`，寫法與畫面同上面 accounts 的說明。
- `rewards` 的 `channels` 不要掛 `cat-general`：支付工具的回饋只在收得到它的商店成立，掛在全類別會被套到不能用的通路。請列確定可用的通路，或在 `data/overrides.json` 收窄；兩者都沒有時，`scripts/validate-research.mjs` 會印出提醒（不影響驗證結果）。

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
- `program`、`ownPay`、`stacking` 沒有期限，活動到期後不會自動下架，所以不要寫有期限的回饋率；請寫在 `tips`（有 `validUntil`）。這三個欄位出現百分比時，`scripts/validate-research.mjs` 會印出提醒（不影響驗證結果）；長期不變的規則（例如折抵上限）可以保留。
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
- account tier 的 `group`（選填，12 字以內的方案名稱，例如 `"新戶"`、`"舊戶"`）：同一個帳戶裡**不能同時適用**的級距才填，互斥的每一邊填不同的名稱，同一個方案的各級距填同一個名稱。沒有填的級距（例如牌告利率）和每一組都能疊用。
  - 利息試算把每一組和沒有填的級距合起來各算一次，採用利息最高的一組；「最高年利率」與下方說明也只看採用的那一組，名稱會顯示在畫面上。
  - 只依官方條件判斷：資格互斥（限新戶／限舊戶）或條款寫明不得併用才填。新戶優惠期滿後也能適用的級距（例如元大的階梯加碼）不算互斥，不要填；兩個級距的金額範圍相同時本來就只取較高的利率，也不用填。
- 待確認（`source.confidence` 是 `low`）的級距不計入利息試算、最高年利率與帳戶排序，畫面另外寫「另有 N%（…）待確認，未計入估算與排序」；帳戶沒有其他現行級距時才用它，並排在有確認資料的帳戶之後。
- 利息試算（「放一年估算利息」）逐月計算：沒有 `durationMonths` 的級距只在 `validFrom`～`validUntil` 之間計入，到期後改用已收錄的下一期級距（另一筆 `validFrom` 較晚的 tier）或沒有期限的牌告利率級距。到期後沒有任何級距可接續時，那段期間不計息，頁面會註明從哪一天起未計入。所以官方已公告下一期利率時請另外新增一筆 tier，也盡量收錄牌告利率。
- 通路的 `payOnly`（選填，只能是 `true`；寫在 `data/channels.json` 的通路，或各檔 `newChannels` 的通路）：官方寫明**這個通路只收指定的付款方式**（例如好市多賣場只收現金與聯名卡）。查詢器、通路頁與附近清單的排行只列 `channels` 直接指名這個通路的回饋，不套用所屬類別與 `cat-general`；信用卡與行動支付都一樣；換期提醒的張數在這種通路也只算指名它的回饋。填了就要一起填：
  - `payNote`：只收哪些付款方式，一句話、結尾不加標點，顯示在排行上方（畫面會接「，所以這裡只列指名這個通路的回饋。」）。
  - `paySource`：官方依據，格式和其他 `source` 相同，每天的來源監看（`scripts/check-sources.mjs`）也會檢查它。沒有官方說法就不要填 `payOnly`；同一個品牌的賣場、加油站、線上購物是不同通路，要分開查證。
- `expired`（合併時自動加上，不要手填）：卡片、支付、帳戶、通路攻略底下被剔除的過期紀錄只留下 `validUntil` 與適用通路（`channels`、`excludeChannels`）。信用卡另外留 `title`、`rate`、`audience`（待確認的再留 `source.confidence`），卡片頁用來列出「哪一筆已到期、新一期查核中」。建置用它算 sitemap 的 `lastmod`：有回饋到期或新一期生效的頁面，`lastmod` 會前進到到期的隔天或生效日（不超過建置日），不只看查核日期。
- 所有會顯示給讀者的文字（title、summary、annualFee、cap.text、requirements、paymentNote、exclusions、condition、notes、tips、body）不得出現資料欄位名稱或整理過程的說明，這類說明請寫在 `source.note`（不顯示）。用語以台灣慣用說法為準（例：實體通路，不寫「線下」）。驗證會擋下這些字眼：本筆、同上、待複核、未能讀取、此處參照、低信心、搜尋摘要、搜尋結果摘要、線下（清單在 `scripts/validate-research.mjs` 的 `BANNED_WORDING`）。
- 同一個 id 不可出現在兩個檔案。合併時若遇到重複，會保留已查核檔案（`verified` 不是 `false`）的那一筆，其次取檔名在前者，並在合併報告與檢查輸出中提醒。

## kind = "promos"（店家活動）

品牌自己辦、走進門市就能用的活動（買一送一、第二件優惠、組合價、會員日這一類），和付款工具無關。這一種資料和上面幾種走不同的流程：一個品牌一個檔，由每天的店家活動複查維護（流程見 [AUTO_UPDATE.md](AUTO_UPDATE.md) 與 [PROMOS_RUNBOOK.md](PROMOS_RUNBOOK.md)），每週與每月的複查不要動。這一節只講檔案格式與檢查規則。

| 檔案 | 誰寫 | 用途 |
|---|---|---|
| `promos.config.json`（repo 根目錄） | 人 | 品牌分級、網域白名單、上限、總開關。不在 `data/` 下，所以不會被自動合併 |
| `data/catalog/promos-<channelId>.json` | 每日複查、人 | 活動紀錄，一個品牌一個檔 |
| `data/promo-state.json` | `scripts/promo-probe.mjs --apply`；站主只改 `paused`、清掉 `review` | 每個品牌的清單對照日、清單指紋、核對憑據、執行紀錄 |
| `data/site/promos.json` | `scripts/merge-research.mjs` | 合併後、已套用下架規則的結果。**不進版控**（列在 `.gitignore`）：每個建置流程都會先合併，依當天日期重新產生。檔案不存在時一律當成關閉 |

### `data/catalog/promos-<channelId>.json`

```json
{ "kind": "promos", "channelId": "starbucks", "promos": [ /* 活動紀錄 */ ] }
```

- 檔名一定是 `promos-<channelId>.json`；`channelId` 等於檔名裡的那一段、存在於 `data/channels.json`、而且列在 `promos.config.json` 的 `brands` 裡（層級不限）。品牌改成 `off` 之後檔案可以留著，驗證照樣通過，只是合併不輸出。
- 最上層只有這三個鍵。**不使用** `verified`、`polished`、`newChannels`：店家活動沒有「未查核先上架、信心降一級」這條路。
- `promos` 可以是空陣列；最多 `limits.maxRecordsPerFile`（40）筆，含已到期、等著清掉的。

### 活動紀錄

```json
{
  "id": "starbucks-20261202-n5542",
  "sourceKey": "n5542",
  "title": "自己改寫的標題（≤30 字）",
  "summary": "一句話講買什麼得到什麼（自己改寫，≤80 字）",
  "mechanic": "bogo | nth-discount | price-off | bundle | gift | add-on | member-day",
  "items": ["品名（0 到 6 項，每項 ≤30 字）"],
  "validFrom": "2026-12-02",
  "validUntil": "2026-12-28",
  "ongoing": false,
  "period": { "text": "逐字抄錄官方寫的活動期間（≤40 字）", "basis": "stated | year-inferred | month-only | listed-dates | ongoing", "alt": null },
  "weekdays": null,
  "onDates": null,
  "timeText": null,
  "howLimit": null,
  "conditions": ["自己改寫的條件（0 到 6 項，每項 ≤60 字；最容易讓人白跑的排第一條，卡片收合時沒有別的限制可寫就會印這一條）"],
  "needsMembership": null,
  "memberNote": null,
  "payLimit": null,
  "storeScope": { "type": "all | excludes | listed | unstated", "note": null, "listUrl": null },
  "firstSeenAt": "2026-12-24",
  "withdrawnAt": null,
  "supersedes": null,
  "hold": null,
  "source": {
    "url": "https://看得到這筆活動內容的官方內頁",
    "title": "官方頁面標題原文",
    "type": "merchant",
    "method": "page | pdf | image",
    "image": "https://官方活動圖（method 是 image 時必填）",
    "verifiedAt": "2026-12-24",
    "confidence": "high | medium",
    "quote": "官方原文短句（≤80 字）",
    "note": "查核備註（不顯示）"
  }
}
```

上面列的鍵除了 `source.image`、`source.ack`、`source.note` 以外**都必填**：沒有值就填 `null`，鍵一定要在。多出來的鍵會被擋下。`source.ack` 只有要放行 V18 到 V21 的關鍵字時才寫，例如 `"ack": ["pay"]`；沒有就不要這個鍵，空陣列會被擋下。

- `items`：官方品項超過 6 項時只舉幾項。沒有欄位記官方總共幾項，程式分不出有沒有列全，所以畫面上兩項以上一律寫成「品項（不一定列全）：…」；**只填一項代表官方就只有這一項**，畫面寫「品項：…」、不加註。官方有好幾項時至少填兩項，或留空陣列。官方有寫總項數時寫進標題或摘要（例如「共 35 項」）。
- `sourceKey`：官方清單上那一則公告的鍵（`^[a-z0-9][a-z0-9-]{1,39}$`），由讀清單的程式回報。一則公告拆成多筆時共用同一個。
- `validFrom`／`validUntil`／`ongoing`：官方只寫「至某日」時 `validFrom` 是 `null`；官方寫了起始日、沒寫結束日時 `ongoing` 是 `true`、`validUntil` 是 `null`。沒有結束日的上架紀錄一個品牌最多 2 筆。
- `period.text` 是官方寫的**活動**期間原文（不含兌換期、領取期），起訖日必須和它解析出來的結果一致（見下面「期間核對」）。`period.alt` 是 `{ "text", "where" }`（各 ≤40、≤20 字），官方另一個地方寫了不一樣的期間時用。`where` 含「內嵌資料」時，`text` 是程式由頁面內嵌資料換算的期間（全聯），`--apply` 拿它和當天換算的結果比對。
- `weekdays`：只有某幾個星期適用時填 ISO 星期（1 是週一、7 是週日），不重複、由小到大。`onDates`：只有某幾天適用時填日期陣列，由小到大，都在起訖日之內。兩者不能同時有值；沒有這種限制就填 `null`，不要填空陣列。
- `timeText`（≤30 字）：官方寫的時段，例「每天 19:00 之後」。只顯示、不計算；不得寫星期與日期。
- `howLimit`（≤30 字）：「怎麼買才算」的限制，例「限自助點餐機」「要輸入優惠代碼」。不得寫星期、日期與時刻。
- **會讓人白跑一趟的限制，要寫進 `howLimit`、`payLimit`，或放在 `conditions` 的第一條。** 卡片平常是收合的，收合時只看得到標題、付款（`payLimit`）、會員、怎麼買（`howLimit`）、「有門市限制」、時段與到期日；其餘條件要點開才看得到。`conditions` 第一條也只有在付款、會員、怎麼買、門市四種限制**都沒有**時才會印在收合的卡片上，所以已經有其中一種的活動，不要指望排第一就看得到：重要的買法限制請寫進 `howLimit`。
- `needsMembership`：`true` 是官方寫明限會員（`memberNote` 必填，≤20 字，寫是哪一種會員）；`false` 是官方**寫明**不限會員（`source.note` 要寫出是哪一句）；官方沒寫就是 `null`，不可以因為看起來不需要就填 `false`。
- `payLimit`（≤30 字）：限定付款方式時必填，寫出是哪一種。唯一可以說「不知道是哪一種卡」的寫法是 V24 的固定句子。
- `storeScope.type`：`all`（官方寫全門市）、`excludes`（官方寫了有門市不適用，不論有沒有給名單）、`listed`（官方列了適用門市）、`unstated`（官方沒寫）。`excludes`、`listed` 時 `note` 必填（≤60 字），其餘必須是 `null`。
- `firstSeenAt`：本站第一次寫下這一期內容的日期，之後不改。官方沒寫年份時，年份以它為基準推算。
- `withdrawnAt`：下架的那一天，有值就不上架。`supersedes`：這一筆取代了哪一個 id（延長或更正時用）。
- `hold`：`{ "reason", "since", "note" }`，有值就不上架。`note` ≤200 字，只寫最新狀況（每次整句換掉，不往後接）。`reason` 是 `date-ambiguous`（期間解析不出唯一答案）、`image-unclear`（圖上的數字看不清楚）、`source-conflict`（官方兩處寫的對不起來）、`text-mismatch`（抄的字在抓回的內容裡找不到）、`manual`（站主手動保留，自動流程不得設、不得解）。保留中的紀錄，`validUntil` 與 `period.text` 可以先填 `null`；超過 `limits.holdMaxDays`（7）天還沒解除的，由 `--apply` 移除並記成不收錄（`manual` 除外）。
- 只能用 App 的活動不在收錄範圍：紀錄有 `needsApp` 這個鍵時只能是 `false`（`true`、`"true"`、`1` 都擋下）。紀錄層沒有 `verified` 這個欄位，不論值是什麼都擋下。
- 日期欄位（`validFrom`、`validUntil`、`onDates`、`firstSeenAt`、`withdrawnAt`、`hold.since`、`source.verifiedAt`）必須是真的存在的那一天，`2026-11-31`、`2027-02-30` 不算。

**來源**和其他種類不同的地方：

- `source.type` 固定是 `merchant`。
- `source.method` 是 `page`（頁面文字）、`pdf`（有文字層、引句能在文字層找到的 PDF）或 `image`（內容是看圖得到的，含沒有文字層的 PDF）。**`image` 只有店家活動可以用；`search` 在店家活動不允許。**
- `source.confidence` 只有 `high`、`medium`。圖片來源、只寫到月份的期間、有 `period.alt` 的最高 `medium`。
- `source.url`、`source.image`、`storeScope.listUrl` 都必須是 https，主機要在該品牌的 `hosts` 白名單內（完整比對）。`source.url` 不能是網站首頁，也不能是品牌的清單入口（設定檔標了 `detailOnList` 的品牌例外）。
- `source.quote` 最多 80 個字（不沿用其他種類的寬限）。
- `source.verifiedAt` 是**最後一次確認過內容**的日期，不是清單對照日。
- `source.ack`：見下面 V18 到 V21。

### id 規則

`<channelId>-<日期段>-<sourceKey>[-<短尾>][-r<n>]`

- 日期段：`ongoing` 是 `true` 時用字面 `ongoing`；其餘用 `validFrom` 去掉連字號；`validFrom` 是 `null` 時用 `firstSeenAt` 去掉連字號。
- 短尾：同一則公告拆成多筆時用來區分，`[a-z0-9]{1,8}`，不得長得像修訂尾碼。
- 修訂尾碼 `-r2` 到 `-r9`，一定在最後；有修訂尾碼的紀錄 `supersedes` 必填，指的是前一版（`-r2` 取代沒有尾碼的那一筆，`-r3` 取代 `-r2`）。
- 例：`starbucks-20261202-n5542`、`starbucks-20261202-n5542-r2`、`starbucks-20260701-n5404-mon`、`starbucks-ongoing-n2313`。

**已上架的 id（`hold` 與 `withdrawnAt` 都是 `null`），期間只能變嚴，不能變寬。** 官方改了期間時：

| 官方改了什麼 | 寫法 |
|---|---|
| 縮短（提早結束、適用日變少），起始日不變 | 原地修改同一筆：`validUntil` 只能改早，`onDates`、`weekdays` 只能變成原來的子集；重抄 `period.text`；`source.verifiedAt` 改成當天 |
| 延長或更正，起始日不變 | 舊的那筆設 `withdrawnAt`；新增一筆，id 是舊 id 加 `-r2`，`supersedes` 填舊 id，`firstSeenAt` 是當天 |
| 起始日變了，或官方沿用同一個內頁換成新一期 | 新 id 的日期段自然不同，直接新增一筆；舊的還沒過最後適用日就設 `withdrawnAt` |
| 保留中的紀錄補齊了期間 | 保留中的紀錄從沒上過架，所有欄位（含 id）都可以改；解除保留時 id 的日期段重算，`firstSeenAt` 不變 |

已上架的紀錄要改成保留時只加上 `hold`，期間欄位先不動。

### 期間核對

`scripts/promo-dates.mjs` 把 `period.text` 解析成起訖日，和紀錄填的比對，不一致就擋下。**不可以改起訖日去湊**；解析不出唯一答案就設 `hold`（`date-ambiguous`），或把公告拆成多筆、各自抄一段乾淨的期間字串。

| `period.basis` | 什麼時候用 |
|---|---|
| `stated` | 官方寫了年份，解析出唯一的起訖日（單日活動起訖同一天；只寫「至某日」時 `validFrom` 是 `null`） |
| `year-inferred` | 官方沒寫年份；用 `firstSeenAt` 的前一年、當年、隔年去試，必須恰有一個合理 |
| `month-only` | 官方只寫到月份；起訖是該月第一天與最後一天，信心最高 `medium` |
| `listed-dates` | 官方列的是幾個日期；`onDates` 逐一等於解析結果，起訖是其中最早與最晚的一天 |
| `ongoing` | 官方寫了起始日、沒寫結束日；`ongoing` 是 `true`、`validUntil` 是 `null` |

有 `period.alt` 時（官方兩處寫的期間不一樣），`basis` 只能是 `stated` 或 `year-inferred`，兩個字串各自要解析出有起有訖的期間，紀錄的起訖日等於兩者的交集；沒有交集就設 `hold`（`source-conflict`）。

這一步只能確認「期間字串和起訖日一致」，不能確認「字串抄對了」；後者由每日流程拿抓回的官方內容比對，結果記在狀態檔的核對憑據。

### 驗證規則（`scripts/validate-research.mjs`）

驗證**不看今天的日期**（同一份檔任何一天驗證結果都一樣；過期與否是合併時的事）。

| 編號 | 內容 |
|---|---|
| V1 | 檔案層：檔名、`channelId`、只有三個鍵、筆數上限；要有 `promos.config.json`，沒有就回報「缺少 promos.config.json」 |
| V2 | 每個欄位的型別、必填、列舉與字數；不認得的鍵擋下 |
| V3 | id 符合上面的規則、同一個檔內不重複（不同品牌的檔之間重複是合併時才查，查到就整個關閉）；有修訂尾碼的必須有 `supersedes`；`supersedes` 指的那一筆如果還在檔裡，必須是同一個 `sourceKey` 而且已經下架 |
| V4 | `validFrom` 不晚於 `validUntil`；`ongoing` 是 `true` 時 `validUntil` 必須是 `null`，是 `false` 而且沒有保留時 `validUntil` 必填 |
| V5 | 期間核對（保留中的紀錄不核對） |
| V6 | `weekdays` 與 `onDates` 不能同時有值；指定了星期，期間內至少要有一天適用 |
| V7 | `method` 只有 `page`、`pdf`、`image`；`confidence` 只有 `high`、`medium`，而且受上面的上限限制 |
| V8 | `method` 是 `image` 時 `source.image` 必填 |
| V9 | 網址是 https、主機在白名單內；`source.url` 不是首頁、不是清單入口。比對前先把路徑解開百分比編碼、連續的斜線併成一條、轉小寫，所以 `//`、`/stores//allevent.jspx`、`AllEvent.jspx`、`allevent%2Ejspx` 都算同一頁；沒有查詢參數的 `index`、`default`、`home`（含副檔名）算首頁 |
| V10 | `source.quote` 最多 80 字、`period.text` 最多 40 字 |
| V11 | 給人看的欄位不寫催促或誇大的用語（限時、必買、錯過這一類，清單是 `scripts/site-config.mjs` 的 `URGENCY_WORDS` 加 `scripts/promo-config.mjs` 的 `PROMO_HYPE`；`conditions` 不查這一項，因為官方條款本身會寫到「不得與限時優惠併用」）；所有給人看的欄位（含 `conditions`）不寫相對日期（今天、明天、後天、昨天）、網址與網域（全形、不帶 https 的、短網址、IP 位址、「點tw」這類寫法也算）、西里爾字母、社群帳號（`@`、「LINE:帳號」）、加好友或私訊或掃碼這類要人去別處聯絡的句子、角括號、看不見的字元與控制文字方向的字元、去掉分隔符號後 8 個以上的數字（電話；0 開頭的另外認斜線、逗號、頓號、波浪號、底線與「轉」；日期、時刻不算）。這是擋常見寫法的清單，不是完整的防線：真正的防線是主機白名單、原文比對、當天重讀與人工抽查 |
| V12 | `firstSeenAt` 不晚於 `source.verifiedAt`；`validFrom` 不晚於 `source.verifiedAt` 加 31 天；`validUntil` 不早於 `firstSeenAt` |
| V13 | `storeScope.note` 和 `type` 相符 |
| V14 | `withdrawnAt` 不早於 `firstSeenAt`；`hold` 要有 `reason` 與 `since` |
| V15 | 沒有結束日的上架紀錄一個品牌最多 2 筆 |
| V16 | `needsApp` 只能是 `false` 或不要這個鍵；紀錄層不得有 `verified`（任何值）；檔案層不得有 `verified: false` |
| V17 | 期間超過 `limits.maxPeriodDays`（120）天的，只有頁面文字或有文字層的 PDF、官方寫明年份、不是靠跨年推算的才收；超過 400 天一律不收 |
| V18 | 付款：下面「掃哪些欄位」列的欄位（`payLimit` 自己除外）提到聯名卡、信用卡、刷卡、簽帳、Pay、支付、icash、悠遊、一卡通、卡友、持卡、「刷…卡」、街口、儲值、隨行卡、錢包時，`payLimit` 必填 |
| V19 | 會員：上述欄位（`memberNote` 自己除外）提到會員、金卡、黑卡、福利卡、星禮程、報手機、報電話、貴賓、VIP、OPENPOINT、登入、帳號、點數，或「限／須／請…App」「App 限定」這種要用 App 才有的寫法時，`needsMembership` 必須是 `true`（填 `false` 或 `null` 都擋下）。另外：`needsMembership` 是 `true` 若且唯若 `memberNote` 有值；是 `false` 時 `source.note` 必填 |
| V20 | 星期與日期：上述欄位提到每週、週幾（週三、周末、週間）、星期、禮拜、平日、假日、每逢、逢幾、每月幾日、括號裡的星期（`(一)~(五)`；緊接在日期後面的 `12/24(四)` 是註記，不算）、「一至五」、英文縮寫（Mon 到 Sun）時，`weekdays` 或 `onDates` 要有值。**另外寫到的日期**也算：自己寫的欄位出現起訖日與期間字串以外的日期（`12/25 當天不適用`、`24 號不適用`）；官方引句裡的日期要後面緊接著「不適用、除外、不供應、限定」這類字才算（引句常帶著整則公告的期間）；官方頁面標題上的日期不查。`timeText`、`howLimit` 出現每週、週幾、星期、禮拜、平日、假日或 `M/D` 樣式的日期一律擋下，沒有 `ack` 可以放行 |
| V21 | 時段：上述欄位（`timeText` 自己除外）提到時刻或時段時，`timeText` 必填：`19:00`、幾點（`7 點`、`七點起`；「集滿 5 點」「滿 10 點兌換」「1 點心」不算）、幾時（`17 時`）、`5pm`、點前、點後、時段、早餐／早午餐／午餐／晚餐／下午茶／宵夜加「時間、限定、供應」、打烊、閉店前、關店前。`howLimit` 不得寫時刻 |
| V22 | `title`、`summary`、`conditions`、`howLimit`、`timeText`、`memberNote` 和官方原文（`source.quote`、`source.title`）連續 15 個字以上相同就擋下；也不得包含完整的引句，或 12 個字以上的完整標題。比對前先正規化（全形轉半形）、去掉空白與標點符號，並把 `items` 裡的品名從兩邊拿掉。算品名的 `items`：兩個字以上、不像一句話（沒有句讀，沒有「優惠、活動、即可、半價、折扣、買幾送幾、第二件、幾折」這類字）；不算品名的 `items` 和其他欄位一樣要比對。任何一項 `items` 都不得包含整句引句 |
| V23 | 同一個 `sourceKey` 加短尾，未保留、未下架的紀錄期間不得重疊（同一頁有兩種品項期間時用不同的短尾拆成兩筆） |
| V24 | 官網只寫「憑卡」「卡友」、沒有說是哪一種卡（目前只有全聯，`PROMO_CARD_UNSTATED`）：`payLimit` 只能是固定句子「需憑卡，官網未說明是哪一種卡」，而且官方原文（`source.title` 或 `source.quote`）真的有這兩個詞之一、沒有寫出卡名、`needsMembership` 是 `true`、`memberNote` 與 `conditions` 第一條是固定句子、信心最高 `medium`。其他「未說明、不明」的 `payLimit` 一律擋下。全聯的原文有這兩個詞而 `payLimit` 是空的也擋下，不能用 `source.ack` 放行（原文寫明會員卡或福利卡、標了限會員，而且沒有同時出現任何付款卡或支付的除外）；`--apply` 另外拿清單上的標題比對，引句沒抄到這兩個詞也會列出來。`payLimit` 寫「無」「沒提」這類沒有寫出限制的也擋下 |

V18 到 V21 掃哪些欄位：`title`、`summary`、`items`、`conditions`、`howLimit`、`storeScope.note`、`payLimit`、`memberNote`、`timeText`、`source.title`、`source.quote`，各類只排除本來就該寫那一類字的欄位（上表括號裡寫的）。比對前先正規化：全形字轉成半形（`１９：００`、`Ｐａｙ` 一樣抓得到）、去掉零寬字元。

V18 到 V21 是用關鍵字抓的，詞表寧可多抓，會有誤判（例如條件寫「不限付款方式」「不累積點數」）。確認過那個字不構成限制時，在 `source.ack` 列出確認過的項目（`pay`、`member`、`weekday`、`time`），並在 `source.note` 寫理由；有 `ack` 沒有理由一樣不過。

既有的用語檢查（內部用語、非台灣用語）照樣適用；`source`、`period`、`sourceKey`、`hold`、`supersedes` 不顯示，不檢查。

`npm run validate` 遇到店家活動檔的問題**只印警告**，不影響其他資料；設了 `PROMOS_STRICT=1` 才會失敗（CI、資料合併請求的檢查與 `npm run promos:precheck` 都有設）。

### `promos.config.json`（repo 根目錄）

```json
{
  "enabled": false,
  "imageSources": "on",
  "userAgent": "Mozilla/5.0 (compatible; promo-freshness-check/1.0)",
  "fresh": { "agingDays": 2, "hideDays": 4, "contentNoteDays": 14, "contentHideDays": 21 },
  "limits": { "perBrandPublished": 8, "totalPublished": 60, "maxPeriodDays": 120, "maxRecordsPerFile": 40, "pruneAfterDays": 14, "…": "其餘是每日流程讀官網的上限" },
  "brands": [
    { "channel": "starbucks", "tier": "auto", "hosts": ["www.starbucks.com.tw"],
      "promoUrl": "https://www.starbucks.com.tw/stores/allevent.jspx",
      "listUrls": ["https://www.starbucks.com.tw/stores/allevent.jspx"],
      "absent": "gone", "minItems": 8, "maxRequests": 30,
      "robots": { "checkedAt": "2026-12-24", "summary": "…" }, "terms": { "checkedAt": "2026-12-24", "summary": "…" }, "note": "" },
    { "channel": "costco", "tier": "off", "offReason": "terms", "hosts": [], "promoUrl": "https://www.costco.com.tw/", "note": "…" }
  ]
}
```

- `enabled`：總開關。`false` 時資料照常驗證與合併，但建置不輸出任何店家活動的畫面。用 `node scripts/promo-switch.mjs --set=on|off` 改；打開與回復的步驟見 PROMOS_RUNBOOK 第 8 節。
- `imageSources`：`on` 或 `off`。`off` 時合併不輸出任何圖片來源的紀錄。
- `userAgent`：每日流程讀官網時用的用戶端名稱。**這是可以改的設定**，預設不帶網站名稱與網址；不可以偽裝成一般瀏覽器（含 `Chrome/`、`Safari/`、`Firefox/` 這類字樣會被擋下）。
- `fresh`：清單對照日與內容查核日隔幾天要加註、隔幾天整個收起。
- `brands[].tier`：`auto`（每天自動對照）或 `off`（不收錄，`offReason` 必填：`blocked`、`host-closed`、`terms`、`unreadable`）。
- `brands[].hosts`：這個品牌允許請求與引用的主機名稱，完整比對，不接受萬用字元。
- `brands[].promoUrl`：給使用者點的官方活動入口。`listUrls`：清單入口，紀錄的來源不能是它們。
- `brands[].priority`（可以不寫，1 到 5，預設 1）：待辦名額怎麼分的權重。
- `limits` 有三個可以不寫的：`imagesPerItem`（一項最多切幾段圖，預設 8）、`linksPerItem`（同一個暫存資料夾裡一項最多讀幾個內容裡的連結，預設 2）、`heldRetryDays`（同一筆保留隔幾天重讀，預設 3）。
- `initialization`（可以不寫，或 `null`）：`{ "until", "newItemsPerBrand", "newItemsPerRun" }`，到 `until` 那天為止用它當每次處理新公告的上限（最多 30 與 60；`until` 超過今天 14 天不生效）。用法見 PROMOS_RUNBOOK 的「初始化」。
- 環境變數 `PROMO_CONFIG` 可以指到別的檔（測試用）。格式不對時，店家活動整個當成關閉（`PROMOS_STRICT=1` 時失敗）。

### `data/promo-state.json`

```json
{
  "version": 1,
  "paused": false,
  "run": { "date": "2026-12-24", "runs": 1, "requests": 41, "images": 3, "minutes": 9, "brandsOk": 6, "brandsFailed": 0, "backlog": 0, "pruned": 0 },
  "brands": { "starbucks": { "checkedAt": "2026-12-24", "reconciledAt": "2026-12-24", "status": "ok", "failStreak": 0, "recent": "1111111", "listed": 21, "backlog": 0, "review": false, "paused": false } },
  "seen": { "starbucks": { "n5542": { "fp": "9c1f0e2ab7d34410", "dh": "51c0aa37e2b9d604", "first": "2026-12-24", "last": "2026-12-24", "cls": "promo" } } },
  "attest": { "starbucks-20261202-n5542": { "at": "2026-12-24", "kind": "text", "h": "0d5be1c2a94f7e33", "reads": 1 } }
}
```

- 這個檔只由 `scripts/promo-probe.mjs --apply` 寫入；人只改 `paused`（全站或單一品牌的緊急開關）與把 `review` 清掉。剛建立時是空的（`run` 是 `null`，其餘是空物件）。
- `brands.<id>.reconciledAt`：這個品牌最後一次完成清單對照的日期，畫面上的「對照過」就是指它。`status` 是最近一次讀清單的結果（清單讀到了、但當天圖片或請求額度用完而有內容沒讀到時是 `quota`）；`review` 是「大量消失，等人確認」。
- `brands.<id>.vanished`（可以沒有）：已經從官網拿掉、但等人確認過才下架的紀錄 id。由 `--apply --review=<品牌>` 寫入；站主把 `review` 改回 `false` 之後這幾筆仍然不輸出，下一次執行寫上 `withdrawnAt`。整則公告從清單消失的，清單上又看得到時程式會把它拿掉。人不用改它。
- `brands.<id>.partial`（可以沒有）：`vanished` 裡面，公告本身還在清單上、只有這一筆被拿掉的那幾個 id（一則公告拆成多筆，官網只拿掉其中幾筆）。每一個都要同時在 `vanished` 裡。清單上看得到那則公告不代表這一筆還在，所以要當天重讀過、有核對憑據，才會從兩邊一起拿掉、恢復顯示。
- `run.brandImages`（可以沒有）：每個品牌今天用掉幾張圖，跨執行接續算。`brands.<id>.todoAsked`、`todoRead`（可以沒有）：最近一次排了幾個新項目、讀到幾個。
- `seen`：清單上每一則公告的指紋與第一次、最後一次看到的日期；`read`（可以沒有）是最近一次取回內容的日期。
- `attest.<id>`：**核對憑據**。`at` 那天程式確認過這筆的期間字串與引句都在抓回的官方內容裡（`kind` 是 `text`），或讀圖的結果和紀錄一致（`kind` 是 `image`，`reads` 是在不同日子通過的次數，2 以上才算複核過）。`h` 是紀錄的期間欄位與引句的雜湊，另外含畫面上看得到的其他欄位（`title`、`summary`、`items`、`mechanic`、`conditions`、`payLimit`、`needsMembership`、`memberNote`、`timeText`、`howLimit`、`storeScope`、`source.url`、`source.confidence`），紀錄被手改而沒有重新核對時會對不上。`reads` 只由程式加：新的憑據是 1，另一天複核通過才加 1（護欄 G9 會擋下憑空變大的次數）；頁面文字的憑據固定是 1。
- 環境變數 `PROMO_STATE` 可以指到別的檔（測試用）。

### 合併輸出 `data/site/promos.json`

```json
{
  "kind": "promos",
  "builtFor": "2026-12-24",
  "enabled": true,
  "paused": false,
  "fresh": { "agingDays": 2, "hideDays": 4, "contentNoteDays": 14, "contentHideDays": 21 },
  "perBrandPublished": 8,
  "brands": [
    { "channel": "starbucks", "name": "星巴克", "tier": "auto", "state": "ok", "reconciledAt": "2026-12-24", "offReason": null,
      "promoUrl": "https://www.starbucks.com.tw/stores/allevent.jspx", "count": 2, "held": 0, "overflow": 0, "backlog": 0 }
  ],
  "promos": [ { "channelId": "starbucks", "effectiveUntil": "2026-12-28", "confirmed": true, "…": "其餘同活動紀錄，不含 hold、withdrawnAt、supersedes" } ]
}
```

合併時的「今天」是 `BUILD_DATE`（沒設就是台灣日期），寫在 `builtFor`。規則如下（編號和程式裡的註解一致）：

| 編號 | 內容 |
|---|---|
| B1 | 保留中的（`hold` 有值）不輸出，計入品牌的 `held` |
| B2 | 已下架的（`withdrawnAt` 有值），以及狀態檔 `vanished` 列出的，不輸出 |
| B3 | 最後適用日早於今天的不輸出。最後適用日（`effectiveUntil`）：沒有 `weekdays`、`onDates` 時就是 `validUntil`，有的話是期間內最後一個符合的日子；結束日是當天的仍然有效 |
| B4 | `validFrom` 晚於今天加 14 天的不輸出（太早公告的先不列） |
| B5 | 品牌在設定檔不是 `auto`，或品牌、全站的 `paused` 是 `true`：整個品牌不輸出，狀態是 `off` 或 `paused` |
| B6 | 品牌從來沒對照過，或清單對照日距今天達 `fresh.hideDays`（4）天：整個品牌不輸出，狀態是 `stale` |
| B7 | 每個品牌最多 `limits.perBrandPublished`（8）筆。超過時依序保留：當天適用的、下一個適用日較早的、`firstSeenAt` 較新的、id 字母序；其餘計入 `overflow` |
| B8 | 設定檔 `enabled` 是 `false`：輸出 `enabled: false`，`brands` 與 `promos` 照算（供檢查與預覽），建置不輸出任何畫面 |
| B9 | 內容查核日（`source.verifiedAt`）距今天達 `fresh.contentHideDays`（21）天的不輸出 |
| B10 | `imageSources` 是 `off` 時，圖片來源的不輸出 |
| B11 | 狀態檔的 `review` 是 `true`：整個品牌不輸出，狀態是 `review`。狀態檔的 `status` 是 `shrunk` 或 `structure`、而且 `checkedAt` 晚於 `reconciledAt`（今天清單讀起來不對勁）：照常輸出，狀態是 `suspect`，畫面加註 |

- `promos[]` 的每一筆多三個欄位：`channelId`、算好的 `effectiveUntil`、`confirmed`（頁面文字來源一律 `true`；圖片來源要狀態檔有這一筆的圖片憑據（`kind` 是 `image`）、`h` 和紀錄現況相符、而且 `reads` 達 2 才是 `true`；憑據對不上或還沒複核的照常輸出，但 `confirmed` 是 `false`）。不含 `hold`、`withdrawnAt`、`supersedes`。
- `brands[].state` 同時符合好幾種時，取排在前面的：`off`、`paused`、`review`、`stale`、`suspect`、`ok`。只有 `ok` 與 `suspect` 的品牌有輸出的紀錄。
- 狀態是 `suspect` 的品牌另外帶 `checkedAt`：哪一天讀到的清單不對勁，畫面的說明用它（其他狀態不帶）。
- `brands[].count` 是這個品牌輸出的筆數；`held`、`overflow`、`backlog` 讓畫面照實說「另有幾項」。
- 沒有 `promos.config.json`、或沒有任何 `promos-*.json` 時，輸出 `enabled: false`、`brands` 與 `promos` 都是空陣列，其他合併結果不受影響。
- 店家活動的檔、設定檔或狀態檔有問題時：**只印警告，店家活動整個當成關閉，其他資料照常合併**；`PROMOS_STRICT=1` 時改成失敗。問題清單寫在 `merge-report.json` 的 `promos.problems`。`promos-*.json` 的內容不是物件（`null`、陣列、字串），或合併店家活動的過程自己出錯（例如 `BUILD_DATE` 不是日期），也照這一條處理，卡片、帳戶與支付照常寫出來。
- `merge-report.json` 多一節 `promos`：`enabled`、`files`、`published`、`held`、`withdrawn`、`expired`、`early`、`overflow`、`staleContent`、`imageOff`、`unconfirmed`、`brandHidden`、`staleBrands`、`suspectBrands`、`reviewBrands`（後三個是通路 id 的陣列）。`counts` 與 `sources` 不含店家活動。
- `npm run validate` 的第二步（`scripts/validate-site-data.mjs`）會檢查這個檔的形狀，而且**一律和 `builtFor` 比，不讀時鐘**：有紀錄的最後適用日早於 `builtFor`、品牌收起了卻還有紀錄、筆數對不起來，都會回報。同樣是沒設 `PROMOS_STRICT=1` 時只警告。

### 進自動合併前的護欄（`scripts/promo-guard.mjs`）

資料的合併請求會自動合併，所以檢查裡多一道「和主線比」的關卡：`node scripts/promo-guard.mjs --base=<git ref>`（資料合併請求的檢查用 `HEAD^1`，本機用 `origin/main`，也就是 `npm run promos:guard`）。結束碼 0 是通過、1 是擋下；擋下時每一行的開頭是規則編號與品牌，例如 `G2 [starbucks] …`，指不出品牌的寫 `[全站]`。這次的變更沒有動到店家活動的檔時直接通過。

| 編號 | 擋下什麼 |
|---|---|
| G1 | 一次新增太多上架紀錄（以公告計）：單一品牌超過 10 則，或全部品牌合計超過 20 則 |
| G2 | 大量消失：主線上還會繼續的上架紀錄有 4 筆以上的品牌，這次超過一半不再上架；或 2 到 3 筆的品牌全部不再上架。當天或隔天就到期的不計。主線狀態檔的 `vanished` 已經列出、而且主線的 `review` 是 `false`（人已經確認過）的不計 |
| G3 | 已上架的 id 期間被改寬（見上面「id 規則」）；縮短時查核日不是當天。**另外**（規格的表沒有列，這裡多擋）：已上架的 id 改了畫面上看得到的任何欄位（憑據雜湊涵蓋的那些），卻沒有當天重讀（查核日不是當天，或沒有當次的核對憑據），不分改寬或改嚴。同一次變更裡改成下架或保留的不查 |
| G4 | 既有 id 的來源換了主機；新增或改過的紀錄有網址的主機不在白名單內，或品牌不是 `auto` |
| G5 | 合併後的上架總數超過 `limits.totalPublished`（60）。平常 `--out` 會讓新項目的名額不超過剩下的筆數（`probe.json` 的 `limits.room`），`--apply` 也會先列 `total-cap` |
| G6 | 狀態檔有晚於今天的日期；`run.date` 或任何品牌的 `reconciledAt` 比主線的更早 |
| G7 | 既有 id 的查核日倒退、`firstSeenAt` 被改；新 id 的 `firstSeenAt` 不是當天（解除保留時沿用原本的日期除外） |
| G8 | `paused` 和主線不同；`review` 從 `true` 變成 `false`；`review` 不是 `true` 卻新增了 `vanished`；`manual` 保留的紀錄被新增、解除、修改或移除 |
| G9 | 新的、剛解除保留的、或期間欄位、引句、查核日和主線不同的紀錄，狀態檔沒有相符的核對憑據；新的與剛解除保留的紀錄查核日不是當天（保留期間留在狀態檔裡的舊憑據不能沿用）。**複核次數**：圖片憑據的 `reads` 憑空變大——新出現的、或種類、雜湊和主線不同的憑據不是 1；沿用主線的憑據一次加超過 1，或加 1 但不是「當天對著主線上早就有的同一筆紀錄複核」（`at` 是當天、主線那一筆的 `at` 更早、紀錄的查核日是當天）；頁面文字憑據的 `reads` 有變動 |
| G10 | 把 `withdrawnAt` 改回 `null`，但清單上當天沒看到這一項、沒有當天重讀、或沒有憑據；把 id 從 `vanished` 拿掉而清單上當天沒看到；同時列在 `partial` 的，要當天重讀過、有憑據才能拿掉，也不能只從 `partial` 拿掉 |
| G11 | 有 `supersedes` 的新紀錄，被取代的那一筆不在主線上、不是同一則公告，或沒有在這次變更裡下架 |
| G12 | 變更含店家活動的檔時，整個合併請求動了 `data/catalog/promos-*.json` 與 `data/promo-state.json` 以外的檔；或紀錄被直接刪掉（只有保留中的、或過期滿 `limits.pruneAfterDays` 天的可以移除） |

- 護欄裡的「當天」指合併請求狀態檔的 `run.date`，不讀時鐘（只有 G6 的「晚於今天」讀時鐘）。
- 設定檔讀的是主線那一版，合併請求不能靠改設定放寬自己的上限。
- `G0` 表示護欄自己無法完成檢查（找不到比較基準、檔案不是合法的 JSON、品牌檔的內容不是物件、狀態檔沒有 `run.date`），一樣算擋下。
- 本機執行時，還沒提交的變更也算在內；`data/site/` 底下還沒提交的檔是合併腳本剛產生的輸出，不算。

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
