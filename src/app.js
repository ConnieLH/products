(() => {
  "use strict";

  const SITE_META = window.SITE_META || {};
  const products = Array.isArray(window.PRODUCTS) ? window.PRODUCTS : [];
  const PAGE_SIZE = 40;

  // ── 文本转义与归一化 ───────────────────────────────────────────────────────
  const e = (value) => {
    if (value === null || value === undefined) return "未见明确披露";
    const s = String(value);
    if (!s.trim()) return "未见明确披露";
    return s
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#039;");
  };
  const escRaw = (value) => String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");

  const normalize = (value) =>
    String(value ?? "").normalize("NFKC").toLowerCase().replace(/[\s·•（）()\-—_、,，.。/\\]+/g, "");

  function hasYield(id) {
    return !!(window.YieldModule && window.YieldModule.has(id));
  }

  function idNum(id) {
    const m = /^[A-Za-z]+(\d+)$/.exec(String(id || ""));
    return m ? Number(m[1]) : Number.MAX_SAFE_INTEGER;
  }

  function parseDateMs(s) {
    if (!s) return 0;
    const t = Date.parse(String(s).slice(0, 10) + "T00:00:00+08:00");
    return Number.isNaN(t) ? 0 : t;
  }

  const latestRefMs = (() => {
    const cands = [
      parseDateMs(SITE_META.lastSyncAt),
      parseDateMs(SITE_META.latestDisclosureDate),
    ];
    products.forEach(p => {
      cands.push(parseDateMs(p.disclosureDate), parseDateMs(p.updatedAt));
    });
    return Math.max(...cands, Date.now());
  })();

  function isWithinDays(dateStr, days) {
    const t = parseDateMs(dateStr);
    if (!t) return false;
    const diff = (latestRefMs - t) / 86400000;
    return diff >= -1 && diff <= days;
  }

  // ── 轻量拼音首字母（零依赖，覆盖常用汉字与保险多音字） ────────────────────
  const PY_LETTERS = "abcdefghjklmnopqrstwxyz";
  const PY_BOUNDS = "阿八嚓哒妸发旮哈讥咔垃妈拿噢妑七然撒塌挖昔压匝".split("");
  const PY_POLY = {
    重: "z", 长: "c", 行: "x", 乐: "l", 参: "c", 还: "h", 率: "l",
    差: "c", 调: "t", 降: "j", 藏: "z", 盛: "s", 朝: "c", 传: "c",
    给: "g", 缴: "j", 交: "j", 蓄: "x", 折: "z", 数: "s", 创: "c",
    累: "l", 陆: "l", 佰: "b", 仟: "q", 拾: "s", 鑫: "x", 玺: "x",
    臻: "z", 颐: "y", 禧: "x", 悦: "y", 盈: "y", 瑞: "r", 晖: "h",
    睿: "r", 曜: "y", 晟: "s", 祺: "q", 懿: "y", 鸿: "h", 佑: "y",
    芯: "x", 隽: "j", 锦: "j", 馨: "x", 玖: "j", 壹: "y", 沐: "m",
    橙: "c", 璟: "j", 宸: "c", 昱: "y", 瀚: "h", 玥: "y", 煦: "x",
    熙: "x", 烨: "y", 麟: "l", 麒: "q", 萱: "x", 薇: "w", 榕: "r",
    璀: "c", 璨: "c", 熠: "y", 茗: "m", 萃: "c", 昊: "h", 岚: "l",
  };
  let zhCompare = null;
  try {
    zhCompare = new Intl.Collator("zh-u-co-pinyin").compare;
  } catch (err) {
    zhCompare = (a, b) => a.localeCompare(b, "zh-CN");
  }

  function pinyinInitials(str) {
    let out = "";
    const s = String(str || "").normalize("NFKC");
    for (const ch of s) {
      if (/[a-zA-Z0-9]/.test(ch)) {
        out += ch.toLowerCase();
        continue;
      }
      if (!/[\u4e00-\u9fff]/.test(ch)) continue;
      if (PY_POLY[ch]) {
        out += PY_POLY[ch];
        continue;
      }
      let letter = "";
      for (let i = PY_BOUNDS.length - 1; i >= 0; i -= 1) {
        if (zhCompare(ch, PY_BOUNDS[i]) >= 0) {
          letter = PY_LETTERS[i];
          break;
        }
      }
      if (letter) out += letter;
    }
    return out;
  }

  // ── 同义词表 ───────────────────────────────────────────────────────────────
  const SYNONYMS = {
    重疾: ["重疾", "重大疾病"],
    重疾险: ["重疾", "重大疾病"],
    重大疾病: ["重大疾病", "重疾"],
    定寿: ["定期寿", "定期寿险"],
    定期寿险: ["定期寿", "定期寿险"],
    增额寿: ["增额终身寿"],
    增额: ["增额终身寿", "增额"],
    终身寿: ["终身寿", "增额终身寿", "杠杆终身寿"],
    养老: ["养老", "养老年金"],
    养老年金: ["养老年金", "养老"],
    两全险: ["两全"],
    医疗险: ["医疗", "医疗保险"],
    百万医疗: ["百万医疗", "医疗"],
    意外险: ["意外", "意外伤害"],
    护理险: ["护理", "护理保险"],
    防癌: ["防癌", "恶性肿瘤"],
    防癌险: ["防癌", "恶性肿瘤"],
    万能险: ["万能"],
    分红险: ["分红"],
    投连险: ["投连", "投资连结"],
    趸交: ["趸交", "一次性交清"],
    退保: ["退保", "现金价值"],
    现价: ["现金价值", "现价"],
  };

  function expandTerm(term) {
    const list = SYNONYMS[term];
    return list ? list.map(normalize) : [term];
  }

  // ── 动态公司与筛选定义（未来新增其他上市寿险子公司自动出现） ───────────────
  const companyCounts = new Map();
  const mainCounts = new Map();
  const subCounts = new Map();
  const bucketCounts = new Map();
  products.forEach(p => {
    const c = p.company || "阳光人寿";
    companyCounts.set(c, (companyCounts.get(c) || 0) + 1);
    if (p.mainCategory) mainCounts.set(p.mainCategory, (mainCounts.get(p.mainCategory) || 0) + 1);
    if (p.subcategory) subCounts.set(p.subcategory, (subCounts.get(p.subcategory) || 0) + 1);
    const bs = p.basicInfo?.periodBuckets || [];
    if (!bs.length) bucketCounts.set("未明确", (bucketCounts.get("未明确") || 0) + 1);
    else bs.forEach(b => bucketCounts.set(b, (bucketCounts.get(b) || 0) + 1));
  });

  const companyList = [...companyCounts.keys()].sort((a, b) => {
    if (a === "阳光人寿") return -1;
    if (b === "阳光人寿") return 1;
    return (companyCounts.get(b) - companyCounts.get(a)) || zhCompare(a, b);
  });
  const hasMultiCompany = companyList.length > 1;

  function buildDynamicOptions(orderedCore, countsMap, labelMap, keepAllCore) {
    const seen = new Set();
    const out = [];
    orderedCore.forEach(v => {
      if (keepAllCore.has(v) || (countsMap.get(v) || 0) > 0) {
        out.push([v, labelMap[v] || v]);
        seen.add(v);
      }
    });
    [...countsMap.keys()].sort(zhCompare).forEach(v => {
      if (!seen.has(v)) out.push([v, labelMap[v] || v]);
    });
    return out;
  }

  const FILTER_DEFS = [
    {
      key: "company", param: "company", label: "所属公司", placeholder: "全部",
      options: companyList.length ? companyList.map(c => [c, c]) : [["阳光人寿", "阳光人寿"]],
      get: p => [p.company || "阳光人寿"],
    },
    {
      key: "mainCategory", param: "attr", label: "产品属性", placeholder: "全部",
      options: buildDynamicOptions(
        ["分红", "传统固收", "万能", "投连", "保障型"],
        mainCounts,
        {},
        new Set(["分红", "传统固收", "万能", "保障型"])
      ),
      get: p => (p.mainCategory ? [p.mainCategory] : []),
    },
    {
      key: "subcategory", param: "sub", label: "产品分类", placeholder: "全部",
      options: buildDynamicOptions(
        ["增额终身寿", "杠杆终身寿", "终身寿", "定期寿", "两全", "年金", "健康", "意外伤害", "其他"],
        subCounts,
        {},
        new Set(["增额终身寿", "杠杆终身寿", "定期寿", "两全", "年金", "健康", "意外伤害"])
      ),
      get: p => (p.subcategory ? [p.subcategory] : []),
    },
    {
      key: "status", param: "status", label: "产品状态", placeholder: "全部",
      options: [["在售", "在售"], ["停售", "停售"]],
      default: ["在售"],
      get: p => (p.status ? [p.status] : []),
    },
    {
      key: "period", param: "period", label: "保险期间类型", placeholder: "全部",
      options: [["终身", "终身"], ["固定年限", "固定年限"], ["至指定年龄", "至指定年龄"], ["其他", "其他 / 未明确"]],
      get: p => p.basicInfo?.insurancePeriodTypes || [],
      emptyValue: "其他",
    },
    {
      key: "bucket", param: "bucket", label: "保险期间长度", placeholder: "全部",
      options: buildDynamicOptions(
        ["短期", "中期", "长期", "终身", "未明确"],
        bucketCounts,
        { 短期: "短期（≤5年）", 中期: "中期（6–20年）", 长期: "长期（>20年）", 终身: "终身", 未明确: "其他 / 未明确" },
        new Set(["短期", "中期", "长期", "未明确"])
      ),
      get: p => p.basicInfo?.periodBuckets || [],
      emptyValue: "未明确",
    },
    {
      key: "payment", param: "pay", label: "缴费方式", placeholder: "全部",
      options: [["趸交", "趸交"], ["年交", "年交"], ["半年交", "半年交"], ["季交", "季交"], ["月交", "月交"], ["未明确", "其他 / 未明确"]],
      get: p => p.basicInfo?.paymentDetails || [],
      emptyValue: "未明确",
    },
  ];

  const QUICK_CHIPS = [
    { id: "div_inc", label: "分红增额寿", group: "type", test: p => p.mainCategory === "分红" && p.subcategory === "增额终身寿" },
    { id: "pension", label: "养老年金", group: "type", test: p => p.subcategory === "年金" && /养老/.test(p.name || "") },
    { id: "div_ann", label: "分红年金", group: "type", test: p => p.mainCategory === "分红" && p.subcategory === "年金" },
    { id: "div_endow", label: "分红两全", group: "type", test: p => p.mainCategory === "分红" && p.subcategory === "两全" },
    { id: "term", label: "定期寿", group: "type", test: p => p.subcategory === "定期寿" },
    { id: "univ", label: "万能险", group: "type", test: p => p.mainCategory === "万能" },
    { id: "ci", label: "重疾", group: "type", test: p => p.hwType === "重大疾病" || /重疾|重大疾病/.test(p.name || "") },
    { id: "med", label: "医疗险", group: "type", test: p => p.hwType === "医疗保险" || /医疗/.test(p.name || "") },
    { id: "recent30", label: "近30天披露", test: p => isWithinDays(p.disclosureDate, 30) },
    { id: "has_yield", label: "可测算收益", test: p => hasYield(p.id) },
  ];

  // ── 预建搜索索引 ───────────────────────────────────────────────────────────
  const productById = new Map();
  const searchIndex = new Map();
  products.forEach(p => {
    productById.set(p.id, p);
    const nameNorm = normalize(p.name);
    const shortNameNorm = nameNorm.replace(/^阳光人寿/, "");
    const codeNorm = normalize(p.productCode);
    const idNorm = normalize(p.id);
    const py = pinyinInitials(p.name);
    const pyShort = pinyinInitials(String(p.name || "").replace(/^阳光人寿/, ""));
    const attrText = normalize([
      p.company || "阳光人寿",
      p.mainCategory,
      p.subcategory,
      p.hwType,
      p.insuranceType,
      p.disclosureClass,
      p.hwMeta?.renewal,
      p.hwMeta?.payMode,
      p.basicInfo?.age,
      p.basicInfo?.paymentPeriod,
      p.basicInfo?.insurancePeriod,
      p.basicInfo?.paymentMethod,
      ...(p.basicInfo?.paymentDetails || []),
    ].join(" "));
    const respParts = (p.responsibilities && p.responsibilities.length)
      ? p.responsibilities.flatMap(r => [r.name, r.summary])
      : (p.coverage || []).flatMap(c => [c.name, c.summary]);
    const respText = normalize(respParts.join(" "));
    const haystack = [idNorm, codeNorm, nameNorm, attrText, respText].filter(Boolean).join(" ");
    searchIndex.set(p.id, {
      idNorm,
      codeNorm,
      nameNorm,
      shortNameNorm,
      py,
      pyShort,
      attrText,
      haystack,
      discMs: parseDateMs(p.disclosureDate),
      updMs: parseDateMs(p.updatedAt || p.disclosureDate),
      idNum: idNum(p.id),
    });
  });

  // ── 状态管理 ───────────────────────────────────────────────────────────────
  const selected = {};
  FILTER_DEFS.forEach(def => { selected[def.key] = new Set(def.default || []); });

  const state = {
    query: "",
    sort: "default",
    onlyUnpinned: false,
    quick: new Set(),
    visibleLimit: PAGE_SIZE,
    view: "list",
    lastOpenedId: "",
  };
  const expanded = new Set();
  let lastMatches = [];
  let isComposing = false;
  let searchTimer = null;
  let hydrating = false;

  const PIN_KEY = "sinosig.pinnedProducts.v1";
  const pinned = new Set();
  try {
    const saved = JSON.parse(localStorage.getItem(PIN_KEY) || "[]");
    if (Array.isArray(saved)) {
      saved.forEach(id => { if (typeof id === "string" && productById.has(id)) pinned.add(id); });
    }
  } catch (err) { /* ignore */ }

  function savePins() {
    try { localStorage.setItem(PIN_KEY, JSON.stringify([...pinned])); } catch (err) { /* ignore */ }
  }

  const els = {
    search: document.getElementById("searchInput"),
    clearSearch: document.getElementById("clearSearch"),
    suggestions: document.getElementById("suggestions"),
    quickChips: document.getElementById("quickChips"),
    results: document.getElementById("results"),
    count: document.getElementById("resultCount"),
    pinnedBadge: document.getElementById("pinnedBadge"),
    sort: document.getElementById("sortSelect"),
    collapseAll: document.getElementById("collapseAll"),
    moreMenuWrap: document.getElementById("moreMenuWrap"),
    moreMenuBtn: document.getElementById("moreMenuBtn"),
    moreMenu: document.getElementById("moreMenu"),
    empty: document.getElementById("emptyState"),
    emptyHint: document.getElementById("emptyHint"),
    emptyIncludeOff: document.getElementById("emptyIncludeOff"),
    loadMoreWrap: document.getElementById("loadMoreWrap"),
    loadMoreBtn: document.getElementById("loadMoreBtn"),
    activeFilters: document.getElementById("activeFilters"),
    filterPanel: document.getElementById("filterPanel"),
    mobileFilterToggle: document.getElementById("mobileFilterToggle"),
    mobileFilterCount: document.getElementById("mobileFilterCount"),
    syncSummary: document.getElementById("syncSummary"),
    syncInfoBtn: document.getElementById("syncInfoBtn"),
    footerSyncText: document.getElementById("footerSyncText"),
    footerSyncBtn: document.getElementById("footerSyncBtn"),
    syncModal: document.getElementById("syncModal"),
    syncModalBody: document.getElementById("syncModalBody"),
    syncModalClose: document.getElementById("syncModalClose"),
  };

  let suggestionItems = [];
  let activeSuggestion = -1;

  // ── URL 状态同步（http/https 用 query，file:// 用 hash） ───────────────────
  function setsEqual(a, b) {
    if (a.size !== b.size) return false;
    for (const v of a) if (!b.has(v)) return false;
    return true;
  }

  function writeUrlState() {
    if (hydrating) return;
    const params = new URLSearchParams();
    if (state.view === "compare") {
      params.set("view", "compare");
      const cids = window.CompareModule ? window.CompareModule.ids() : [];
      if (cids.length) params.set("ids", cids.join(","));
    } else {
      if (state.query.trim()) params.set("q", state.query.trim());
      if (state.sort !== "default") params.set("sort", state.sort);
      if (state.quick.size) params.set("quick", [...state.quick].join(","));
      if (state.onlyUnpinned) params.set("unpinned", "1");
      FILTER_DEFS.forEach(def => {
        const defSet = new Set(def.default || []);
        const cur = selected[def.key];
        if (!setsEqual(cur, defSet)) {
          params.set(def.param, cur.size ? [...cur].join(",") : "all");
        }
      });
      if (state.lastOpenedId && expanded.has(state.lastOpenedId)) {
        params.set("id", state.lastOpenedId);
      }
    }
    const qs = params.toString();
    try {
      if (window.location.protocol === "file:") {
        const target = qs ? "#" + qs : "";
        if (window.location.hash !== target) {
          window.history.replaceState(null, "", target || window.location.pathname);
        }
      } else {
        const url = window.location.pathname + (qs ? "?" + qs : "");
        if (window.location.pathname + window.location.search !== url) {
          window.history.replaceState(null, "", url);
        }
      }
    } catch (err) { /* ignore sandboxed frames */ }
  }

  function readUrlState() {
    const raw = window.location.protocol === "file:"
      ? window.location.hash.replace(/^#/, "")
      : window.location.search.replace(/^\?/, "");
    if (!raw) return {};
    const params = new URLSearchParams(raw);
    hydrating = true;
    try {
      if (params.has("q")) {
        state.query = params.get("q") || "";
        els.search.value = state.query;
        els.clearSearch.hidden = !state.query;
      }
      if (params.has("sort")) {
        const s = params.get("sort");
        if (["default", "disclosure_desc", "updated_desc", "id_asc"].includes(s)) {
          state.sort = s;
          els.sort.value = s;
        }
      }
      if (params.get("unpinned") === "1") state.onlyUnpinned = true;
      if (params.has("quick")) {
        const validQuick = new Set(QUICK_CHIPS.map(c => c.id));
        (params.get("quick") || "").split(",").forEach(k => { if (validQuick.has(k)) state.quick.add(k); });
      }
      FILTER_DEFS.forEach(def => {
        if (!params.has(def.param)) return;
        const val = params.get(def.param) || "";
        selected[def.key].clear();
        if (val !== "all" && val !== "") {
          const valid = new Set(def.options.map(o => o[0]));
          val.split(",").forEach(v => { if (valid.has(v)) selected[def.key].add(v); });
        }
      });
      const compareIds = params.get("ids");
      if (compareIds && window.CompareModule && window.CompareModule.setIds) {
        window.CompareModule.setIds(compareIds.split(",").filter(Boolean));
      }
      return {
        view: params.get("view") === "compare" ? "compare" : "list",
        openId: params.get("id") || "",
      };
    } finally {
      hydrating = false;
    }
  }

  // ── 匹配与打分 ─────────────────────────────────────────────────────────────
  function idMatchLevel(product, term) {
    const m = /^([a-z]{2,4})(\d{1,4})$/.exec(term);
    if (!m) return 0;
    const pid = /^([a-z]{2,4})(\d{1,4})$/i.exec(String(product.id || ""));
    if (!pid) return 0;
    if (pid[1].toLowerCase() !== m[1]) return 0;
    if (Number(pid[2]) !== Number(m[2])) return 0;
    return pid[2] === m[2] ? 3 : 2;
  }

  function subsequenceScore(query, target) {
    if (query.length < 2) return 0;
    let q = 0;
    let gaps = 0;
    let prev = -1;
    for (let i = 0; i < target.length && q < query.length; i += 1) {
      if (target[i] === query[q]) {
        if (prev >= 0) gaps += i - prev - 1;
        prev = i;
        q += 1;
      }
    }
    return q === query.length ? Math.max(20, 140 - gaps * 3) : 0;
  }

  function evalSingleTerm(product, idx, term) {
    const idHit = idMatchLevel(product, term);
    if (idHit) return { score: idHit >= 3 ? 2000 : 1850, rank: 0 };
    if (idx.codeNorm) {
      if (idx.codeNorm === term) return { score: 1950, rank: 0 };
      if (idx.codeNorm.startsWith(term) && term.length >= 2) return { score: 1300, rank: 1 };
      if (idx.codeNorm.includes(term) && term.length >= 3) return { score: 900, rank: 1 };
    }
    if (idx.nameNorm === term || idx.shortNameNorm === term) return { score: 1700, rank: 0 };
    if (idx.shortNameNorm.startsWith(term) || idx.nameNorm.startsWith(term)) {
      return { score: 1100 - idx.shortNameNorm.length, rank: 1 };
    }
    const pos = idx.shortNameNorm.indexOf(term);
    if (pos >= 0) return { score: 820 - pos * 4 - idx.shortNameNorm.length * 0.2, rank: 1 };
    if (idx.nameNorm.includes(term)) return { score: 760, rank: 1 };

    // 拼音首字母匹配（仅 2 位以上纯字母数字）
    if (/^[a-z0-9]{2,}$/.test(term)) {
      if (idx.pyShort.startsWith(term) || idx.py.startsWith(term)) {
        return { score: 740 - idx.pyShort.length * 0.5, rank: 1 };
      }
      const ppos = idx.pyShort.indexOf(term);
      if (ppos >= 0) return { score: 620 - ppos * 4, rank: 1 };
      if (idx.py.includes(term)) return { score: 560, rank: 1 };
    }

    if (idx.attrText.includes(term)) return { score: 420, rank: 2 };
    if (idx.haystack.includes(term)) return { score: 240, rank: 2 };

    const sub = subsequenceScore(term, idx.shortNameNorm);
    if (sub > 0) return { score: sub, rank: 3 };
    return null;
  }

  function evaluateProduct(product, terms) {
    if (!terms.length) return { score: 1, rank: 0 };
    const idx = searchIndex.get(product.id);
    if (!idx) return { score: 0, rank: 9 };
    let total = 0;
    let worstRank = 0;
    for (const rawTerm of terms) {
      const alts = expandTerm(rawTerm);
      let best = null;
      for (let i = 0; i < alts.length; i += 1) {
        const hit = evalSingleTerm(product, idx, alts[i]);
        if (!hit) continue;
        const adjRank = i === 0 ? hit.rank : Math.max(1, hit.rank);
        const adjScore = i === 0 ? hit.score : hit.score - 20;
        if (!best || adjRank < best.rank || (adjRank === best.rank && adjScore > best.score)) {
          best = { score: adjScore, rank: adjRank };
        }
      }
      if (!best) return { score: 0, rank: 9 };
      total += best.score;
      if (best.rank > worstRank) worstRank = best.rank;
    }
    return { score: total, rank: worstRank };
  }

  function parseTerms(rawQuery) {
    return String(rawQuery ?? "").trim().split(/\s+/).map(normalize).filter(Boolean);
  }

  function matchesFilter(product, def, chosenSet) {
    const chosen = chosenSet || selected[def.key];
    if (!chosen.size) return true;
    const values = def.get(product) || [];
    for (const pick of chosen) {
      if (def.emptyValue && pick === def.emptyValue) {
        if (!values.length || values.includes(pick)) return true;
      } else if (values.includes(pick)) {
        return true;
      }
    }
    return false;
  }

  function matchesQuick(product) {
    if (!state.quick.size) return true;
    for (const qid of state.quick) {
      const chip = QUICK_CHIPS.find(c => c.id === qid);
      if (chip && !chip.test(product)) return false;
    }
    return true;
  }

  function groupRank(product) {
    const onSale = (product.status || "在售") === "在售" ? 0 : 1;
    const company = (product.company || "阳光人寿") === "阳光人寿" ? 0 : 1;
    return onSale * 2 + company;
  }

  function compareMatches(a, b, hasQuery) {
    const ia = searchIndex.get(a.product.id);
    const ib = searchIndex.get(b.product.id);
    if (state.sort === "disclosure_desc") {
      if (ib.discMs !== ia.discMs) return ib.discMs - ia.discMs;
      if (a.rank !== b.rank) return a.rank - b.rank;
      return ia.idNum - ib.idNum;
    }
    if (state.sort === "updated_desc") {
      if (ib.updMs !== ia.updMs) return ib.updMs - ia.updMs;
      if (ib.discMs !== ia.discMs) return ib.discMs - ia.discMs;
      return ia.idNum - ib.idNum;
    }
    if (state.sort === "id_asc") {
      const ca = (a.product.company || "阳光人寿") === "阳光人寿" ? 0 : 1;
      const cb = (b.product.company || "阳光人寿") === "阳光人寿" ? 0 : 1;
      if (ca !== cb) return ca - cb;
      if (ia.idNum !== ib.idNum) return ia.idNum - ib.idNum;
      return a.product.id.localeCompare(b.product.id);
    }
    // default：精确命中优先 → 在售与阳光优先 → 匹配度高 → 最新披露 → 编号
    if (hasQuery && a.rank !== b.rank) return a.rank - b.rank;
    const ga = groupRank(a.product);
    const gb = groupRank(b.product);
    if (ga !== gb) return ga - gb;
    if (hasQuery && b.score !== a.score) return b.score - a.score;
    if (ib.discMs !== ia.discMs) return ib.discMs - ia.discMs;
    if (ia.idNum !== ib.idNum) return ia.idNum - ib.idNum;
    return a.product.id.localeCompare(b.product.id);
  }

  function filteredProducts(opts) {
    const ignoreStatus = !!(opts && opts.ignoreStatus);
    const terms = parseTerms(state.query);
    const hasQuery = terms.length > 0;
    const list = [];
    for (const product of products) {
      if (!matchesQuick(product)) continue;
      if (!FILTER_DEFS.every(def => (ignoreStatus && def.key === "status") || matchesFilter(product, def))) continue;
      if (state.onlyUnpinned && pinned.has(product.id)) continue;
      const res = evaluateProduct(product, terms);
      if (res.score > 0) list.push({ product, score: res.score, rank: res.rank });
    }
    const order = new Map([...pinned].map((id, index) => [id, index]));
    list.sort((a, b) => {
      const pa = order.has(a.product.id);
      const pb = order.has(b.product.id);
      if (pa && pb) return order.get(a.product.id) - order.get(b.product.id);
      if (pa) return -1;
      if (pb) return 1;
      return compareMatches(a, b, hasQuery);
    });
    return list;
  }

  // ── 轻提示与复制 ───────────────────────────────────────────────────────────
  function toast(message) {
    document.querySelectorAll(".toast").forEach(n => n.remove());
    const node = document.createElement("div");
    node.className = "toast";
    node.textContent = message;
    document.body.appendChild(node);
    requestAnimationFrame(() => node.classList.add("is-show"));
    setTimeout(() => {
      node.classList.remove("is-show");
      setTimeout(() => node.remove(), 240);
    }, 2200);
  }

  function copyText(text, okMsg) {
    const done = () => toast(okMsg || "已复制到剪贴板");
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done).catch(() => fallbackCopy(text, done));
    } else {
      fallbackCopy(text, done);
    }
  }

  function fallbackCopy(text, done) {
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
      done();
    } catch (err) {
      toast("复制失败，请手动选中复制");
    }
  }

  function buildSummaryText(p) {
    const bi = p.basicInfo || {};
    const code = p.productCode ? `（${p.productCode} / ${p.id}）` : `（${p.id}）`;
    const parts = [
      `${p.name}${code}`,
      `${p.company || "阳光人寿"}｜${p.mainCategory}·${p.subcategory}·${p.status}`,
      bi.age && bi.age.trim() ? `投保年龄：${bi.age}` : "",
      bi.paymentPeriod && bi.paymentPeriod.trim() ? `交费期间：${bi.paymentPeriod}` : "",
      bi.insurancePeriod && bi.insurancePeriod.trim() ? `保险期间：${bi.insurancePeriod}` : "",
      p.disclosureDate ? `披露日期：${p.disclosureDate}` : "",
    ].filter(Boolean);
    return parts.join("\n");
  }

  function buildShareUrl(id) {
    if (window.location.protocol === "file:") {
      return window.location.href.split("#")[0] + "#id=" + encodeURIComponent(id);
    }
    return window.location.origin + window.location.pathname + "?id=" + encodeURIComponent(id);
  }

  function inCompare(id) {
    return !!(window.CompareModule && window.CompareModule.has(id));
  }

  // ── 卡片与详情 HTML ────────────────────────────────────────────────────────
  const docLabels = { terms: "保险条款", rates: "费率表", cash_values: "现价全表", brochure: "产品说明书", history: "往期版本" };
  const PERIOD_LABEL = { 终身: "终身", 固定年限: "固定年限", 至指定年龄: "至指定年龄", 其他: "期间未明确" };
  const BUCKET_LABEL = { 短期: "短期≤5年", 中期: "中期6–20年", 长期: "长期>20年", 终身: "终身", 未明确: "长度未明确" };
  const PAY_LABEL = { 趸交: "趸交", 年交: "年交", 半年交: "半年交", 季交: "季交", 月交: "月交", 未明确: "缴费未明确" };

  function joinTags(list, map) {
    const out = [...new Set((list || []).map(v => map[v] || v).filter(Boolean))];
    return out.length ? out.join(" / ") : "";
  }

  function freshnessBadge(product) {
    if (product.disclosureDate && isWithinDays(product.disclosureDate, 30) && product.status === "在售") {
      return '<span class="product-tag tag-new">近期披露</span>';
    }
    if (product.lastChangeType && product.updatedAt && isWithinDays(product.updatedAt, 7)) {
      const lbl = product.lastChangeType === "status" ? "状态更新" : "新更新";
      return `<span class="product-tag tag-updated">${lbl}</span>`;
    }
    return "";
  }

  function tagMarkup(product) {
    const info = product.basicInfo || {};
    let mainClass = "";
    if (product.mainCategory === "分红") mainClass = "participating";
    else if (product.mainCategory === "万能" || product.mainCategory === "投连") mainClass = "tag-univ";
    else if (product.mainCategory === "保障型") mainClass = "tag-protect";

    const cells = [];
    if (hasMultiCompany) cells.push([product.company || "阳光人寿", "tag-company"]);
    cells.push([product.mainCategory, mainClass]);
    cells.push([product.hwType && product.mainCategory === "保障型" ? product.hwType : product.subcategory, ""]);
    if (product.status === "停售") cells.push(["停售", "status-off"]);
    const pType = joinTags(info.insurancePeriodTypes, PERIOD_LABEL);
    if (pType && pType !== "期间未明确") cells.push([pType, "tag-period"]);
    const pBucket = joinTags(info.periodBuckets, BUCKET_LABEL);
    if (pBucket && pBucket !== "长度未明确") cells.push([pBucket, "tag-period"]);
    const pPay = joinTags(info.paymentDetails, PAY_LABEL);
    if (pPay && pPay !== "缴费未明确") cells.push([pPay, "tag-pay"]);

    return cells.map(([text, cls]) => `<span class="product-tag ${cls}">${e(text)}</span>`).join("") +
      (hasYield(product.id) ? '<span class="product-tag tag-yield">可测算</span>' : "") +
      freshnessBadge(product) +
      (product.syncMode === "catalog" && !product.responsibilities?.length ? '<span class="product-tag tag-catalog">目录同步</span>' : "") +
      (product.classificationReview ? '<span class="product-tag review">分类待复核</span>' : "");
  }

  function cardMetaMarkup(product) {
    const parts = [];
    if (product.disclosureDate) parts.push(`<span>披露 ${escRaw(product.disclosureDate)}</span>`);
    if (product.updatedAt && product.updatedAt !== product.disclosureDate) {
      parts.push(`<span>更新 ${escRaw(product.updatedAt)}</span>`);
    }
    if (product.productCode) parts.push(`<span>代码 ${escRaw(product.productCode)}</span>`);
    if (product.disclosureClass) parts.push(`<span>${escRaw(product.disclosureClass)}</span>`);
    return parts.length ? `<span class="product-meta">${parts.join("")}</span>` : "";
  }

  function entryMarkup(product, index) {
    const open = expanded.has(product.id);
    const onCompare = inCompare(product.id);
    const isPinned = pinned.has(product.id);
    const delay = index < 12 ? ` style="animation-delay:${Math.min(index, 8) * 18}ms"` : "";
    return `
      <article class="product-entry${open ? " is-open" : ""}${isPinned ? " is-pinned" : ""}" data-entry-id="${escRaw(product.id)}"${delay}>
        <div class="product-card" data-product-id="${escRaw(product.id)}" role="button" tabindex="0" aria-expanded="${open}" aria-controls="detail-${escRaw(product.id)}">
          <span class="product-number">${escRaw(product.id)}</span>
          <span class="product-main">
            <span class="product-title-row">${tagMarkup(product)}</span>
            <h3>${e(product.name)}</h3>
            ${cardMetaMarkup(product)}
          </span>
          <span class="product-side">
            <button class="act-btn${isPinned ? " is-on" : ""}" type="button" data-act="pin" data-product-id="${escRaw(product.id)}">${isPinned ? "已置顶" : "置顶"}</button>
            <button class="act-btn${onCompare ? " is-on" : ""}" type="button" data-act="compare" data-product-id="${escRaw(product.id)}">${onCompare ? "移出对比" : "加入对比"}</button>
            <svg class="product-arrow" aria-hidden="true"><use href="#icon-arrow"/></svg>
          </span>
        </div>
        <div class="product-detail" id="detail-${escRaw(product.id)}" ${open ? "" : "hidden"}></div>
      </article>`;
  }

  function sourceLabel(source) {
    if (!source) return "来源：公开披露文件";
    const label = docLabels[source.docKey] || source.label || "公开披露文件";
    const page = source.page && String(source.page).trim() && String(source.page).trim() !== "—"
      ? ` · PDF 第 ${source.page} 页`
      : "";
    return `来源：${label}${page}`;
  }

  function sectionHeading(num, title, extra) {
    return `<div class="detail-section-heading" data-sec-toggle role="button" tabindex="0" aria-expanded="true">`
      + `<span class="sec-num">${num}</span><h3>${title}</h3>${extra || ""}`
      + `<span class="sec-toggle" aria-hidden="true"><svg class="sec-chevron"><use href="#icon-arrow"/></svg></span>`
      + `</div>`;
  }

  function detailMarkup(product) {
    const info = product.basicInfo || {};
    const isHw = !!(window.HwModule && window.HwModule.isHw(product));
    const isCatalog = product.syncMode === "catalog";
    const hasYieldData = !!(window.YieldModule && window.YieldModule.has(product.id));

    const infoItems = [];
    if (hasMultiCompany) infoItems.push(["所属公司", product.company || "阳光人寿"]);
    if (product.productCode) infoItems.push(["官方产品代码", product.productCode]);
    infoItems.push(
      ["披露日期", product.disclosureDate],
      ["记录更新时间", product.updatedAt || product.disclosureDate],
      ["可投保年龄", info.age],
      ["缴费期间", info.paymentPeriod],
      ["保险期间", info.insurancePeriod],
      ["交费方式", info.paymentMethod],
      ["披露险种", product.insuranceType],
      ["公开分级分类", product.disclosureClass],
    );

    const catalogBanner = isCatalog && !(product.responsibilities && product.responsibilities.length) && !(product.coverage && product.coverage.length)
      ? `<p class="catalog-notice">${hasYieldData
          ? "该产品由阳光人寿官网公开披露同步收录，现价与收益率已按官方现价全表解析；条款责任摘要暂未自动拆解，可点击下方「官方原文」查阅 PDF。"
          : "该产品由阳光人寿官网公开披露自动同步收录，暂未完成 PDF 条款全文与现价全表解析；请直接点击下方「官方原文」查阅最新 PDF。"}</p>`
      : "";

    const basis = product.classificationBasis || {};
    const growth = product.subcategory === "增额终身寿" && basis.quote
      ? `<div class="info-evidence">
          <span class="info-evidence-label">保额递增</span>
          <p>${e(basis.quote)}</p>
          <small class="source-citation">${escRaw(sourceLabel(basis.source))}</small>
        </div>`
      : "";

    let middleSections = "";
    let docSectionNum = "04";
    if (isHw) {
      // 保障型直接展示 02 保障责任表格，不再与 02 保险责任概述重复渲染
      middleSections = window.HwModule.section(product);
      docSectionNum = "03";
    } else {
      const respList = product.responsibilities || [];
      const responsibilities = respList.map(item => `
        <article class="responsibility-item">
          <div class="responsibility-head"><h4>${e(item.name)}</h4><small class="source-citation">${escRaw(sourceLabel(item.source))}</small></div>
          <p>${e(item.summary)}</p>
        </article>`).join("") || `<p class="document-unavailable">${isCatalog ? "暂未自动拆解该产品的责任摘要，请点击下方「官方原文」查看条款或产品说明书。" : "本次收录文件中未提取到可确认的责任摘要，请查阅公开条款。"}</p>`;
      const respMeta = respList.length ? `<span class="sec-meta">${respList.length} 项</span>` : "";

      const yieldHtml = window.YieldModule ? window.YieldModule.section(product) : "";
      middleSections = `
        <section class="detail-section" data-sec-key="resp">
          ${sectionHeading("02", "保险责任概述", respMeta)}
          <div class="responsibility-list">${responsibilities}</div>
          ${product.responsibilityNote ? `<p class="info-missing-note">${e(product.responsibilityNote)}</p>` : ""}
        </section>
        ${yieldHtml}`;
    }

    const docEntries = Object.entries(product.documents || {});
    const availDocCnt = docEntries.filter(([, d]) => d && d.available !== false && !(d.error && !d.fileUrl && !d.viewerUrl)).length;
    const docMeta = docEntries.length ? `<span class="sec-meta">${availDocCnt} / ${docEntries.length} 份</span>` : "";
    const documents = docEntries.map(([key, doc]) => `
      <div class="document-row">
        <svg><use href="#icon-file"/></svg>
        <div class="document-name"><strong>${e(doc.label || docLabels[key] || key)}</strong><small>${doc.available === false ? "披露列表未提供" : (doc.error ? "官方链接暂不可用" : (doc.externalNotice ? "需到官网查看历史版本" : (doc.fileType === "xlsx" || doc.fileType === "xls" ? "官方表格文件" : "公开披露文件")))}</small></div>
        ${doc.available === false ? '<span class="document-unavailable">未提供</span>' : (doc.error && !doc.fileUrl && !doc.viewerUrl ? '<span class="document-unavailable">暂不可用</span>' : `<div class="document-links">
          ${doc.externalNotice ? `<a href="${escRaw(doc.fileUrl || product.sourceListUrl)}" target="_blank" rel="noopener noreferrer">官网查看</a>` : (doc.fileUrl ? `<a href="${escRaw(doc.fileUrl)}" target="_blank" rel="noopener noreferrer">${doc.fileType === "xlsx" || doc.fileType === "xls" ? "下载表格" : "官方原文"}</a>` : (doc.viewerUrl ? `<a href="${escRaw(doc.viewerUrl)}" target="_blank" rel="noopener noreferrer">官方原文</a>` : ""))}
        </div>`)}
      </div>`).join("") || '<p class="document-unavailable">暂未收录官方文件链接。</p>';

    const infoCells = infoItems.map(([label, value]) => {
      const len = String(value || "").trim().length;
      const span = len > 56 ? " is-span-full" : (len > 18 ? " is-span-2" : "");
      return `<div class="info-item${span}"><label>${label}</label><div>${e(value)}</div></div>`;
    }).join("");

    return `
      ${catalogBanner}
      <section class="detail-section" data-sec-key="info">
        ${sectionHeading("01", "基本信息")}
        <div class="info-grid">${infoCells}</div>
        ${info.dataSourceNote ? `<p class="info-source-note">${e(info.dataSourceNote)}</p>` : ""}
        ${info.missingNote ? `<p class="info-missing-note">${e(info.missingNote)}</p>` : ""}
        ${growth}
      </section>
      ${middleSections}
      <section class="detail-section" data-sec-key="docs">
        ${sectionHeading(docSectionNum, "公开资料来源", docMeta)}
        <div class="document-list">${documents}</div>
      </section>
      <div class="detail-foot">
        <div class="detail-foot-left">
          <button class="act-btn" type="button" data-act="copy" data-product-id="${escRaw(product.id)}">复制摘要</button>
          <button class="act-btn" type="button" data-act="share" data-product-id="${escRaw(product.id)}">复制直达链接</button>
        </div>
        <button class="act-btn" type="button" data-act="toggle" data-product-id="${escRaw(product.id)}">收起</button>
      </div>`;
  }

  // ── 列表渲染与分批加载 ─────────────────────────────────────────────────────
  function mountDetail(product) {
    const detail = els.results.querySelector(`[data-entry-id="${CSS.escape(product.id)}"] .product-detail`);
    if (!detail) return;
    detail.innerHTML = detailMarkup(product);
    if (window.YieldModule && !(window.HwModule && window.HwModule.isHw(product))) {
      window.YieldModule.bind(detail, product);
    }
  }

  function updateLoadMore() {
    const shown = els.results.querySelectorAll(".product-entry").length;
    const remain = lastMatches.length - shown;
    if (remain > 0) {
      els.loadMoreWrap.hidden = false;
      els.loadMoreBtn.textContent = `加载更多（剩余 ${remain} 个）`;
    } else {
      els.loadMoreWrap.hidden = true;
    }
  }

  function syncToolbarState() {
    els.collapseAll.hidden = expanded.size === 0;
    if (pinned.size > 0) {
      els.pinnedBadge.hidden = false;
      els.pinnedBadge.textContent = `已置顶 ${pinned.size}`;
    } else {
      els.pinnedBadge.hidden = true;
    }
    const onlyBtn = document.getElementById("onlyUnpinned");
    if (onlyBtn) {
      onlyBtn.classList.toggle("is-on", state.onlyUnpinned);
      onlyBtn.setAttribute("aria-checked", String(state.onlyUnpinned));
      onlyBtn.textContent = state.onlyUnpinned ? "✓ 只显示未置顶产品" : "只显示未置顶产品";
    }
    // 移动端筛选按钮角标
    let activeCnt = 0;
    FILTER_DEFS.forEach(def => {
      if (!setsEqual(selected[def.key], new Set(def.default || []))) activeCnt += 1;
    });
    if (activeCnt > 0) {
      els.mobileFilterCount.hidden = false;
      els.mobileFilterCount.textContent = String(activeCnt);
    } else {
      els.mobileFilterCount.hidden = true;
    }
  }

  function renderResults(opts) {
    const resetLimit = !(opts && opts.keepLimit);
    const keepScroll = !!(opts && opts.keepScroll);
    if (resetLimit) state.visibleLimit = PAGE_SIZE;

    lastMatches = filteredProducts();
    els.count.textContent = String(lastMatches.length);
    els.results.hidden = lastMatches.length === 0;
    els.empty.hidden = lastMatches.length !== 0;

    if (lastMatches.length === 0) {
      els.results.innerHTML = "";
      els.loadMoreWrap.hidden = true;
      const onlyOnSale = selected.status.size === 1 && selected.status.has("在售");
      const allStatusCount = onlyOnSale ? filteredProducts({ ignoreStatus: true }).length : 0;
      if (onlyOnSale && allStatusCount > 0) {
        els.emptyHint.textContent = `当前仅显示在售产品；另有 ${allStatusCount} 个停售产品符合条件。`;
        els.emptyIncludeOff.hidden = false;
      } else {
        els.emptyHint.textContent = "试试减少筛选条件，或使用更短的产品关键词 / 拼音首字母。";
        els.emptyIncludeOff.hidden = true;
      }
    } else {
      const slice = lastMatches.slice(0, state.visibleLimit);
      els.results.innerHTML = slice.map(({ product }, index) => entryMarkup(product, index)).join("");
      slice.forEach(({ product }) => {
        if (expanded.has(product.id)) mountDetail(product);
      });
      updateLoadMore();
    }

    renderActiveFilters();
    syncToolbarState();
    writeUrlState();

    if (!keepScroll && window.scrollY > 260) {
      const panel = document.querySelector(".results-panel");
      if (panel) panel.scrollIntoView({ behavior: "instant", block: "start" });
    }
  }

  function loadMore() {
    const current = els.results.querySelectorAll(".product-entry").length;
    state.visibleLimit = current + PAGE_SIZE;
    const chunk = lastMatches.slice(current, state.visibleLimit);
    if (!chunk.length) return;
    els.results.insertAdjacentHTML("beforeend", chunk.map(({ product }, i) => entryMarkup(product, current + i)).join(""));
    chunk.forEach(({ product }) => {
      if (expanded.has(product.id)) mountDetail(product);
    });
    updateLoadMore();
  }

  // ── 展开/收起 ──────────────────────────────────────────────────────────────
  function setEntryOpen(id, open) {
    const entry = els.results.querySelector(`[data-entry-id="${CSS.escape(id)}"]`);
    const product = productById.get(id);
    if (!entry || !product) return;
    const detail = entry.querySelector(".product-detail");
    const card = entry.querySelector(".product-card");
    const isOpen = entry.classList.contains("is-open");
    if (open === isOpen) return;
    if (!open) {
      entry.classList.remove("is-open");
      card.setAttribute("aria-expanded", "false");
      detail.hidden = true;
      expanded.delete(id);
      if (state.lastOpenedId === id) state.lastOpenedId = [...expanded].pop() || "";
    } else {
      const fresh = !detail.innerHTML.trim();
      if (fresh) detail.innerHTML = detailMarkup(product);
      detail.hidden = false;
      entry.classList.add("is-open");
      card.setAttribute("aria-expanded", "true");
      expanded.add(id);
      state.lastOpenedId = id;
      if (fresh && window.YieldModule && !(window.HwModule && window.HwModule.isHw(product))) {
        window.YieldModule.bind(detail, product);
      }
    }
    syncToolbarState();
    writeUrlState();
  }

  function toggleProduct(id) {
    const entry = els.results.querySelector(`[data-entry-id="${CSS.escape(id)}"]`);
    if (!entry) return;
    setEntryOpen(id, !entry.classList.contains("is-open"));
  }

  function collapseAll() {
    [...expanded].forEach(id => {
      const entry = els.results.querySelector(`[data-entry-id="${CSS.escape(id)}"]`);
      if (entry) setEntryOpen(id, false);
    });
    expanded.clear();
    state.lastOpenedId = "";
    syncToolbarState();
    writeUrlState();
    toast("已收起全部产品");
  }

  // 自动放宽挡住目标产品的筛选，确保点击停售建议/对比页跳转/分享链接必达
  function revealProduct(id, opts) {
    const product = productById.get(id);
    if (!product) {
      toast(`未找到产品 ${id}`);
      return;
    }
    const relaxed = [];
    if (state.onlyUnpinned && pinned.has(id)) {
      state.onlyUnpinned = false;
      relaxed.push("显示置顶产品");
    }
    FILTER_DEFS.forEach(def => {
      if (!matchesFilter(product, def)) {
        if (def.key === "status" && product.status === "停售") {
          selected.status.add("停售");
          relaxed.push("包含停售产品");
        } else {
          selected[def.key].clear();
          relaxed.push(`放宽${def.label}`);
        }
        syncField(def);
      }
    });
    if (!matchesQuick(product)) {
      state.quick.clear();
      syncQuickChips();
      relaxed.push("清除快捷标签");
    }
    const terms = parseTerms(state.query);
    if (terms.length && evaluateProduct(product, terms).score === 0) {
      state.query = "";
      els.search.value = "";
      els.clearSearch.hidden = true;
      relaxed.push("清空搜索词");
    }

    if (relaxed.length) {
      lastMatches = filteredProducts();
    }
    const idx = lastMatches.findIndex(m => m.product.id === id);
    if (idx >= state.visibleLimit) {
      state.visibleLimit = Math.ceil((idx + 1) / PAGE_SIZE) * PAGE_SIZE;
    }
    if (relaxed.length || idx >= els.results.querySelectorAll(".product-entry").length) {
      renderResults({ keepLimit: true, keepScroll: true });
    }
    const entry = els.results.querySelector(`[data-entry-id="${CSS.escape(id)}"]`);
    if (!entry) return;
    setEntryOpen(id, true);
    requestAnimationFrame(() => {
      const headerH = document.querySelector(".site-header")?.offsetHeight || 74;
      const top = entry.getBoundingClientRect().top + window.scrollY - headerH - 8;
      window.scrollTo({ top: Math.max(0, top), behavior: opts && opts.instant ? "instant" : "smooth" });
    });
    if (relaxed.length && !(opts && opts.silent)) {
      toast(`已自动${relaxed.join("、")}以定位该产品`);
    }
  }

  // ── 对比与置顶操作 ─────────────────────────────────────────────────────────
  function syncCompareButtons() {
    document.querySelectorAll('[data-act="compare"]').forEach(btn => {
      const on = inCompare(btn.dataset.productId);
      btn.classList.toggle("is-on", on);
      btn.textContent = on ? "移出对比" : "加入对比";
    });
  }

  function toggleCompare(id) {
    const cmp = window.CompareModule;
    if (!cmp) return;
    const wasIn = cmp.has(id);
    const ok = cmp.toggle(id);
    if (!ok && !wasIn) {
      // 仅当确实因数量上限失败时提示（类型冲突已由 CompareModule 内部提示，避免重复弹窗）
      const conflict = cmp.groupConflict && cmp.groupConflict(id);
      if (!conflict && cmp.count() >= cmp.MAX) {
        toast(`最多同时对比 ${cmp.MAX} 个产品`);
      }
      return;
    }
    syncCompareButtons();
  }

  function batchAddCompare(ids, emptyMsg) {
    const cmp = window.CompareModule;
    if (!cmp) return;
    if (!ids.length) { toast(emptyMsg || "没有可加入的产品"); return; }
    let added = 0;
    let skippedMax = 0;
    let skippedConflict = 0;
    let already = 0;
    for (const id of ids) {
      if (cmp.has(id)) { already += 1; continue; }
      if (cmp.count() >= cmp.MAX) { skippedMax += 1; continue; }
      if (cmp.groupConflict && cmp.groupConflict(id)) { skippedConflict += 1; continue; }
      if (cmp.toggle(id)) added += 1;
    }
    syncCompareButtons();
    const parts = [];
    if (added) parts.push(`已加入 ${added} 个`);
    if (already && !added) parts.push("均已在对比清单中");
    if (skippedConflict) parts.push(`${skippedConflict} 个因类型不同（收益型/保障型）未加入`);
    if (skippedMax) parts.push(`${skippedMax} 个超出上限（最多 ${cmp.MAX} 个）`);
    toast(parts.join("；") || "未加入任何产品");
  }

  function togglePin(id) {
    const product = productById.get(id);
    if (pinned.has(id)) {
      pinned.delete(id);
      toast(`已取消置顶：${product ? product.name : id}`);
    } else {
      pinned.add(id);
      toast(`已置顶：${product ? product.name : id}`);
    }
    savePins();
    renderResults({ keepLimit: true, keepScroll: true });
  }

  function pinAllVisible() {
    let added = 0;
    lastMatches.forEach(({ product }) => {
      if (!pinned.has(product.id)) { pinned.add(product.id); added += 1; }
    });
    savePins();
    renderResults({ keepLimit: true, keepScroll: true });
    toast(added ? `已置顶 ${added} 个产品` : "当前结果中的产品都已置顶");
  }

  function unpinAll() {
    if (!pinned.size) { toast("当前没有置顶的产品"); return; }
    const count = pinned.size;
    pinned.clear();
    state.onlyUnpinned = false;
    savePins();
    renderResults({ keepLimit: true, keepScroll: true });
    toast(`已取消全部置顶（${count} 个）`);
  }

  function toggleOnlyUnpinned() {
    state.onlyUnpinned = !state.onlyUnpinned;
    renderResults({ keepScroll: true });
    toast(state.onlyUnpinned ? "已隐藏置顶的产品" : "已显示全部产品");
  }

  function clearCompareList() {
    const cmp = window.CompareModule;
    if (!cmp) return;
    if (!cmp.count()) { toast("对比清单本来就是空的"); return; }
    cmp.clear();
    syncCompareButtons();
    toast("已清空对比清单");
  }

  // ── 筛选器 & 快捷标签 & 已选 chips ─────────────────────────────────────────
  function optionLabel(def, value) {
    const found = def.options.find(([val]) => val === value);
    return found ? found[1] : value;
  }

  function countForOption(def, value) {
    let n = 0;
    for (const p of products) {
      const vals = def.get(p) || [];
      if (def.emptyValue && value === def.emptyValue) {
        if (!vals.length || vals.includes(value)) n += 1;
      } else if (vals.includes(value)) {
        n += 1;
      }
    }
    return n;
  }

  function renderActiveFilters() {
    const chips = [];
    if (state.query.trim()) {
      chips.push(`<button class="filter-chip" type="button" data-clear-filter="query">搜索：${escRaw(state.query.trim())} ×</button>`);
    }
    state.quick.forEach(qid => {
      const c = QUICK_CHIPS.find(x => x.id === qid);
      if (c) chips.push(`<button class="filter-chip is-quick" type="button" data-clear-filter="quick" data-clear-value="${escRaw(qid)}">${escRaw(c.label)} ×</button>`);
    });
    FILTER_DEFS.forEach(def => {
      selected[def.key].forEach(value => {
        chips.push(`<button class="filter-chip" type="button" data-clear-filter="${def.key}" data-clear-value="${escRaw(value)}">${escRaw(optionLabel(def, value))} ×</button>`);
      });
    });
    if (state.onlyUnpinned) {
      chips.push('<button class="filter-chip" type="button" data-clear-filter="onlyUnpinned">仅未置顶 ×</button>');
    }
    els.activeFilters.innerHTML = chips.join("");
  }

  function syncField(def) {
    const field = document.querySelector(`.filter-field[data-key="${def.key}"]`);
    if (!field) return;
    const toggle = field.querySelector(".multi-toggle");
    const value = field.querySelector(".multi-value");
    const chosen = selected[def.key];
    toggle.setAttribute("aria-expanded", String(field.classList.contains("is-open")));
    if (!chosen.size) value.textContent = def.placeholder;
    else if (chosen.size === 1) value.textContent = optionLabel(def, [...chosen][0]);
    else value.textContent = `已选 ${chosen.size} 项`;
    value.classList.toggle("is-active", chosen.size > 0);
    field.querySelectorAll(".multi-option").forEach(label => {
      const on = chosen.has(label.dataset.value);
      label.classList.toggle("is-on", on);
      label.querySelector("input").checked = on;
    });
  }

  function placeMenu(toggle, menu) {
    const rect = toggle.getBoundingClientRect();
    const count = menu.querySelectorAll(".multi-option").length;
    const natural = Math.min(280, count * 34 + 12);
    const below = window.innerHeight - rect.bottom - 12;
    const above = rect.top - 12;
    const openUp = below < Math.min(natural, 200) && above > below;
    const height = Math.max(80, Math.min(natural, openUp ? above : below, window.innerHeight - 24));
    let top = openUp ? rect.top - height - 4 : rect.bottom + 4;
    top = Math.max(8, Math.min(top, window.innerHeight - height - 8));
    menu.style.position = "fixed";
    menu.style.left = `${rect.left}px`;
    menu.style.width = `${Math.max(rect.width, 168)}px`;
    if (rect.left + Math.max(rect.width, 168) > window.innerWidth - 8) {
      menu.style.left = `${Math.max(8, window.innerWidth - Math.max(rect.width, 168) - 8)}px`;
    }
    menu.style.maxHeight = `${height}px`;
    menu.style.top = `${top}px`;
  }

  function closeMenus(except) {
    document.querySelectorAll(".filter-field.is-open").forEach(field => {
      if (field === except) return;
      field.classList.remove("is-open");
      const menu = field.querySelector(".multi-menu");
      if (menu) { menu.hidden = true; menu.removeAttribute("style"); }
      const def = FILTER_DEFS.find(item => item.key === field.dataset.key);
      if (def) syncField(def);
    });
  }

  function closeMoreMenu() {
    els.moreMenu.hidden = true;
    els.moreMenuBtn.setAttribute("aria-expanded", "false");
  }

  function buildFilters() {
    FILTER_DEFS.forEach(def => {
      const field = document.querySelector(`.filter-field[data-key="${def.key}"]`);
      if (!field) return;
      const optsHtml = def.options.map(([value, label]) => {
        const cnt = countForOption(def, value);
        return `<label class="multi-option" data-value="${escRaw(value)}"><input type="checkbox" value="${escRaw(value)}"><span class="multi-opt-label">${escRaw(label)}</span><span class="multi-opt-cnt">${cnt}</span></label>`;
      }).join("");
      field.innerHTML = `
        <span class="filter-label">${def.label}</span>
        <button class="multi-toggle" type="button" aria-expanded="false" aria-controls="menu-${def.key}">
          <span class="multi-value">${def.placeholder}</span>
          <svg class="multi-caret"><use href="#icon-arrow"/></svg>
        </button>
        <div class="multi-menu" id="menu-${def.key}" hidden>${optsHtml}</div>`;

      const toggle = field.querySelector(".multi-toggle");
      const menu = field.querySelector(".multi-menu");
      toggle.addEventListener("click", event => {
        event.stopPropagation();
        closeMoreMenu();
        const willOpen = !field.classList.contains("is-open");
        closeMenus();
        field.classList.toggle("is-open", willOpen);
        menu.hidden = !willOpen;
        if (willOpen) {
          placeMenu(toggle, menu);
          requestAnimationFrame(() => { if (!menu.hidden) placeMenu(toggle, menu); });
        } else {
          menu.removeAttribute("style");
        }
        syncField(def);
      });
      menu.addEventListener("click", event => event.stopPropagation());
      menu.addEventListener("change", event => {
        const input = event.target.closest("input[type=checkbox]");
        if (!input) return;
        if (input.checked) selected[def.key].add(input.value);
        else selected[def.key].delete(input.value);
        syncField(def);
        renderResults();
      });
    });
  }

  function buildQuickChips() {
    els.quickChips.innerHTML = QUICK_CHIPS.map(c =>
      `<button type="button" class="quick-chip" data-quick="${escRaw(c.id)}" aria-pressed="false">${escRaw(c.label)}</button>`
    ).join("");
  }

  function syncQuickChips() {
    els.quickChips.querySelectorAll(".quick-chip").forEach(btn => {
      const on = state.quick.has(btn.dataset.quick);
      btn.classList.toggle("is-on", on);
      btn.setAttribute("aria-pressed", String(on));
    });
  }

  function resetAll() {
    FILTER_DEFS.forEach(def => {
      selected[def.key].clear();
      (def.default || []).forEach(v => selected[def.key].add(v));
      syncField(def);
    });
    state.quick.clear();
    syncQuickChips();
    state.onlyUnpinned = false;
    state.sort = "default";
    els.sort.value = "default";
    state.query = "";
    els.search.value = "";
    els.clearSearch.hidden = true;
    expanded.clear();
    state.lastOpenedId = "";
    hideSuggestions();
    renderResults({ keepScroll: true });
  }

  // ── 搜索建议 ───────────────────────────────────────────────────────────────
  function hideSuggestions() {
    els.suggestions.hidden = true;
    els.search.setAttribute("aria-expanded", "false");
    activeSuggestion = -1;
  }

  function renderSuggestions() {
    const terms = parseTerms(state.query);
    if (!terms.length) { hideSuggestions(); return; }
    const hits = [];
    for (const product of products) {
      const res = evaluateProduct(product, terms);
      if (res.score > 0) hits.push({ product, score: res.score, rank: res.rank });
    }
    hits.sort((a, b) => {
      if (a.rank !== b.rank) return a.rank - b.rank;
      const ga = groupRank(a.product);
      const gb = groupRank(b.product);
      if (ga !== gb) return ga - gb;
      if (b.score !== a.score) return b.score - a.score;
      const ia = searchIndex.get(a.product.id);
      const ib = searchIndex.get(b.product.id);
      if (ib.discMs !== ia.discMs) return ib.discMs - ia.discMs;
      return ia.idNum - ib.idNum;
    });
    suggestionItems = hits.slice(0, 8).map(h => h.product);
    if (!suggestionItems.length) { hideSuggestions(); return; }

    els.suggestions.innerHTML = suggestionItems.map((product, index) => {
      const isOff = product.status === "停售";
      const code = product.productCode ? ` · ${escRaw(product.productCode)}` : "";
      const sub = product.hwType && product.mainCategory === "保障型" ? product.hwType : product.subcategory;
      return `<button class="suggestion-item${isOff ? " is-off" : ""}" type="button" role="option" data-product-id="${escRaw(product.id)}" data-index="${index}" aria-selected="false">
        <span class="suggestion-id">${escRaw(product.id)}${code}</span>
        <span class="suggestion-name">${e(product.name)}</span>
        <span class="suggestion-type">${escRaw(sub)} · ${escRaw(product.status)}</span>
      </button>`;
    }).join("");
    els.suggestions.hidden = false;
    els.search.setAttribute("aria-expanded", "true");
    activeSuggestion = -1;
  }

  function updateActiveSuggestion() {
    const buttons = els.suggestions.querySelectorAll(".suggestion-item");
    buttons.forEach((button, index) => {
      const active = index === activeSuggestion;
      button.classList.toggle("active", active);
      button.setAttribute("aria-selected", String(active));
      if (active) button.scrollIntoView({ block: "nearest" });
    });
  }

  function scheduleSearch() {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.query = els.search.value;
      els.clearSearch.hidden = !state.query;
      renderResults();
      renderSuggestions();
    }, 140);
  }

  // ── 同步信息与更新日志弹窗 ─────────────────────────────────────────────────
  function renderSyncInfo() {
    const syncAt = SITE_META.lastSyncAt || "";
    const latestDisc = SITE_META.latestDisclosureDate || "";
    const shortSync = syncAt.length >= 16 ? syncAt.slice(5, 16) : syncAt;
    if (els.syncSummary) {
      els.syncSummary.textContent = shortSync ? `同步 ${shortSync}` : "基于公开披露信息";
      if (els.syncInfoBtn) {
        els.syncInfoBtn.title = [
          syncAt ? `上次同步：${syncAt}（北京时间）` : "",
          latestDisc ? `最新披露：${latestDisc}` : "",
          `共 ${products.length} 个产品（在售 ${products.filter(p => p.status === "在售").length}）`,
          "点击查看更新记录",
        ].filter(Boolean).join("｜");
      }
    }
    if (els.footerSyncText) {
      const parts = [];
      if (syncAt) parts.push(`同步于 ${syncAt}`);
      if (latestDisc) parts.push(`最新披露 ${latestDisc}`);
      els.footerSyncText.textContent = parts.length ? parts.join(" · ") : "查看同步记录";
    }
  }

  function openSyncModal() {
    const comps = SITE_META.companies || {};
    const compRows = Object.entries(comps).map(([name, info]) => `
      <tr>
        <td>${escRaw(name)}</td>
        <td>${info.count ?? "—"}</td>
        <td>${info.onSaleCount ?? "—"}</td>
        <td>${info.yieldCount ?? "—"}</td>
        <td>${escRaw(info.latestDisclosureDate || "—")}</td>
        <td>${escRaw(info.latestUpdatedAt || "—")}</td>
      </tr>`).join("");

    const changes = Array.isArray(SITE_META.recentChanges) ? SITE_META.recentChanges : [];
    const changeHtml = changes.length
      ? `<ul class="sync-log-list">${changes.map(c => {
          const stats = [];
          if (c.added) stats.push(`+${c.added} 新增`);
          if (c.statusChanged) stats.push(`${c.statusChanged} 状态变更`);
          if (c.updated) stats.push(`${c.updated} 文件/日期更新`);
          const badge = stats.length ? stats.join(" · ") : "无变动";
          const samples = Array.isArray(c.highlights) && c.highlights.length
            ? `<div class="sync-log-samples">${c.highlights.map(h => escRaw(h)).join("；")}</div>`
            : "";
          return `<li><div class="sync-log-row"><strong>${escRaw(c.at || "")}</strong><span class="sync-log-stat">${escRaw(badge)}</span></div>${samples}</li>`;
        }).join("")}</ul>`
      : '<p class="sync-empty">尚无同步记录。</p>';

    els.syncModalBody.innerHTML = `
      <div class="sync-overview">
        <div><label>上次同步（北京时间）</label><strong>${escRaw(SITE_META.lastSyncAt || "—")}</strong></div>
        <div><label>最近数据变动</label><strong>${escRaw(SITE_META.lastDataChangeAt || "—")}</strong></div>
        <div><label>最新披露日期</label><strong>${escRaw(SITE_META.latestDisclosureDate || "—")}</strong></div>
        <div><label>同步状态</label><strong>${SITE_META.syncStatus === "ok" ? "正常" : escRaw(SITE_META.syncStatus || "—")}</strong></div>
      </div>
      <h4>收录公司统计</h4>
      <div class="sync-table-wrap">
        <table class="sync-table">
          <thead><tr><th>公司</th><th>总数</th><th>在售</th><th>可测算</th><th>最新披露</th><th>最近更新</th></tr></thead>
          <tbody>${compRows || '<tr><td colspan="6">暂无数据</td></tr>'}</tbody>
        </table>
      </div>
      <h4>最近同步记录</h4>
      ${changeHtml}
      <p class="sync-footnote">说明：按需核对官网公开披露列表（新增产品、在售/停售变更、披露日期与 4 类 PDF 原文链接）。新上架产品会先入目录并附官方 PDF 链接，现价全表收益率曲线需后续单独解析补充。</p>`;

    els.syncModal.hidden = false;
  }

  function closeSyncModal() {
    els.syncModal.hidden = true;
  }

  // ── 视图切换 ───────────────────────────────────────────────────────────────
  function switchView(view) {
    const isCompare = view === "compare";
    state.view = isCompare ? "compare" : "list";
    document.getElementById("listView").hidden = isCompare;
    document.getElementById("compareView").hidden = !isCompare;
    document.querySelectorAll(".view-btn").forEach(btn => {
      const on = btn.dataset.view === state.view;
      btn.classList.toggle("is-active", on);
      if (on) btn.setAttribute("aria-current", "page");
      else btn.removeAttribute("aria-current");
    });
    if (isCompare) {
      closeMenus();
      closeMoreMenu();
      hideSuggestions();
      if (window.SimilarModule) window.SimilarModule.close();
      if (window.CompareModule) window.CompareModule.render();
    } else {
      syncCompareButtons();
    }
    writeUrlState();
    window.scrollTo({ top: 0 });
  }

  // ── 事件绑定 ───────────────────────────────────────────────────────────────
  els.search.addEventListener("compositionstart", () => { isComposing = true; });
  els.search.addEventListener("compositionend", () => {
    isComposing = false;
    scheduleSearch();
  });
  els.search.addEventListener("input", () => {
    els.clearSearch.hidden = !els.search.value;
    if (!isComposing) scheduleSearch();
  });
  els.search.addEventListener("focus", () => {
    if (els.search.value.trim() && els.suggestions.hidden) renderSuggestions();
  });
  els.search.addEventListener("keydown", event => {
    if (event.key === "ArrowDown" && !els.suggestions.hidden) {
      event.preventDefault();
      activeSuggestion = (activeSuggestion + 1) % suggestionItems.length;
      updateActiveSuggestion();
    } else if (event.key === "ArrowUp" && !els.suggestions.hidden) {
      event.preventDefault();
      activeSuggestion = (activeSuggestion - 1 + suggestionItems.length) % suggestionItems.length;
      updateActiveSuggestion();
    } else if (event.key === "Enter") {
      clearTimeout(searchTimer);
      state.query = els.search.value;
      els.clearSearch.hidden = !state.query;
      if (activeSuggestion >= 0 && suggestionItems[activeSuggestion]) {
        event.preventDefault();
        const targetId = suggestionItems[activeSuggestion].id;
        hideSuggestions();
        revealProduct(targetId);
      } else {
        hideSuggestions();
        renderResults();
      }
    } else if (event.key === "Escape") {
      if (!els.suggestions.hidden) {
        hideSuggestions();
      } else if (els.search.value) {
        els.search.value = "";
        state.query = "";
        els.clearSearch.hidden = true;
        renderResults();
      }
    }
  });

  els.suggestions.addEventListener("click", event => {
    const button = event.target.closest("[data-product-id]");
    if (button) {
      hideSuggestions();
      revealProduct(button.dataset.productId);
    }
  });

  els.clearSearch.addEventListener("click", () => {
    clearTimeout(searchTimer);
    state.query = "";
    els.search.value = "";
    els.clearSearch.hidden = true;
    hideSuggestions();
    renderResults({ keepScroll: true });
    els.search.focus();
  });

  els.quickChips.addEventListener("click", event => {
    const btn = event.target.closest("[data-quick]");
    if (!btn) return;
    const id = btn.dataset.quick;
    const chip = QUICK_CHIPS.find(c => c.id === id);
    if (!chip) return;
    if (state.quick.has(id)) {
      state.quick.delete(id);
    } else {
      if (chip.group) {
        QUICK_CHIPS.filter(c => c.group === chip.group).forEach(c => state.quick.delete(c.id));
      }
      state.quick.add(id);
    }
    syncQuickChips();
    renderResults();
  });

  els.sort.addEventListener("change", () => {
    state.sort = els.sort.value;
    renderResults({ keepScroll: true });
  });

  function toggleDetailSection(heading) {
    const sec = heading && heading.closest(".detail-section");
    if (!sec) return;
    const collapsed = sec.classList.toggle("is-collapsed");
    heading.setAttribute("aria-expanded", collapsed ? "false" : "true");
    if (!collapsed && sec.hasAttribute("data-yield-section")) {
      requestAnimationFrame(() => window.dispatchEvent(new Event("resize")));
    }
  }

  els.results.addEventListener("click", event => {
    const secToggle = event.target.closest("[data-sec-toggle]");
    if (secToggle) {
      event.preventDefault();
      toggleDetailSection(secToggle);
      return;
    }
    const act = event.target.closest("[data-act]");
    if (act) {
      event.preventDefault();
      event.stopPropagation();
      const pid = act.dataset.productId;
      if (act.dataset.act === "toggle") {
        toggleProduct(pid);
        const entry = els.results.querySelector(`[data-entry-id="${CSS.escape(pid)}"]`);
        if (entry && !entry.classList.contains("is-open")) {
          const headerH = document.querySelector(".site-header")?.offsetHeight || 74;
          const top = entry.getBoundingClientRect().top + window.scrollY - headerH - 8;
          if (top < window.scrollY) window.scrollTo({ top: Math.max(0, top), behavior: "instant" });
        }
      } else if (act.dataset.act === "compare") {
        toggleCompare(pid);
      } else if (act.dataset.act === "pin") {
        togglePin(pid);
      } else if (act.dataset.act === "copy") {
        const p = productById.get(pid);
        if (p) copyText(buildSummaryText(p), "已复制产品摘要");
      } else if (act.dataset.act === "share") {
        copyText(buildShareUrl(pid), "已复制产品直达链接");
      }
      return;
    }
    const card = event.target.closest(".product-card");
    if (card) toggleProduct(card.dataset.productId);
  });

  els.results.addEventListener("keydown", event => {
    if (event.key !== "Enter" && event.key !== " ") return;
    const secToggle = event.target.closest("[data-sec-toggle]");
    if (secToggle) {
      event.preventDefault();
      toggleDetailSection(secToggle);
      return;
    }
    const card = event.target.closest(".product-card");
    if (card && event.target === card) {
      event.preventDefault();
      toggleProduct(card.dataset.productId);
    }
  });

  els.loadMoreBtn.addEventListener("click", loadMore);

  els.activeFilters.addEventListener("click", event => {
    const chip = event.target.closest("[data-clear-filter]");
    if (!chip) return;
    const key = chip.dataset.clearFilter;
    if (key === "query") {
      state.query = "";
      els.search.value = "";
      els.clearSearch.hidden = true;
    } else if (key === "quick") {
      state.quick.delete(chip.dataset.clearValue);
      syncQuickChips();
    } else if (key === "onlyUnpinned") {
      state.onlyUnpinned = false;
    } else {
      const def = FILTER_DEFS.find(item => item.key === key);
      if (def) {
        selected[key].delete(chip.dataset.clearValue);
        syncField(def);
      }
    }
    renderResults({ keepScroll: true });
  });

  els.moreMenuBtn.addEventListener("click", event => {
    event.stopPropagation();
    closeMenus();
    const willOpen = els.moreMenu.hidden;
    els.moreMenu.hidden = !willOpen;
    els.moreMenuBtn.setAttribute("aria-expanded", String(willOpen));
  });
  els.moreMenu.addEventListener("click", () => closeMoreMenu());

  document.getElementById("resetFilters").addEventListener("click", resetAll);
  document.getElementById("emptyReset").addEventListener("click", resetAll);
  els.emptyIncludeOff.addEventListener("click", () => {
    selected.status.add("停售");
    const def = FILTER_DEFS.find(d => d.key === "status");
    if (def) syncField(def);
    renderResults({ keepScroll: true });
  });
  els.collapseAll.addEventListener("click", collapseAll);
  document.getElementById("addAllCompare").addEventListener("click", () => {
    batchAddCompare(lastMatches.map(m => m.product.id), "当前列表为空");
  });
  document.getElementById("addPinnedCompare").addEventListener("click", () => {
    batchAddCompare([...pinned], "还没有置顶任何产品");
  });
  document.getElementById("pinAll").addEventListener("click", pinAllVisible);
  document.getElementById("unpinAll").addEventListener("click", unpinAll);
  document.getElementById("onlyUnpinned").addEventListener("click", toggleOnlyUnpinned);
  document.getElementById("clearCompareTop").addEventListener("click", clearCompareList);

  els.mobileFilterToggle.addEventListener("click", () => {
    const open = els.filterPanel.classList.toggle("open");
    els.mobileFilterToggle.setAttribute("aria-expanded", String(open));
  });

  if (els.syncInfoBtn) els.syncInfoBtn.addEventListener("click", openSyncModal);
  if (els.footerSyncBtn) els.footerSyncBtn.addEventListener("click", openSyncModal);
  if (els.syncModalClose) els.syncModalClose.addEventListener("click", closeSyncModal);
  if (els.syncModal) {
    els.syncModal.addEventListener("click", event => {
      if (event.target === els.syncModal) closeSyncModal();
    });
  }

  document.addEventListener("click", event => {
    if (!event.target.closest(".search-shell")) hideSuggestions();
    if (!event.target.closest("#moreMenuWrap")) closeMoreMenu();
    closeMenus();
  });

  document.addEventListener("keydown", event => {
    if (event.key === "Escape") {
      closeMenus();
      closeMoreMenu();
      closeSyncModal();
      return;
    }
    if (event.key === "/" && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const tag = (document.activeElement && document.activeElement.tagName) || "";
      if (tag !== "INPUT" && tag !== "TEXTAREA" && tag !== "SELECT" && !document.activeElement?.isContentEditable) {
        event.preventDefault();
        if (state.view !== "list") switchView("list");
        els.search.focus();
        els.search.select();
      }
    }
  });

  window.addEventListener("resize", () => closeMenus());

  document.querySelectorAll(".view-btn").forEach(btn => {
    btn.addEventListener("click", () => switchView(btn.dataset.view));
  });
  const clearCmp = document.getElementById("clearCompare");
  if (clearCmp) clearCmp.addEventListener("click", clearCompareList);
  ["backToList", "compareGoList"].forEach(id => {
    const node = document.getElementById(id);
    if (node) node.addEventListener("click", () => switchView("list"));
  });

  // ── 对外 API ───────────────────────────────────────────────────────────────
  window.AppAPI = {
    switchView,
    syncCompareButtons,
    onCompareChange: () => writeUrlState(),
    toast,
    isPinned: id => pinned.has(id),
    togglePin,
    focusProduct(id) {
      switchView("list");
      requestAnimationFrame(() => revealProduct(id));
    },
  };

  // ── 启动初始化 ─────────────────────────────────────────────────────────────
  buildFilters();
  buildQuickChips();
  renderSyncInfo();
  if (window.CompareModule) window.CompareModule.bind();
  if (window.SimilarModule) window.SimilarModule.bind();

  const initial = readUrlState();
  FILTER_DEFS.forEach(syncField);
  syncQuickChips();
  syncToolbarState();

  if (initial.view === "compare") {
    renderResults({ keepScroll: true });
    switchView("compare");
  } else {
    renderResults({ keepScroll: true });
    if (initial.openId) {
      requestAnimationFrame(() => revealProduct(initial.openId, { instant: true }));
    }
  }
})();
