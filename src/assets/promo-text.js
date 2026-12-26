// 省錢羅盤｜店家活動的固定文案（建置腳本與瀏覽器共用，沒有任何相依）
//
// 規矩（tests/promo-core.test.mjs 會逐字串檢查）：
// 1. 只陳述日期與事實，不催促：不寫「今天適用」「都適用」，日期落在期間內不代表這個人、這家門市、這個時間用得到。
// 2. 不寫具體日期，也不寫「某品牌某一天有沒有活動」這種會過期的句子；日期一律由資料帶入。
// 3. 會變的數字（每個品牌最多列幾項、幾天加註、幾天收起）用 {名稱} 留空，由 fill() 帶入設定值，不寫死。
// 4. 「不限付款方式」只出現在首頁活動清單的說明（那份清單保證沒有限定付款方式的卡片）。
// 鍵是凍結的介面；要增減先和用到它的程式一起改。字串裡的 {名稱} 列在各段的註解。

export const PROMO_TEXT = {
  // 主選單與頁面標題
  nav: '店家活動',

  // 活動類型（鍵是紀錄的 mechanic）
  mechanic: {
    bogo: '買一送一',
    'nth-discount': '第二件優惠',
    'price-off': '折扣或特價',
    bundle: '組合價',
    gift: '贈品',
    'add-on': '加價購',
    'member-day': '會員日',
  },

  // 五種狀態用語（鍵是 promoStatus() 的回傳值）。{day}：dayShort 的結果。時段的文字緊接在狀態後面（.p-time），這裡不重複印
  status: {
    today: '今天在期間內',
    'today-timed': '今天有時段限制',
    offday: '今天不在適用日，下次 {day}',
    upcoming: '{day}開始',
    ended: '',
  },

  // 日期的寫法。{y}{m}{d}：年月日（不補零）；{w}：weekdayNames 的一個字
  date: {
    weekdayNames: ['一', '二', '三', '四', '五', '六', '日'],
    dayLong: '{y}/{m}/{d}（{w}）',
    dayShort: '{m}/{d}（{w}）',
    plain: '{y}/{m}/{d}',
    monthDay: '{m}/{d}',
    weekName: '週{w}',
    join: '、',
  },

  // 活動卡片（規格 6.1）
  card: {
    // .p-what：{items} 是品項以頓號相接。資料最多記 6 項，也沒有欄位記官方總共幾項，分不出有沒有列全，
    // 所以兩項以上一律註明；只記一項的，依資料規格就是官方只有這一項（docs/DATA_SCHEMA.md 的 items）
    itemsSome: '品項（不一定列全）：{items}',
    itemOnly: '品項：{items}',
    // .p-when：{from}、{until}、{day} 是 dayLong 或 dayShort 的結果
    whenRange: '{from}到 {until}',
    whenSingle: '{day}當天',
    whenFromOnly: '{from}起，官方沒有寫結束日',
    whenUntilOnly: '到 {until}為止，官方沒有寫開始日',
    // {days}：「週一、週二」；{dates}：逐一列出的日期
    whenWeekdays: '，期間內每{days}',
    whenDates: '，只有這幾天：{dates}',
    whenLastDay: '。最後一個適用日是 {day}',
    noteYearInferred: '官方沒寫年份，依公告日期判定',
    noteMonthOnly: '官方只寫到月份',
    noteAlt: '官方兩處寫的期間不一致，這裡取兩邊都涵蓋的日子',
    // .p-member
    memberOpen: '官方寫明不限會員',
    memberUnstated: '官方沒有寫是否限會員',
    // .p-stores
    storesAll: '官方寫全門市適用',
    storesUnstated: '適用門市：官方沒有寫哪些門市不適用',
    storesList: '官方門市名單',
    // 收合列（<summary>）：{n} 是實際的條件數，產物檢查會核對
    more: '條件 {n} 項・官方來源',
    moreNone: '看內容與官方來源',
    // .p-due（收合時的到期日，只有絕對日期）。{day}：dayShort 或 dayLong 的結果；{days}：「週一、週二」
    dueUntil: '到 {day}',
    dueSingle: '{day}當天',
    dueOngoing: '官方沒寫結束日',
    dueWeekdays: '每{days}，',
    dueDates: '只有指定日期，最後 {day}',
    dueNoted: '（日期有註記）',
    // 收錄時還沒開始的活動：瀏覽器端填上狀態之後就收起來
    dueFrom: '{day}起',
    // .p-limit（收合時的限制）。{who}：會員名稱
    limitMember: '限{who}',
    limitStores: '有門市限制',
    limitNone: '官方沒有寫會員與門市限制',
    limitJoin: '；',
    sep: '・',
    // .p-src：{brand} 是通路名；{date} 是 plain 的結果
    sourcePage: '官方來源：{brand}官方活動頁',
    sourcePdf: '官方來源：{brand}官方文件（PDF）',
    checked: '內容查核 {date}',
    // .p-conf
    confImage: '依官方活動圖整理，數字以圖為準',
    confUnconfirmed: '本站只讀過一次，還沒複核',
    // .p-tag：收合時看得到的可信度短標，和展開後 .p-conf 的句子一一對應
    tagImage: '依活動圖',
    tagUnconfirmed: '未複核',
    tagPartial: '部分待複核',
    tagLow: '待確認',
    // .p-note（瀏覽器端依內容查核日距加上）
    contentNote: '內容最後查核於 {date}，之後沒有再重讀。',
  },

  // 品牌區塊的說明。{brand}：通路名；{date}：plain 的結果；{day}：monthDay 的結果；{n}：筆數；{perBrand}：每個品牌最多列幾項
  brand: {
    heading: '{brand}的店家活動',
    reconciled: '{n} 項・{day} 對照過官網。',
    reconciledOnly: '{day} 對照過官網。',
    empty: '{day} 對照過官網，沒有符合收錄條件的活動。',
    // 沒列出來的：「另有」加上下面幾項，以頓號相接
    more: '另有 {items}。',
    held: '{n} 項讀不準沒列',
    overflow: '{n} 項沒有列出（每個品牌最多列 {perBrand} 項）',
    backlog: '{n} 則新公告還沒整理',
    cardsLink: '在這家店刷哪張卡',
    // 通路清單的磁磚上，有列出活動的品牌加這一行小字
    tile: '有店家活動',
    officialLink: '{brand}官方活動入口',
    // 沒有執行瀏覽器端程式時仍然看得見的說明（data-p-nojs）
    nojs: '這份清單產生於 {date}，已結束的活動可能還在，請看每一筆的日期。',
    // 預先輸出、帶 hidden 的三段說明，以及其他品牌狀態
    aging: '這些活動最後一次對照官網清單是 {date}，之後沒能再確認。出門前請先點官方來源。',
    stale: '{brand}的活動自 {date} 之後沒能對照官網，先收起來。',
    staleNever: '{brand}的活動還沒有對照過官網，先不列。',
    suspect: '{date} 讀到的{brand}官網活動清單和前一次差很多，本站還沒確認。出門前請先點官方來源。',
    review: '本站正在確認{brand}官網的活動清單，先收起來。',
    paused: '站方暫時收起{brand}的店家活動。',
    // 不收錄的品牌。{reason}：offReason 的一項
    off: '{reason}，本站沒有收錄。',
    // 通路頁（品牌頁）。pageTitle：H1；docTitle：網頁標題；docLead：接在網頁說明最前面；
    // jumpPromos、jumpCards：H1 下面兩顆頁內連結（項數由瀏覽器端填）；caveat：接在對照日後面；channelNote：卡片後面
    pageTitle: '{brand}：店家活動與刷卡回饋',
    docTitle: '{brand}的店家活動與刷卡回饋',
    docLead: '{brand}自己辦的門市活動與期限，',
    jumpPromos: '店家活動',
    jumpCount: '{n} 項',
    jumpCards: '刷哪張卡',
    caveat: '以官方公告與門市現場為準。沒標出限制，不代表沒有限制。',
    channelNote: '能不能和刷卡回饋一起用，本站沒有逐一核對，請看各筆條件。',
    // 沒有收錄的品牌：品牌頁 H1 下面與首頁查詢結果的那一行
    offLine: '本站沒有收錄{brand}的活動，不代表沒有活動。',
  },

  // 不收錄的原因（鍵是設定檔的 offReason）
  offReason: {
    blocked: '官網的防護擋下自動讀取',
    'host-closed': '活動內容放在本站更新環境連不到的網域',
    terms: '官方使用條款明文禁止自動化蒐集',
    unreadable: '活動內容只印在圖上，本站目前讀不準',
  },

  // 沒有收錄的品牌（#p-off）：一段直接顯示，依原因分行（鍵同 offReason）。{n}：品牌數
  offList: {
    title: '這 {n} 個品牌請直接看官網',
    lead: '本站沒有收錄，不代表沒有活動。',
    linkRest: '官方活動入口',
    reason: {
      blocked: '官網擋下自動讀取',
      'host-closed': '本站連不到活動頁',
      terms: '官方條款禁止自動蒐集',
      unreadable: '活動只印在圖上，本站讀不準',
    },
  },

  // 店家活動頁（規格 6.2）
  page: {
    title: '店家活動',
    description: '品牌自己辦的門市活動：買一送一、組合價、折扣與贈品，依品牌列出期限、條件與官方來源。本站自己讀官網後整理，和這些品牌沒有合作或贊助關係。',
    // 頁首的提醒（通路頁那一段也用）
    caveat: '以官方公告與門市現場為準。沒標出限制，不代表沒有限制，請點開看條件。',
    // 頁底收合區「收錄範圍與整理方式」最前面的幾段
    aboutTitle: '收錄範圍與整理方式',
    intro: '本站自己讀官網後整理，和這些品牌沒有合作或贊助關係。',
    scope: '這裡列的是品牌自己辦的門市活動。多數和你用哪張卡、哪種支付無關；限定付款方式的，會在那一筆的標題下面標出來。',
    caveatFull: '活動內容以品牌官方公告與門市現場為準；商品可能提前售完，個別門市可能沒有參加。',
    asof: '本站設計為每天對照這些品牌官網的活動清單。排程沒有執行或讀不到官網時不會更新；實際對照到哪一天，寫在每個品牌名稱下方。',
    // 篩選。filterTodayRest 只給螢幕閱讀器唸（「今天」後面補上「在期間內」，不讓人以為是「現在可用」）
    filterLabel: '顯示範圍',
    filterAll: '全部',
    filterToday: '今天',
    filterTodayRest: '在期間內',
    filterBogo: '買一送一',
    filterSoon: '快結束',
    // 狀態列。{n}：看得見的項數；{days}：快結束算幾天內
    order: '同一家裡，先列當天適用、比較快結束的。',
    statusAll: '顯示 {n} 項',
    statusToday: '顯示 {n} 項，日期在期間內；時段與條件請看各筆。',
    statusBogo: '顯示 {n} 項。說明有提到買一送一就會列入，有些只限部分品項。',
    statusSoon: '顯示 {n} 項，最後適用日在 {days} 天內。',
    statusNone: '本站收錄的活動裡，沒有符合的項目。',
    // 有品牌收著沒列時不能說「沒有符合的」就結束：原因寫在各品牌下面
    statusNoneWithheld: '目前列出的活動裡沒有符合的；有品牌先收起來，原因寫在下面。',
    showAll: '看全部',
    // 篩選時品牌標題下的項數，接在「 項・{day} 對照過官網」前面。{n}：符合的；{all}：這個品牌列出的全部
    countFiltered: '符合 {n} 項，共 {all}',
    // 品牌跳轉列
    jumpLabel: '跳到品牌',
    jumpOff: '沒收錄',
    jumpPending: '待對照',
    jumpReview: '確認中',
    jumpPaused: '暫停',
    allEmpty: '目前沒有收錄到期限內的店家活動。',
  },

  // 收錄範圍表（#promo-coverage）。{perBrand}：每個品牌最多列幾項
  coverage: {
    title: '收錄範圍',
    columns: ['品牌', '收錄方式', '最後對照', '目前項數', '官方活動入口'],
    auto: '設計為每天對照官網的活動清單',
    never: '還沒有對照過',
    // 不收錄的品牌在「收錄方式」欄寫的話。{reason}：offReason 的一項
    off: '{reason}，本站沒有收錄',
    scope: '沒有列在這裡的品牌，本站還沒有研究。沒收錄不代表沒有活動。每個品牌最多列 {perBrand} 項。',
    noEndorsement: '列在這裡只表示本站讀得到它公開的官網，不代表品牌同意或和本站有任何合作。',
  },

  // 怎麼整理的、沒有收什麼（#promo-method）。
  // {rereadDays}：清單沒變的內容幾天重新確認一次；{noteDays}、{hideDays}：內容查核幾天加註、幾天不列；
  // {total}：地圖上的通路數；{auto}：自動讀取的品牌數
  method: {
    title: '怎麼整理的、沒有收什麼',
    // 做法
    how: [
      '程式每天讀已收錄品牌官網上公開的活動清單，只處理有變動的項目；每一筆的期間都逐字對照官方寫的日期，對不起來的先不列。',
      '內容只印在活動圖上的，由程式把圖切成小段後讀兩次，兩次讀到的日期與價格一致才收，並標明「依官方活動圖整理」；隔天再複核一次，複核前不會出現在首頁與附近的實體通路清單。',
      '每一筆都用本站自己的話改寫，不轉貼官方的文字與圖片，並連回官方頁面。',
    ],
    // 沒有收的
    skipped: [
      '只在 App、LINE、社群公告的活動，本站讀不到；要登入才看得到的內容也不收。',
      '要累積才能兌換的集點卡、印花、寄杯與點數兌換不收；沒有寫期間或起始日的活動不收。',
      '只有單一門市或單一商圈的活動不收；只在網購或外送平台才有的活動不收。',
      '整本 DM 與商品清單不逐項收錄，只收成一筆並連到官方頁面。',
      '本站不計算省多少，也不把店家活動併進刷卡回饋的排行。',
    ],
    // 已知限制
    limits: [
      '「每天」是指每天對照官網的活動清單（標題、日期字串、連結與圖檔網址有沒有變）。清單沒變的活動，內容設計為大約每 {rereadDays} 天重新確認一次；官方如果只改內頁的文字而清單上看不出來，本站要到下一次重新確認才會發現。滿 {noteDays} 天沒有重新確認的會加註，滿 {hideDays} 天的不列。',
      '設計為一天對照一次（上午），沒有完成時下午再補一次。下午才公告的活動多半隔天才會出現；當天公告、當天結束的活動可能來不及收。',
      '地圖上的 {total} 個通路裡，目前只有 {auto} 個品牌能自動讀取。能不能讀取決於品牌官網的防護設定，任何一家調整都可能讓品牌數再變少；本站不會為了多收而繞過防護。',
      '沒列不代表沒有活動。本站也不知道個別門市有沒有參加、有沒有貨。',
    ],
  },

  // 首頁。{day}：dayShort 的結果；{n}：項數；{brands}：品牌數；{what}：withPay、withUnconfirmed 的一項或兩項
  home: {
    metaTitle: '店家活動與刷卡回饋，出門前先查',
    h1: '今天有哪些店家活動',
    // H1 下一行：靜態頁先印 note，瀏覽器端載到資料後換成當天的項數
    note: '品牌自己辦的門市活動。以官方公告與門市現場為準。',
    today: '{day}：{brands} 個品牌有 {n} 項活動在期間內。',
    todayWith: '{day}：{brands} 個品牌有 {n} 項活動在期間內，含{what}的。',
    todayNone: '{day}：本站收錄的活動裡，沒有日期在期間內的。',
    // 一項都沒有、但有品牌是收著沒列（太久沒對照、確認中、暫停）：不能說成沒有活動
    todayWithheld: '{day}：有品牌的活動先不列在這裡，不代表沒有活動。點品牌看原因與官網。',
    // 接在有項數的那一行後面：算進去的品牌裡，有的已經兩三天沒能再對照官網
    todayAging: '有品牌這幾天沒能再對照官網。',
    withPay: '限卡',
    withUnconfirmed: '未複核',
    withJoin: '與',
    // 品牌格。項數只算今天在期間內的，所以一律寫「今天」（品牌頁與店家活動頁寫的是全部項數）
    brandsLabel: '有活動的品牌',
    tile: '今天 {n} 項',
    tileUnconfirmed: '今天 {n}・未複核',
    tilePartly: '今天 {n}・含未複核',
    tileNone: '今天 0 項',
    title: '今天在期間內的活動',
    empty: '今天沒有可以列在這裡的活動：這裡只列最近對照過官網、已複核、沒有限定付款方式的，其他請看全部。',
    lead: '先列已複核、不限付款方式的活動，每家最多 2 項。能不能用，請點開看條件。',
    all: '看全部店家活動',
    allCount: '看全部 {n} 項店家活動',
  },

  // 首頁查詢器選了一家店之後，排行上面的那一段。{n}：列得出來的項數；{m}：其中今天在期間內的
  finder: {
    title: '店家活動',
    count: '列出 {n} 項，{m} 項今天在期間內',
    unconfirmed: '，本站還沒複核',
    all: '看{brand}全部活動',
    // 搜尋框的建議清單：活動類型（鍵同店家活動頁的篩選）與品牌後面的項數。
    // {n}：和店家活動頁按下那顆篩選鈕看到的一樣多；{days}：快結束算幾天內；{tile}：home.tile 那三種寫法之一
    suggest: { today: '今天在期間內', bogo: '買一送一', soon: '快結束（{days} 天內）' },
    suggestCount: '{n} 項活動',
    // 件數算進了哪些有限制或還沒確認的（{what}：home.withPay、home.withUnconfirmed、suggestSuspect 的一到三項），接在件數後面
    suggestWith: '・含{what}',
    suggestSuspect: '確認中',
    suggestBrand: '活動{tile}',
  },

  // 附近的實體通路清單（規格 6.5）。{n}、{m}：件數；{brand}：通路名；{date}：plain 的結果；{reason}：offReason 的一項
  nearby: {
    // 清單上方的切換與它下面那一行。{n}：列得出活動的店數；{k}：活動收著沒列的店數
    only: '只看有活動的（{n} 家）',
    onlyNote: '只列本站有收錄活動的 {n} 家，其他家不一定沒有；地圖與上面的數字仍是全部。',
    onlyNone: '這個範圍沒有列得出活動的店，先列全部。',
    onlyHeld: '另有 {k} 家的活動待對照、確認中或暫停，不代表沒有活動。',
    onlySaid: '清單只列有活動的 {n} 家。',
    // 地圖上方那一行結果的後半，與地圖下方小卡的按鈕（小卡上的那一家沒有列得出的活動時才有）。{brand}：最近一家有活動的店
    found: '，其中 {n} 家有收錄活動',
    pickOnly: '只看有活動的 {n} 家，最近的是{brand}',
    allSaid: '清單列出全部通路。',
    // 收合列第一行。{title}：一筆活動的標題，優先挑沒有限定付款方式的；只挑得到限定的就標出來
    line: '活動 {n} 項｜{title}',
    lineMore: '活動 {n} 項｜{title}等',
    titlePay: '{title}（限特定卡或支付）',
    // 收合列第二行。{m}：今天在期間內的項數；{what}：limitTimed、limitPay、limitMember 的一到三項；{k}：其中的項數
    today: '今天 {m} 項在期間內',
    todayWith: '今天 {m} 項在期間內，含 {what}',
    todayNone: '今天沒有日期符合的，展開看期限',
    // 列得出來的今天都沒有、但沒列出來的（未複核等）今天在期間內：不能講成整個品牌今天都沒有。restLive 接在 restUnconfirmed、restOld 後面
    todayNoneListed: '已複核的今天沒有日期符合的，展開看期限',
    todayNoneFresh: '這裡列得出來的今天沒有日期符合的，展開看期限',
    restLive: '，其中 {k} 項今天在期間內',
    limitTimed: '{k} 項有時段限制',
    limitPay: '{k} 項限特定卡或支付',
    limitMember: '{k} 項限會員',
    restUnconfirmed: '；另有 {k} 項未複核',
    restOld: '；另有 {k} 項未複核或太久沒重新確認',
    // 活動收著沒列的品牌：不能空著，會被看成沒有活動
    held: '活動{state}，不代表沒有活動。展開看說明。',
    // 展開區最前面固定的一句
    lead: '這一家有沒有參加、還有沒有貨，請問門市。',
    all: '看{brand}全部 {n} 項活動',
    pageLink: '看店家活動頁',
    loadFailed: '店家活動資料沒有載入成功。',
    // 活動全部還沒複核、或太久沒重新確認的品牌：清單不列內容，但照實說有幾項、去哪裡看
    lineUnconfirmed: '活動 {n} 項（未複核）',
    lineOld: '活動 {n} 項（未複核或太久沒重新確認）',
    noneUnconfirmed: '{brand}有 {n} 項活動，本站只讀過一次、還沒複核，先不列在這裡。',
    noneOld: '{brand}有 {n} 項活動，內容還沒複核或太久沒重新確認，先不列在這裡。',
    none: '{date} 對照過{brand}官網的活動清單，這裡沒有可列的活動。',
    noneUnread: '{date} 對照過{brand}官網的活動清單，有公告本站還沒整理或讀不準，先不列在這裡，請看官方活動入口。',
    aging: '{brand}的店家活動自 {date} 之後還沒能再對照官網，這裡先不列。',
    suspect: '最近一次讀到的{brand}官網活動清單和前一次差很多，本站還沒確認，這裡先不列。',
    off: '本站沒有收錄{brand}的店家活動（{reason}）。沒收錄不代表沒有活動。',
  },

  // 關於頁（規格 6.6）。{rereadDays}、{noteDays}、{hideDays} 同 method
  about: {
    lead: '店家活動：',
    body: '本站設計為每天對照已收錄品牌官網的活動清單（上午一次；沒有完成時下午再補一次），並在半夜依日期重新產生一次。清單上沒有變動的活動，內容設計為大約每 {rereadDays} 天重新確認一次；滿 {noteDays} 天沒有重新確認的會加註，滿 {hideDays} 天的不列。排程沒有執行或讀不到官網時不會更新，各品牌實際對照到哪一天、每一筆內容最後查核的日期，都寫在店家活動頁。',
  },
};

