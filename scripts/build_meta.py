#!/usr/bin/env python3
"""公共数据读写、清洗、元数据生成与 index.html 版本注入工具。

目录约定：
  src/data/companies/<slug>.js   各保险公司产品清单（1 产品 1 行 JSON，支持 file:// 双击加载）
  src/data/index.js              收益率索引（window.YDATA_INDEX）
  src/data/p/<id>.js             单产品收益率/现价全表（按需懒加载）
  src/data/meta.js               站点同步时间、公司汇总、最近变更记录与资源版本号

新增其他上市寿险子公司时：
  1. 在 src/data/companies/ 下放入 <slug>.js（调用 save_company_js 生成或按同格式编写）
  2. 运行 python scripts/build_meta.py，自动更新 src/data/meta.js 与 index.html 脚本引用
"""
from __future__ import annotations

import hashlib
import json
import pathlib
import re
import unicodedata
from datetime import datetime, timezone, timedelta

BJ_TZ = timezone(timedelta(hours=8))
REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent

COMPANY_HEADER = (
    "/* 自动生成，请勿手工改动格式。由 scripts/sync_sunshine.py 或 scripts/build_meta.py 维护 */\n"
    "(function (list) {\n"
    "  window.PRODUCTS = (window.PRODUCTS || []).concat(list);\n"
    "})([\n"
)
COMPANY_FOOTER = "\n]);\n"

DISCLOSURE_URLS = {
    "阳光人寿": "https://www.sinosig.com/v/pilu?type=sx&tabIndex=10001_26",
}


def now_bj() -> datetime:
    return datetime.now(BJ_TZ)


def normalize_name(value: str | None) -> str:
    s = unicodedata.normalize("NFKC", str(value or "")).lower()
    return re.sub(r"[\s·•（）()\-—_、,，.。/\\]+", "", s)


def clean_linebreaks(text: str | None) -> str:
    if not text:
        return ""
    s = str(text).replace("\r\n", "\n").replace("\r", "\n")
    # 去掉中文字符之间因 PDF 折行产生的换行与多余空格
    s = re.sub(r"([\u4e00-\u9fff\uff00-\uffef])\s*\n\s*([\u4e00-\u9fff\uff00-\uffef])", r"\1\2", s)
    s = re.sub(r"([\u4e00-\u9fff])[ ]+([\u4e00-\u9fff])", r"\1\2", s)
    s = re.sub(r"\s*\n\s*", " ", s)
    return s.strip()


def product_sort_key(product: dict) -> tuple:
    pid = str(product.get("id") or "")
    m = re.match(r"^([A-Za-z]+)(\d+)$", pid)
    if m:
        return (m.group(1), int(m.group(2)), pid)
    return ("ZZZ", 0, pid)


def load_js_json(path: pathlib.Path, open_char: str = "["):
    text = path.read_text(encoding="utf-8")
    idx = text.index(open_char)
    obj, _ = json.JSONDecoder().raw_decode(text, idx)
    return obj


def load_company_js(path: pathlib.Path) -> list[dict]:
    if not path.exists():
        return []
    text = path.read_text(encoding="utf-8")
    m = re.search(r"\}\)\(\[", text)
    if m:
        obj, _ = json.JSONDecoder().raw_decode(text, m.end() - 1)
        return obj
    return load_js_json(path, "[")


def save_company_js(path: pathlib.Path, products: list[dict], header: str | None = None) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    ordered = sorted(products, key=product_sort_key)
    lines = [json.dumps(item, ensure_ascii=False, separators=(",", ":")) for item in ordered]
    content = (header or COMPANY_HEADER) + ",\n".join(lines) + COMPANY_FOOTER
    path.write_text(content, encoding="utf-8")


