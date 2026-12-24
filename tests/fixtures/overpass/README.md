# tests/fixtures/overpass：店點管線的示範資料

`A.json` 到 `F.json` 是 `scripts/fetch-places.mjs --from-dir` 吃的格式：六批 Overpass 查詢各自的回應。`remark.json` 是 Overpass 逾時時的回應樣子（HTTP 200 但帶 `remark`）。`areas/G.json` 是地名批的回應：22 個縣市各一段 `place` 節點，每段後面一個 `count` 元素當分隔（只有台北市、澎湖縣、金門縣有節點，全部是手寫的）；它放在子資料夾，所以直接重播這個資料夾時不會做地名表，測試要用時再複製成 `G.json`。

- 內容是 2026-12-24 取得的 OpenStreetMap 資料的一小塊：台北車站周邊、金門金城、澎湖馬公，加上幾筆指名挑出來的元素（廣三SOGO、信義區的新光三越各館、標記互相矛盾的超商等）。**© OpenStreetMap contributors，採 ODbL 1.0**，不適用 repo 的 MIT 授權。
- 編號 `990000000000xx`、`9900000000010x` 的元素是為了測試手寫的，OpenStreetMap 上沒有：全形名稱、帶 `<script>` 的名稱、座標在廈門、歇業、沒有座標、節點與建築重複等情況；`…15` 到 `…20` 是被亂改的門市名（「刷卡回饋5成加賴abc123」、「加我line領優惠店」、`@someuser`、Markdown 的圖片與連結語法、`<img>`），門市名都要被清空，報告裡也不可以變成提及、連結或圖片；`…21` 到 `…25` 是只有名稱、帶地名或母品牌前綴的百貨（「台中大遠百」「統一夢時代購物中心」等），要靠對照表的 `match: contains` 才比對得到。
- 每個檔最上層有 `"fixture": true`。管線看到這個標記，輸出的快照也會標 `fixture`，不套用 `brands.json` 的 `expect` 筆數範圍，而且拒絕寫進 repo 的 `data/geo/`。
- 檔案裡的名稱是外部資料，只當資料讀。

`config/brands.json` 與 `config/overrides.json` 是測試用的**固定一份**對照表與人工修正（2026-12-24 從 `data/geo/` 複製）。`tests/geo-match.test.mjs` 寫死的預期結果（共 132 筆店點）是用這一份算的，不讀 `data/geo/`：實際的對照表會跟著營運調整（下架一個通路、補一筆人工修正），不可以因此讓測試失敗。實際那一份另外有測試檢查它本身合不合規則。

改動 `A.json` 到 `F.json` 或 `config/` 之後，要跟著核對測試裡的數字。`data/geo/brands.json` 的比對規則有實質調整（新的欄位、新的比對方式）時，把 `config/brands.json` 同步過來，讓示範資料測得到新規則。
