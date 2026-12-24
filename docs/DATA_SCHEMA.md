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