def infer_payment_details(method: str | None, period: str | None, existing: list[str] | None) -> list[str]:
    """仅基于明确出现的交费频次字样补全 paymentDetails，避免把「仅月交的3年期」误判为年交。"""
    found = list(dict.fromkeys(x for x in (existing or []) if x))
    m_txt = str(method or "")
    p_txt = str(period or "")
    # 排除「仅支持按月」类文本干扰，但方法里显式写「年交」则纳入
    if ("趸交" in m_txt or "一次性" in m_txt or "趸交" in p_txt or "一次性交清" in p_txt) and "趸交" not in found:
        found.append("趸交")
    if ("年交" in m_txt or "按年" in m_txt or "年交" in p_txt) and "年交" not in found:
        # 防止把「半年交」误匹配为「年交」
        if re.search(r"(?<!半)年交|按年", m_txt + " " + p_txt):
            found.append("年交")
    if "半年交" in m_txt + " " + p_txt and "半年交" not in found:
        found.append("半年交")
    if "季交" in m_txt + " " + p_txt and "季交" not in found:
        found.append("季交")
    if ("月交" in m_txt + " " + p_txt or "按月" in m_txt) and "月交" not in found:
        found.append("月交")
    order = ["趸交", "年交", "半年交", "季交", "月交"]
    return sorted(found, key=lambda x: order.index(x) if x in order else 99)


def infer_period_meta(period_text: str | None) -> tuple[list[str], list[str]]:
    """从保险期间文本推断 insurancePeriodTypes 和 periodBuckets。"""
    txt = str(period_text or "").strip()
    if not txt:
        return [], []
    types: list[str] = []
    buckets: list[str] = []
    if "终身" in txt:
        types.append("终身")
        buckets.append("长期")
    if re.search(r"至\s*(?:被保险人)?(?:年满)?\s*\d{1,3}\s*(?:周)?岁", txt):
        types.append("至指定年龄")
        ages = [int(m) for m in re.findall(r"(\d{1,3})\s*(?:周)?岁", txt)]
        if any(a >= 40 for a in ages):
            buckets.append("长期")
        elif any(a >= 10 for a in ages):
            buckets.append("中期")
    years = [int(m) for m in re.findall(r"(\d{1,3})\s*年", txt)]
    if years or re.search(r"\d+\s*(?:天|日|个?月)", txt):
        types.append("固定年限")
        if re.search(r"\d+\s*(?:天|日|个?月)", txt) or any(y <= 5 for y in years):
            buckets.append("短期")
        if any(6 <= y <= 20 for y in years):
            buckets.append("中期")
        if any(y > 20 for y in years):
            buckets.append("长期")
    if not types:
        types.append("其他")
    return list(dict.fromkeys(types)), list(dict.fromkeys(buckets))


def classify_product(name: str, risk_name: str, body_hint: str = "") -> tuple[str, str, str | None]:
    """根据产品名称与披露险种推断 (mainCategory, subcategory, hwType)。"""
    n = str(name or "")
    r = str(risk_name or "")
    is_health = "健康" in r or any(k in n for k in ("医疗", "重大疾病", "重疾", "防癌", "疾病", "护理", "失能", "住院", "门急诊", "特药"))
    is_accident = "意外" in r or "意外" in n

    if is_health and "年金" not in n and "两全" not in n and "终身寿" not in n and "定期寿" not in n:
        hw_type = "健康保险"
        if "重大疾病" in n or "重疾" in n:
            hw_type = "重大疾病"
        elif "护理" in n:
            hw_type = "护理保险"
        elif "医疗" in n or "门急诊" in n or "住院" in n or "特药" in n:
            hw_type = "医疗保险"
        elif "豁免" in n:
            hw_type = "豁免保费"
        return "保障型", "健康", hw_type

    if is_accident and "年金" not in n and "两全" not in n:
        hw_type = "综合意外"
        if "航空" in n:
            hw_type = "航空意外"
        elif "交通" in n or "驾乘" in n or "乘意" in n:
            hw_type = "交通意外"
        elif "团体" in n:
            hw_type = "团体意外"
        return "保障型", "意外伤害", hw_type

    if "投连" in n or "投资连结" in n:
        main = "投连"
    elif "万能" in n:
        main = "万能"
    elif "分红" in n:
        main = "分红"
    else:
        main = "传统固收"

    if "定期寿" in n:
        sub = "定期寿"
    elif "年金" in r or "年金" in n or "养老年金" in n:
        sub = "年金"
    elif "两全" in r or "两全" in n:
        sub = "两全"
    elif "终身寿" in n or "终身寿" in r:
        hint = body_hint or ""
        if any(k in hint for k in ("有效保险金额按", "有效保额", "递增", "基本保险金额每年增加")):
            sub = "增额终身寿"
        elif any(k in n for k in ("传世", "尊享", "定寿", "杠杆", "安康", "康盈")):
            sub = "杠杆终身寿"
        else:
            # 难以仅凭名称确定增额/杠杆时归入增额/杠杆的常见默认值或终身寿（在卡片清晰标示）
            sub = "终身寿"
    else:
        sub = "其他"
    return main, sub, None