/**
 * 把字串裡的 {名稱} 換成 vars 的值。少給任何一個就丟出錯誤：
 * 寧可讓這一段不顯示（頁面上「程式沒有執行」的說明會留著），也不要把沒填的空格印給使用者看。
 */
export function fill(template, vars = {}) {
  return String(template).replace(/\{([A-Za-z]+)\}/g, (_, k) => {
    if (vars[k] === undefined || vars[k] === null) throw new Error(`店家活動文案少了「${k}」`);
    return String(vars[k]);
  });
}

/**
 * 日期的固定寫法：預設是「M/D（週X）」，long 是 true 時帶年份「YYYY/M/D（週X）」，plain 是 true 時是「YYYY/M/D」，short 是 true 時是「M/D」。
 * 不是合法日期時回傳空字串。
 */
export function promoDay(date, { long = false, plain = false, short = false } = {}) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date))) return '';
  const [y, m, d] = date.split('-').map(Number);
  const w = PROMO_TEXT.date.weekdayNames[(new Date(Date.parse(date)).getUTCDay() + 6) % 7];
  return fill(short ? PROMO_TEXT.date.monthDay : plain ? PROMO_TEXT.date.plain : long ? PROMO_TEXT.date.dayLong : PROMO_TEXT.date.dayShort, { y, m, d, w });
}

/** 攤平成 [路徑, 字串] 的清單（測試與產物檢查逐一檢查每個字串用）。 */
export function promoTextEntries(node = PROMO_TEXT, path = 'PROMO_TEXT') {
  if (typeof node === 'string') return [[path, node]];
  if (Array.isArray(node)) return node.flatMap((v, i) => promoTextEntries(v, `${path}[${i}]`));
  return Object.entries(node).flatMap(([k, v]) => promoTextEntries(v, `${path}.${k}`));
}