def clean_sunshine_record(p: dict) -> dict:
    """规范化单条阳光人寿产品字段（不覆盖已有人工/脚本解析出的责任与现价）。"""
    p["company"] = p.get("company") or "阳光人寿"
    if not p.get("sourceListUrl"):
        p["sourceListUrl"] = DISCLOSURE_URLS["阳光人寿"]

    # 定期寿险归入「定期寿」而非「其他」
    if p.get("subcategory") == "其他" and "定期寿" in str(p.get("name") or ""):
        p["subcategory"] = "定期寿"

    bi = p.setdefault("basicInfo", {})
    if bi.get("age"):
        bi["age"] = clean_linebreaks(bi["age"])
    if bi.get("insurancePeriod"):
        bi["insurancePeriod"] = clean_linebreaks(bi["insurancePeriod"])
    if bi.get("paymentPeriod"):
        bi["paymentPeriod"] = clean_linebreaks(bi["paymentPeriod"])
    if bi.get("paymentMethod"):
        bi["paymentMethod"] = clean_linebreaks(bi["paymentMethod"])

    hw_meta = p.get("hwMeta")
    if isinstance(hw_meta, dict) and hw_meta.get("age"):
        hw_meta["age"] = clean_linebreaks(hw_meta["age"])

    bi["paymentDetails"] = infer_payment_details(
        bi.get("paymentMethod"), bi.get("paymentPeriod"), bi.get("paymentDetails")
    )

    if not bi.get("insurancePeriodTypes") and bi.get("insurancePeriod"):
        types, buckets = infer_period_meta(bi["insurancePeriod"])
        if types:
            bi["insurancePeriodTypes"] = types
        if buckets and not bi.get("periodBuckets"):
            bi["periodBuckets"] = buckets

    # 时间字段兜底：updatedAt 仅表示本条记录首次收录或最近检测到变更的日期
    coll_date = str(p.get("collectedAt") or "")[:10]
    if not p.get("updatedAt"):
        p["updatedAt"] = coll_date or str(p.get("disclosureDate") or "")
    if not p.get("firstSeenAt"):
        p["firstSeenAt"] = coll_date or str(p.get("disclosureDate") or "")
    return p


def load_existing_meta(repo_root: pathlib.Path) -> dict:
    meta_path = repo_root / "src" / "data" / "meta.js"
    if not meta_path.exists():
        return {}
    try:
        return load_js_json(meta_path, "{")
    except Exception:
        return {}


def compute_asset_version(repo_root: pathlib.Path, extra: str = "") -> str:
    h = hashlib.sha256()
    src = repo_root / "src"
    targets = sorted(
        list(src.glob("*.js"))
        + list(src.glob("*.css"))
        + [src / "data" / "index.js"]
        + list((src / "data" / "companies").glob("*.js"))
    )
    for t in targets:
        if t.exists():
            h.update(t.relative_to(repo_root).as_posix().encode("utf-8"))
            h.update(t.read_bytes())
    h.update(extra.encode("utf-8"))
    day = now_bj().strftime("%Y%m%d")
    return f"{day}-{h.hexdigest()[:8]}"


def update_index_html(repo_root: pathlib.Path, company_files: list[str], version: str) -> None:
    idx_path = repo_root / "index.html"
    if not idx_path.exists():
        return
    html = idx_path.read_text(encoding="utf-8")

    # 替换公司数据脚本区块
    start_mark = "<!-- COMPANY_DATA_SCRIPTS:START -->"
    end_mark = "<!-- COMPANY_DATA_SCRIPTS:END -->"
    if start_mark in html and end_mark in html:
        script_lines = "\n".join(
            f'  <script src="src/data/companies/{fname}?v={version}"></script>'
            for fname in company_files
        )
        html = re.sub(
            re.escape(start_mark) + r"[\s\S]*?" + re.escape(end_mark),
            f"{start_mark}\n{script_lines}\n  {end_mark}",
            html,
        )

    # 统一更新 src/ 资源的 ?v= 版本号（不含外部 URL）
    html = re.sub(r'((?:src|href)="src/[^"?]+)\?v=[^"]*"', rf'\1?v={version}"', html)
    idx_path.write_text(html, encoding="utf-8")


def rebuild_meta_and_index(
    repo_root: pathlib.Path = REPO_ROOT,
    last_sync_at: str | None = None,
    sync_status: str | None = None,
    sync_source: str | None = None,
    change_entry: dict | None = None,
) -> dict:
    comp_dir = repo_root / "src" / "data" / "companies"
    files = sorted(comp_dir.glob("*.js"), key=lambda p: (0 if p.stem == "sunshine" else 1, p.name))

    prev = load_existing_meta(repo_root)
    yield_index_path = repo_root / "src" / "data" / "index.js"
    y_has = {}
    if yield_index_path.exists():
        y_has = (load_js_json(yield_index_path, "{") or {}).get("has") or {}

    companies: dict[str, dict] = {}
    total = 0
    total_on_sale = 0
    total_yield = 0
    latest_disclosure = ""
    latest_updated = ""

    for f in files:
        items = load_company_js(f)
        for p in items:
            cname = p.get("company") or "阳光人寿"
            info = companies.setdefault(
                cname,
                {
                    "slug": f.stem,
                    "file": f"src/data/companies/{f.name}",
                    "count": 0,
                    "onSaleCount": 0,
                    "offSaleCount": 0,
                    "yieldCount": 0,
                    "latestDisclosureDate": "",
                    "latestUpdatedAt": "",
                    "disclosureUrl": p.get("sourceListUrl") or DISCLOSURE_URLS.get(cname, ""),
                },
            )
            info["count"] += 1
            total += 1
            if p.get("status") == "在售":
                info["onSaleCount"] += 1
                total_on_sale += 1
            else:
                info["offSaleCount"] += 1
            if y_has.get(p.get("id")):
                info["yieldCount"] += 1
                total_yield += 1
            dd = str(p.get("disclosureDate") or "")
            if dd and dd > info["latestDisclosureDate"]:
                info["latestDisclosureDate"] = dd
            if dd and dd > latest_disclosure:
                latest_disclosure = dd
            ua = str(p.get("updatedAt") or "")
            if ua and ua > info["latestUpdatedAt"]:
                info["latestUpdatedAt"] = ua
            if ua and ua > latest_updated:
                latest_updated = ua
            if not info["disclosureUrl"] and p.get("sourceListUrl"):
                info["disclosureUrl"] = p["sourceListUrl"]

    recent = list(prev.get("recentChanges") or [])
    if change_entry:
        recent.insert(0, change_entry)
        recent = recent[:15]

    has_change = bool(
        change_entry
        and (
            change_entry.get("added", 0)
            or change_entry.get("statusChanged", 0)
            or change_entry.get("updated", 0)
        )
    )
    now_str = last_sync_at or prev.get("lastSyncAt") or now_bj().strftime("%Y-%m-%d %H:%M")
    last_change_at = now_str if has_change else (prev.get("lastDataChangeAt") or latest_updated or now_str)

    version = compute_asset_version(repo_root, extra=now_str + "|" + last_change_at)

    meta = {
        "version": version,
        "timezone": "Asia/Shanghai",
        "lastSyncAt": now_str,
        "lastDataChangeAt": last_change_at,
        "syncStatus": sync_status or prev.get("syncStatus") or "ok",
        "syncSource": sync_source or prev.get("syncSource") or "阳光人寿公开信息披露",
        "totalCount": total,
        "onSaleCount": total_on_sale,
        "yieldCount": total_yield,
        "latestDisclosureDate": latest_disclosure,
        "companies": companies,
        "recentChanges": recent,
    }

    meta_path = repo_root / "src" / "data" / "meta.js"
    meta_js = (
        "/* 自动生成，由 scripts/build_meta.py 维护 */\n"
        "window.SITE_META = "
        + json.dumps(meta, ensure_ascii=False, indent=2)
        + ";\n"
    )
    meta_path.write_text(meta_js, encoding="utf-8")
    update_index_html(repo_root, [f.name for f in files], version)
    return meta


if __name__ == "__main__":
    m = rebuild_meta_and_index(REPO_ROOT)
    print(
        f"Rebuilt meta.js: version={m['version']} total={m['totalCount']} "
        f"onSale={m['onSaleCount']} yield={m['yieldCount']} latestDisclosure={m['latestDisclosureDate']}"
    )
