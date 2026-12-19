#!/usr/bin/env python3
"""从阳光人寿官方公开信息披露页面同步产品目录与更新时间。

特点：
  - 采用「低频、增量、礼貌限速」策略，尽量减少对阳光人寿官网的请求量：
    · incremental（日常默认）：仅浏览最新 1–3 页（约 30–90 条），遇超过回看窗口即停；
    · on-sale（每周）：仅浏览「在售」列表（约 8 页）；
    · full（每月/手动）：慢速浏览全量列表（约 33 页）。
  - 翻页与 PDF 下载之间加入随机礼貌间隔（默认翻页 4–9 秒、PDF 4–8 秒），不做任何指纹伪装、代理轮换或验证码绕过。
  - 遇可见验证码、拦截提示或 HTTP 403/429/5xx 立即熔断退出、不重试、不覆盖本地数据。
  - 完整保留已有产品的编号、精算测算/现价文件（src/data/p/YG*.js）、责任摘要与分类依据。
  - 仅在产品状态、披露日期或 4 类 PDF 链接真实变化时更新该条记录的 updatedAt；无变动时不改写 sunshine.js，保持 git diff 极小。
  - 可选使用 pypdf 对新上架的在售产品提取基础投保参数（默认单次最多 3 份，分散拉取）。

用法：
  python scripts/sync_sunshine.py                        # 日常增量（1–3 页，最多解析 3 份新 PDF）
  python scripts/sync_sunshine.py --mode on-sale         # 核对全部在售（约 8 页）
  python scripts/sync_sunshine.py --mode full            # 全量核对（约 33 页，默认间隔 4–9 秒）
  python scripts/sync_sunshine.py --dry-run              # 仅试跑并打印差异，不修改任何文件
  python scripts/sync_sunshine.py --rebuild-meta         # 不联网，仅重算 meta.js 与 index.html 版本号
"""
from __future__ import annotations

import argparse
import io
import json
import logging
import pathlib
import random
import re
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timedelta
from typing import Any
from urllib.parse import urlparse

logging.getLogger("pypdf").setLevel(logging.ERROR)

REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))

from build_meta import (  # noqa: E402
    clean_linebreaks,
    clean_sunshine_record,
    classify_product,
    infer_payment_details,
    infer_period_meta,
    load_company_js,
    normalize_name,
    now_bj,
    product_sort_key,
    rebuild_meta_and_index,
    save_company_js,
)

DISCLOSURE_URL = "https://www.sinosig.com/v/pilu?type=sx&tabIndex=10001_26"
SUNSHINE_FILE = REPO_ROOT / "src" / "data" / "companies" / "sunshine.js"
PDF_VIEWER_PREFIX = "https://www.sinosig.com/c/assert/pdfjs/web/viewer.html?file="

def map_doc_key(info_name: str) -> str | None:
    s = str(info_name or "").strip()
    if "条款" in s and "往期" not in s:
        return "terms"
    if "费率" in s:
        return "rates"
    if "现价" in s or "现金价值" in s:
        return "cash_values"
    if "说明" in s or "简介" in s:
        return "brochure"
    return None


DOC_LABELS = {
    "terms": "条款",
    "rates": "费率表",
    "cash_values": "现价全表",
    "brochure": "产品说明书",
}


def launch_browser(pw):
    """优先用 Playwright 自带 Chromium；本机 Windows 若未下载则回退到 Edge/Chrome。"""
    errors = []
    for kwargs in (
        {"headless": True},
        {"headless": True, "channel": "msedge"},
        {"headless": True, "channel": "chrome"},
    ):
        try:
            b = pw.chromium.launch(**kwargs)
            print(f"[browser] launched with {kwargs}")
            return b
        except Exception as exc:
            errors.append(f"{kwargs}: {str(exc).splitlines()[0][:120]}")
    raise RuntimeError("无法启动浏览器：\n" + "\n".join(errors))


class SyncBlockedError(RuntimeError):
    """遇到限流（403/429）、服务端异常或验证码/访问受限时触发，立即熔断且不重试。"""


def polite_pause(min_s: float, max_s: float, label: str = "") -> None:
    lo = max(1.0, float(min_s))
    hi = max(lo, float(max_s))
    sec = random.uniform(lo, hi)
    if label:
        print(f"[pace] {label}: wait {sec:.1f}s")
    time.sleep(sec)


def check_page_blocked(page, blocked_hits: list[str]) -> None:
    if blocked_hits:
        raise SyncBlockedError(
            f"官网返回异常状态（{blocked_hits[0]}），已立即熔断停止，未重试且未覆盖本地数据。"
        )
    check = page.evaluate(
        """() => {
          const captchas = [...document.querySelectorAll('[id*="captcha"], [class*="captcha"]')]
            .filter(e => e.offsetParent !== null && e.getBoundingClientRect().height > 20).length;
          const txt = (document.body && document.body.innerText || '').slice(0, 1500);
          const kw = ['访问过于频繁', '请完成安全验证', '您的访问受限', '请求过于频繁', '系统检测到异常访问']
            .find(k => txt.includes(k)) || '';
          return { captchas, kw };
        }"""
    )
    if check["captchas"] > 0 or check["kw"]:
        reason = check["kw"] or "可见验证码"
        raise SyncBlockedError(
            f"检测到访问限制（{reason}），已立即熔断停止，未重试且未覆盖本地数据。"
        )


def fetch_disclosure_rows(
    mode: str = "incremental",
    min_delay: float = 4.0,
    max_delay: float = 9.0,
    max_pages: int | None = None,
    cutoff_date: str = "",
) -> tuple[int, list[dict[str, Any]], int]:
    """返回 (reported_total, rows, pages_fetched)。"""
    from playwright.sync_api import sync_playwright

    with sync_playwright() as pw:
        browser = launch_browser(pw)
        try:
            ctx = browser.new_context(viewport={"width": 1280, "height": 900}, locale="zh-CN")
            page = ctx.new_page()
            blocked_hits: list[str] = []
            diag_events: list[str] = []

            def on_response(resp) -> None:
                try:
                    u = resp.url
                    host = (urlparse(u).hostname or "").lower()
                    if not host.endswith("sinosig.com"):
                        return
                    if "/sensors/" in u or "favicon" in u:
                        return
                    st = resp.status
                    if (st >= 400 or any(k in u for k in ("/v/pilu", "webLifeProductInfo", "/js/index."))) and len(diag_events) < 20:
                        diag_events.append(f"HTTP {st} {u[:100]}")
                    if st in (403, 405, 429) or (500 <= st <= 599 and ("/webLifeProductInfo/" in u or "/v/pilu" in u)):
                        blocked_hits.append(f"HTTP {st} {u[:80]}")
                except Exception:
                    pass

            def on_request_failed(req) -> None:
                try:
                    u = req.url
                    host = (urlparse(u).hostname or "").lower()
                    if host.endswith("sinosig.com") and len(diag_events) < 20:
                        diag_events.append(f"FAIL {req.failure} {u[:100]}")
                except Exception:
                    pass

            page.on("response", on_response)
            page.on("requestfailed", on_request_failed)

            page.goto(DISCLOSURE_URL, wait_until="domcontentloaded", timeout=45000)
            polite_pause(2.0, 3.0, "after domcontentloaded")
            check_page_blocked(page, blocked_hits)
            try:
                page.wait_for_selector(".el-table tbody tr", timeout=45000)
            except Exception:
                check_page_blocked(page, blocked_hits)
                try:
                    title = page.title()
                    body = re.sub(r"\s+", " ", (page.inner_text("body") or ""))[:240]
                except Exception:
                    title, body = "?", "?"
                print(f"[diag] url={page.url} title={title!r}")
                print(f"[diag] events={diag_events}")
                print(f"[diag] body={body!r}")
                raise
            polite_pause(1.5, 3.0, "initial load")
            check_page_blocked(page, blocked_hits)

            # on-sale 模式：点击一次「在售」筛选，减少总翻页数
            if mode == "on-sale":
                zais = page.get_by_text("在售", exact=True).first
                zais.scroll_into_view_if_needed(timeout=5000)
                zais.click(timeout=5000)
                polite_pause(2.0, 4.0, "filter on-sale")
                check_page_blocked(page, blocked_hits)

            # 读取总数
            total_text = page.locator(".el-pagination__total").first.inner_text(timeout=10000)
            m_total = re.search(r"(\d+)", total_text)
            total = int(m_total.group(1)) if m_total else 0
            print(f"[fetch] mode={mode}, reported total={total} ({total_text.strip()})")
            min_expected = 50 if mode == "on-sale" else 200
            if total < min_expected:
                raise RuntimeError(f"官网返回总数异常（{total} < {min_expected}），拒绝覆盖现有数据。")

            # 切到 30 条/页以减少总请求次数
            page_size = 10
            try:
                sel = page.locator(".el-pagination__sizes .el-select").first
                sel.scroll_into_view_if_needed(timeout=3000)
                sel.click(timeout=3000)
                time.sleep(random.uniform(0.5, 1.0))
                opt30 = page.locator(".el-select-dropdown__item:visible", has_text="30条/页").first
                if opt30.count() > 0:
                    opt30.click(timeout=3000)
                    page.wait_for_function(
                        "() => document.querySelectorAll('.el-table tbody tr').length >= 20",
                        timeout=15000,
                    )
                    polite_pause(1.8, 3.5, "switch 30/page")
                    check_page_blocked(page, blocked_hits)
                    page_size = 30
                    print("[fetch] switched to 30/page")
            except SyncBlockedError:
                raise
            except Exception as exc:
                print(f"[fetch] keep default 10/page ({str(exc).splitlines()[0][:80]})")

            rows: list[dict[str, Any]] = []
            seen_keys: set[str] = set()
            dup_samples: list[str] = []
            expected_pages = (total + page_size - 1) // page_size
            default_cap = 3 if mode == "incremental" else (expected_pages + 2)
            limit_pages = min(max_pages if max_pages is not None else default_cap, expected_pages + 2)
            pages_fetched = 0

            for page_no in range(1, limit_pages + 1):
                check_page_blocked(page, blocked_hits)
                batch = page.evaluate(
                    """() => {
                      const tbl = document.querySelector('.el-table');
                      const vdata = (tbl && tbl.__vue__ && Array.isArray(tbl.__vue__.data)) ? tbl.__vue__.data : [];
                      const trs = [...document.querySelectorAll('.el-table tbody tr')];
                      return vdata.map((item, i) => {
                        const tds = trs[i] ? [...trs[i].querySelectorAll('td')].map(td => td.innerText.trim()) : [];
                        return { raw: item, statusText: tds[4] || '' };
                      });
                    }"""
                )
                if not batch:
                    raise RuntimeError(f"第 {page_no} 页未读取到表格 Vue 数据，页面结构可能已变更。")

                pages_fetched += 1
                first_sig = (
                    f"{batch[0]['raw'].get('productCode','')}|{batch[0]['raw'].get('productName','')}"
                )
                added_in_page = 0
                page_dates: list[str] = []
                for entry in batch:
                    raw = entry["raw"]
                    code = str(raw.get("productCode") or "").strip()
                    name = str(raw.get("productName") or "").strip()
                    if not name:
                        continue
                    rel = str(raw.get("releaseTime") or "").strip()[:10]
                    if rel:
                        page_dates.append(rel)
                    key = f"{code}|{normalize_name(name)}" if code else normalize_name(name)
                    if key in seen_keys:
                        if len(dup_samples) < 8:
                            dup_samples.append(f"p{page_no}:{code}:{name[:20]}:{rel}")
                        continue
                    seen_keys.add(key)
                    rows.append({"raw": raw, "statusText": entry.get("statusText") or ""})
                    added_in_page += 1

                oldest_on_page = min(page_dates) if page_dates else ""
                print(
                    f"[fetch] page {page_no}/{limit_pages} (total_pages={expected_pages}): "
                    f"+{added_in_page}, acc={len(rows)}, oldest={oldest_on_page or '-'}"
                )

                # incremental 模式：本页最晚已越过回看截止日即可温和收手
                if mode == "incremental" and cutoff_date and oldest_on_page and oldest_on_page < cutoff_date:
                    print(f"[fetch] reached cutoff {cutoff_date} on page {page_no}, stopping early")
                    break

                if page_no >= limit_pages or len(rows) >= total:
                    break

                next_btn = page.locator(".el-pagination button.btn-next").first
                if next_btn.get_attribute("disabled") is not None:
                    break

                polite_pause(min_delay, max_delay, f"before page {page_no + 1}")
                check_page_blocked(page, blocked_hits)
                next_btn.scroll_into_view_if_needed(timeout=5000)
                next_btn.click(timeout=5000)
                try:
                    page.wait_for_function(
                        """(prevSig) => {
                          const tbl = document.querySelector('.el-table');
                          const d = tbl && tbl.__vue__ && tbl.__vue__.data;
                          if (!d || !d.length) return false;
                          return `${d[0].productCode || ''}|${d[0].productName || ''}` !== prevSig;
                        }""",
                        arg=first_sig,
                        timeout=15000,
                    )
                except Exception:
                    check_page_blocked(page, blocked_hits)
                    raise RuntimeError(f"翻到第 {page_no + 1} 页超时，已停止且未重试（不会覆盖本地数据）。")

            print(
                f"[fetch] finished: mode={mode}, pages={pages_fetched}, "
                f"unique_rows={len(rows)}/{total}, dup_samples={dup_samples[:3]}"
            )
            if mode == "full" and len(rows) < int(total * 0.85):
                raise RuntimeError(f"全量抓取数量不足（{len(rows)}/{total}），拒绝覆盖现有数据。")
            if mode == "on-sale" and len(rows) < int(total * 0.80):
                raise RuntimeError(f"在售抓取数量不足（{len(rows)}/{total}），拒绝覆盖现有数据。")
            if mode == "incremental" and len(rows) < min(total, 10):
                raise RuntimeError(f"增量抓取数量异常（{len(rows)}），拒绝覆盖现有数据。")
            return total, rows, pages_fetched
        finally:
            browser.close()


def guess_file_type(url: str) -> str:
    low = url.lower().split("?")[0]
    for ext in ("pdf", "xlsx", "xls", "docx", "doc", "zip"):
        if low.endswith("." + ext):
            return ext
    return "pdf"


def build_documents(raw: dict[str, Any], prev_docs: dict[str, Any] | None, now_iso: str) -> dict[str, Any]:
    prev = prev_docs or {}
    docs: dict[str, Any] = {}
    info_map: dict[str, list[dict]] = {}
    for block in raw.get("infoList") or []:
        iname = str(block.get("infoName") or "").strip()
        key = map_doc_key(iname)
        if not key:
            continue
        flist = [f for f in (block.get("fileList") or []) if f and f.get("url")]
        if flist and key not in info_map:
            info_map[key] = flist

    for key in ("terms", "rates", "cash_values", "brochure"):
        flist = info_map.get(key)
        old = prev.get(key) or {}
        if flist:
            url = str(flist[0]["url"]).strip()
            if url.startswith("//"):
                url = "https:" + url
            elif url.startswith("/"):
                url = "https://www.sinosig.com" + url
            ftype = guess_file_type(url)
            captured = old.get("sourceCapturedAt") if old.get("fileUrl") == url else now_iso
            entry = {
                "available": True,
                "fileType": ftype,
                "fileUrl": url,
                "label": DOC_LABELS[key],
                "sourceCapturedAt": captured or now_iso,
            }
            if ftype == "pdf":
                entry["viewerUrl"] = PDF_VIEWER_PREFIX + url
            docs[key] = entry
        else:
            docs[key] = {"available": False, "label": DOC_LABELS[key]}

    # 往期版本
    prev_terms = ((raw.get("previousTermsResult") or {}).get("previousTerms")) or []
    if prev_terms or prev.get("history"):
        old_h = prev.get("history") or {}
        docs["history"] = {
            "available": True,
            "externalNotice": True,
            "fileType": "pdf",
            "fileUrl": DISCLOSURE_URL,
            "label": "往期版本",
            "sourceCapturedAt": old_h.get("sourceCapturedAt") or now_iso,
        }
    return docs


def core_doc_urls(docs: dict[str, Any] | None) -> tuple[str, ...]:
    d = docs or {}
    return tuple(str((d.get(k) or {}).get("fileUrl") or "") for k in ("terms", "rates", "cash_values", "brochure"))


def _trim_pdf_val(val: str) -> str:
    s = clean_linebreaks(val)
    # 去掉前导页码（如 "7-3 "）与章节/条目尾巴（如 "4.保单贷款..."、"3.4 交费期间..."）
    s = re.sub(r"^\d+\s*[-–—]\s*\d+\s+", "", s)
    s = re.split(
        r"\s*\d+(?:\.\d+)*\s*[、.．](?=\s*[\u4e00-\u9fff])|\s+\d+(?:\.\d+)?\s+(?=[\u4e00-\u9fff]{2})|\s*第[一二三四五六七八九十\d]+条|[。；;]",
        s,
    )[0]
    s = re.sub(r"(?:，|,)?\s*(?:且须符合.*$|且$|(?:\d+-\d+)?投保当时我们的规定.*$|由您(?:在投保时)?与我们约定.*$|并(?:在|由|且).*$|并$|自(?:本|保险)合同生效日[^，。]*$)", "", s)
    s = re.sub(r"\s*([（(])", r"\1", s)
    s = re.sub(r"([）)])\s*", r"\1", s)
    s = re.sub(r"\s+\d{1,2}$", "", s)
    return s.strip(" ：:，,、。")


def _normalize_zh_num_spaces(s: str) -> str:
    return re.sub(r"(?<=[\u4e00-\u9fff])\s+(?=\d)|(?<=\d)\s+(?=[\u4e00-\u9fff])", "", s)


def parse_pdf_basic_info(url: str) -> dict[str, str]:
    """用 pypdf 从产品说明书/条款前几页保守提取基础投保参数。"""
    from pypdf import PdfReader

    req = urllib.request.Request(
        url,
        headers={
            "Accept": "application/pdf,*/*;q=0.8",
            "Accept-Language": "zh-CN,zh;q=0.9",
            "Referer": DISCLOSURE_URL,
        },
    )
    with urllib.request.urlopen(req, timeout=20) as resp:
        data = resp.read(6 * 1024 * 1024)  # 上限 6MB，防止下载超大 PDF

    reader = PdfReader(io.BytesIO(data))
    pages_txt = []
    for pg in reader.pages[:6]:
        try:
            pages_txt.append(pg.extract_text() or "")
        except Exception:
            continue
    raw_text = "\n".join(pages_txt)
    # 保留换行边界，仅修补同行中文与数字之间的多余空格
    lines = [_normalize_zh_num_spaces(re.sub(r"[ \t]+", " ", ln).strip()) for ln in raw_text.splitlines()]
    text = "\n".join(ln for ln in lines if ln)
    flat = _normalize_zh_num_spaces(clean_linebreaks(raw_text))
    if len(flat) < 60:
        return {}

    out: dict[str, str] = {"_hint": flat[:2500]}

    # 投保年龄（跳过“投保年龄指……”这类名词释义）
    for m in re.finditer(
        r"投保年龄(?:范围)?\s*(?:为|是|：|:)\s*([^\n。；;]{4,85})",
        flat,
    ):
        val = _trim_pdf_val(m.group(1))
        if any(bad in val for bad in ("指投保时", "以周岁", "计算")):
            continue
        if re.search(r"\d+\s*周岁", val) and 4 <= len(val) <= 65:
            out["age"] = val
            break
    if "age" not in out:
        for m in re.finditer(
            r"(?:凡|接受的被保险人的投保年龄范围为)\s*(出生满?\d+[天日]?(?:以上)?[^\n。；;]{0,25}?\d+\s*周岁[^\n。；;]{0,15})",
            flat,
        ):
            val = _trim_pdf_val(m.group(1))
            if 4 <= len(val) <= 65:
                out["age"] = val
                break

    # 保险期间（跳过“保险期间届满”“保险期间内”）
    for m in re.finditer(
        r"保险期间\s*(?:(?:自(?:本|保险)合同生效日[^，。]{0,12}[，,])?\s*(?:分为|为|：|:))?\s*([^\n。；;]{2,80})",
        text,
    ):
        cand = m.group(1).strip()
        if re.match(r"^(?:届满|内|前|后|的|由您|以|及|与|不|可)", cand) and not cand.startswith(("保险合同", "本合同")):
            continue
        cand = re.sub(r"^(?:(?:本|保险)合同的保险期间(?:自[^，。]{0,16}[，,])?(?:分为|为)?|被保险人)", "", cand).strip()
        val = _trim_pdf_val(cand)
        if not val or not re.search(r"终身|\d+\s*(?:周岁|年|个月|天|日)", val):
            continue
        if any(bad in val for bad in ("届满", "给付", "若被保险人", "承担")):
            continue
        val = re.sub(r"(首个保单周年日)零$", r"\1零时止", val)
        if len(val) <= 55:
            out["insurancePeriod"] = val
            break

    # 交费期间
    for m in re.finditer(
        r"(?:\d+(?:\.\d+)?\s*)?[交缴]费期间\s*(?:分为|为|：|:|(?=(?:趸交|一次性|\d+年)))\s*([^\n。；;]{2,90})",
        text,
    ):
        cand = re.sub(r"^(?:(?:本|保险)合同的[交缴]费期间(?:分为|为))", "", m.group(1).strip())
        val = _trim_pdf_val(cand)
        if re.search(r"趸交|一次性|\d+\s*年|交至\d+", val) and not any(bad in val for bad in ("内", "后", "由您")):
            if len(val) <= 75:
                out["paymentPeriod"] = val
                break

    # 交费方式
    for m in re.finditer(
        r"(?:\d+(?:\.\d+)?\s*)?[交缴]费方式\s*(?:分为|为|：|:|(?=(?:趸交|年交|半年交|季交|月交|一次性)))\s*([^\n。；;]{2,60})",
        text,
    ):
        cand = re.sub(r"^(?:(?:本|保险)合同的[交缴]费方式(?:分为|为))", "", m.group(1).strip())
        val = _trim_pdf_val(cand)
        if re.search(r"趸交|年交|半年交|季交|月交|一次性", val) and not any(bad in val for bad in ("内", "的约定")):
            if len(val) <= 45:
                out["paymentMethod"] = val
                break

    # 等待期（健康险）
    m_wait = re.search(r"等待期\s*(?:为|：|:)?\s*(\d{1,3})\s*[日天]", flat)
    if m_wait:
        out["waiting"] = m_wait.group(1)

    return out


MODE_LABELS = {
    "incremental": "增量",
    "on-sale": "在售核对",
    "full": "全量",
}


def compute_cutoff_date(existing: list[dict], lookback_days: int) -> str:
    dates = [str(p.get("disclosureDate") or "")[:10] for p in existing if p.get("disclosureDate")]
    if not dates or lookback_days <= 0:
        return ""
    try:
        latest = datetime.strptime(max(dates), "%Y-%m-%d")
        return (latest - timedelta(days=lookback_days)).strftime("%Y-%m-%d")
    except ValueError:
        return ""


def sync(
    mode: str = "incremental",
    parse_pdfs: int = 3,
    min_delay: float = 4.0,
    max_delay: float = 9.0,
    max_pages: int | None = None,
    lookback_days: int = 30,
    dry_run: bool = False,
) -> None:
    now = now_bj()
    today = now.strftime("%Y-%m-%d")
    now_str = now.strftime("%Y-%m-%d %H:%M")
    now_iso = now.isoformat(timespec="seconds")

    existing = load_company_js(SUNSHINE_FILE)
    print(f"[sync] loaded {len(existing)} existing Sunshine records (mode={mode})")
    cutoff = compute_cutoff_date(existing, lookback_days) if mode == "incremental" else ""
    if cutoff:
        print(f"[sync] incremental lookback cutoff: {cutoff} ({lookback_days}d before latest known)")

    _, remote_rows, pages_fetched = fetch_disclosure_rows(
        mode=mode,
        min_delay=min_delay,
        max_delay=max_delay,
        max_pages=max_pages,
        cutoff_date=cutoff,
    )

    by_code: dict[str, dict] = {}
    by_name: dict[str, list[dict]] = {}
    max_num = 0
    for p in existing:
        m = re.match(r"^YG(\d+)$", str(p.get("id") or ""))
        if m:
            max_num = max(max_num, int(m.group(1)))
        code = str(p.get("productCode") or "").strip().upper()
        if code:
            by_code[code] = p
        by_name.setdefault(normalize_name(p.get("name")), []).append(p)

    matched_ids: set[str] = set()
    added_list: list[dict] = []
    status_changed: list[str] = []
    updated_list: list[str] = []
    enriched_codes = 0
    new_candidates: list[tuple[dict, str]] = []

    for entry in remote_rows:
        raw = entry["raw"]
        name = str(raw.get("productName") or "").strip()
        code = str(raw.get("productCode") or "").strip()
        code_u = code.upper()
        status_text = entry["statusText"]
        sale_val = raw.get("saleStatus")
        if "在售" in status_text:
            status = "在售"
        elif "停售" in status_text:
            status = "停售"
        else:
            status = "在售" if str(sale_val) == "1" else "停售"

        target = None
        if code_u and code_u in by_code and by_code[code_u]["id"] not in matched_ids:
            target = by_code[code_u]
        else:
            cands = [c for c in by_name.get(normalize_name(name), []) if c["id"] not in matched_ids]
            if cands:
                target = cands[0]

        release = str(raw.get("releaseTime") or "").strip()[:10]
        risk_name = str(raw.get("riskName") or "").strip()
        lvl = str(raw.get("productLvl") or "").strip()

        if target is not None:
            matched_ids.add(target["id"])
            old_status = target.get("status")
            old_date = str(target.get("disclosureDate") or "")
            old_urls = core_doc_urls(target.get("documents"))
            new_docs = build_documents(raw, target.get("documents"), now_iso)
            new_urls = core_doc_urls(new_docs)

            meaningful = False
            if code and not target.get("productCode"):
                target["productCode"] = code
                enriched_codes += 1
            elif code and target.get("productCode") != code:
                target["productCode"] = code
                meaningful = True

            if risk_name and not target.get("insuranceType"):
                target["insuranceType"] = risk_name
            if lvl and not target.get("disclosureClass"):
                target["disclosureClass"] = lvl

            if old_status != status:
                target["status"] = status
                target["updatedAt"] = today
                target["collectedAt"] = now_iso
                target["lastChangeType"] = "status"
                status_changed.append(f"{name}（{old_status}→{status}）")
                meaningful = True

            diff_reasons = []
            if release and release != old_date:
                diff_reasons.append(f"date {old_date}->{release}")
                target["disclosureDate"] = release
                meaningful = True
            if new_urls != old_urls:
                changed_keys = [k for k, o, n in zip(("terms", "rates", "cash_values", "brochure"), old_urls, new_urls) if o != n]
                diff_reasons.append("docs:" + ",".join(changed_keys))
                target["documents"] = new_docs
                meaningful = True
            elif new_docs.keys() != (target.get("documents") or {}).keys():
                target["documents"] = new_docs

            if meaningful and old_status == status:
                target["updatedAt"] = today
                target["collectedAt"] = now_iso
                target["lastChangeType"] = "updated"
                updated_list.append(name)
                if len(updated_list) <= 8:
                    print(f"[diff] {target['id']} {name}: {', '.join(diff_reasons)}")
        else:
            new_candidates.append((raw, status))

    # 新产品按披露日期倒序、代码升序分配稳定 YG 编号
    new_candidates.sort(
        key=lambda item: (str(item[0].get("releaseTime") or ""), str(item[0].get("productCode") or "")),
        reverse=True,
    )
    for raw, status in new_candidates:
        max_num += 1
        pid = f"YG{max_num:03d}"
        name = str(raw.get("productName") or "").strip()
        code = str(raw.get("productCode") or "").strip()
        risk_name = str(raw.get("riskName") or "").strip()
        lvl = str(raw.get("productLvl") or "").strip()
        release = str(raw.get("releaseTime") or "").strip()[:10]
        main_cat, sub_cat, hw_type = classify_product(name, risk_name)
        docs = build_documents(raw, None, now_iso)

        rec: dict[str, Any] = {
            "id": pid,
            "productCode": code,
            "company": "阳光人寿",
            "name": name,
            "insuranceType": risk_name,
            "disclosureClass": lvl,
            "status": status,
            "disclosureDate": release,
            "sourceListUrl": DISCLOSURE_URL,
            "collectedAt": now_iso,
            "firstSeenAt": today,
            "updatedAt": today,
            "lastChangeType": "added",
            "syncMode": "catalog",
            "mainCategory": main_cat,
            "subcategory": sub_cat,
            "basicInfo": {
                "age": "",
                "insurancePeriod": "",
                "insurancePeriodTypes": [],
                "periodBuckets": [],
                "paymentMethod": "",
                "paymentPeriod": "",
                "paymentDetails": [],
            },
            "responsibilities": [],
            "documents": docs,
        }
        if hw_type:
            rec["hwType"] = hw_type
            rec["hwMeta"] = {}
            rec["coverage"] = []
            rec["yieldNote"] = "健康险 / 意外险按「赔什么、赔多少」解读，不适用现金价值与年化收益率分析。"
        elif main_cat == "万能":
            rec["yieldNote"] = "万能型产品收益取决于实际结算利率，不适用基于现价表的年化收益率测算。"
        elif main_cat == "投连":
            rec["yieldNote"] = "投连型产品收益随投资账户波动，不适用基于现价表的年化收益率测算。"
        elif (docs.get("cash_values") or {}).get("available"):
            rec["yieldNote"] = "该产品由官网公开披露自动同步，现价全表暂未解析，请先点击下方「官方原文」查看。"

        existing.append(rec)
        added_list.append(rec)

    # 可选：为新上架的在售 catalog 产品做轻量 PDF 基础参数提取
    pdf_parsed = 0
    if parse_pdfs > 0 and not dry_run:
        try:
            import pypdf  # noqa: F401
            has_pypdf = True
        except ImportError:
            has_pypdf = False
            print("[pdf] pypdf not installed, skipping PDF extraction")

        if has_pypdf:
            # 优先解析在售且尚未尝试过的新增产品（按披露日期从新到旧）
            queue = [
                p for p in existing
                if p.get("syncMode") == "catalog"
                and p.get("status") == "在售"
                and not (p.get("basicInfo") or {}).get("age")
            ]
            queue.sort(key=lambda p: str(p.get("disclosureDate") or ""), reverse=True)
            for p in queue:
                if pdf_parsed >= parse_pdfs:
                    break
                docs = p.get("documents") or {}
                pdf_url = (docs.get("brochure") or {}).get("fileUrl") or (docs.get("terms") or {}).get("fileUrl")
                if not pdf_url or not pdf_url.lower().split("?")[0].endswith(".pdf"):
                    continue
                if p.get("pdfParsedUrl") == pdf_url:
                    continue
                if pdf_parsed > 0:
                    polite_pause(max(min_delay, 4.0), max(max_delay, 8.0), f"before PDF {p['id']}")
                try:
                    info = parse_pdf_basic_info(pdf_url)
                    p["pdfParsedUrl"] = pdf_url
                    bi = p.setdefault("basicInfo", {})
                    for k in ("age", "insurancePeriod", "paymentPeriod", "paymentMethod"):
                        if info.get(k) and not bi.get(k):
                            bi[k] = info[k]
                    if bi.get("insurancePeriod") and not bi.get("insurancePeriodTypes"):
                        ts, bs = infer_period_meta(bi["insurancePeriod"])
                        bi["insurancePeriodTypes"] = ts
                        bi["periodBuckets"] = bs
                    bi["paymentDetails"] = infer_payment_details(
                        bi.get("paymentMethod"), bi.get("paymentPeriod"), bi.get("paymentDetails")
                    )
                    if info.get("waiting") and p.get("mainCategory") == "保障型":
                        hm = p.setdefault("hwMeta", {})
                        hm["waiting"] = int(info["waiting"])
                        hm["waitingText"] = f"{info['waiting']} 日"
                    # 若原本归为「终身寿」，用正文提示细分为增额/杠杆
                    if p.get("subcategory") == "终身寿" and info.get("_hint"):
                        _, new_sub, _ = classify_product(p["name"], p.get("insuranceType", ""), info["_hint"])
                        if new_sub in ("增额终身寿", "杠杆终身寿"):
                            p["subcategory"] = new_sub
                    pdf_parsed += 1
                    print(f"[pdf] {p['id']} {p['name']}: ok (age={bool(bi.get('age'))}, term={bool(bi.get('insurancePeriod'))})")
                except urllib.error.HTTPError as exc:
                    if exc.code in (403, 429) or exc.code >= 500:
                        print(f"[pdf] HTTP {exc.code} on {p['id']}, stopping remaining PDF downloads for this run")
                        break
                    p["pdfParsedUrl"] = pdf_url
                    print(f"[pdf] {p['id']} {p['name']}: skip (HTTP {exc.code})")
                except Exception as exc:
                    p["pdfParsedUrl"] = pdf_url
                    print(f"[pdf] {p['id']} {p['name']}: skip ({str(exc).splitlines()[0][:80]})")

    unmatched_items = [p for p in existing if p["id"] not in matched_ids and p.get("firstSeenAt") != today]
    print(
        f"[sync] summary: mode={mode}, pages={pages_fetched}, matched={len(matched_ids)}, "
        f"added={len(added_list)} (onSale={sum(1 for x in added_list if x['status']=='在售')}), "
        f"statusChanged={len(status_changed)}, updated={len(updated_list)}, "
        f"enrichedCodes={enriched_codes}, pdfParsed={pdf_parsed}"
        + (f", unmatched_kept={len(unmatched_items)}" if mode == "full" else "")
    )
    if mode == "full" and unmatched_items[:8]:
        print("  unmatched sample:", [f"{p['id']} {p.get('status')} {p.get('disclosureDate')} {p['name']}" for p in unmatched_items[:8]])

    if dry_run:
        if added_list[:10]:
            print("  sample added:", [f"{x['id']} {x['disclosureDate']} {x['status']} {x['name']}" for x in added_list[:10]])
        if status_changed[:10]:
            print("  status changed:", status_changed[:10])
        if updated_list[:10]:
            print("  updated:", updated_list[:10])
        return

    for p in existing:
        clean_sunshine_record(p)

    any_data_write = bool(added_list or status_changed or updated_list or enriched_codes or pdf_parsed)
    if any_data_write:
        save_company_js(SUNSHINE_FILE, existing)
        print(f"[sync] wrote {SUNSHINE_FILE.name} ({len(existing)} records)")
    else:
        print("[sync] no product changes; skipped rewriting sunshine.js")

    change_entry = None
    if added_list or status_changed or updated_list:
        highlights: list[str] = []
        new_on_sale = [x for x in added_list if x["status"] == "在售"]
        for x in new_on_sale[:5]:
            highlights.append(f"新增 {x['name']}（{x['disclosureDate'] or '待定'}）")
        if len(added_list) > len(new_on_sale):
            highlights.append(f"另补录 {len(added_list) - len(new_on_sale)} 个停售产品")
        for s in status_changed[:4]:
            highlights.append(s)
        for u in updated_list[:3]:
            highlights.append(f"更新 {u}")
        change_entry = {
            "at": now_str,
            "mode": MODE_LABELS.get(mode, mode),
            "pages": pages_fetched,
            "added": len(added_list),
            "statusChanged": len(status_changed),
            "updated": len(updated_list),
            "highlights": highlights,
        }

    meta = rebuild_meta_and_index(
        REPO_ROOT,
        last_sync_at=now_str,
        sync_status="ok",
        sync_source=f"阳光人寿公开信息披露（{MODE_LABELS.get(mode, mode)}）",
        change_entry=change_entry,
    )
    print(
        f"[sync] meta updated: version={meta['version']} total={meta['totalCount']} "
        f"onSale={meta['onSaleCount']} latestDisclosure={meta['latestDisclosureDate']}"
    )


def main() -> None:
    parser = argparse.ArgumentParser(description="低频礼貌同步阳光人寿公开披露产品列表")
    parser.add_argument(
        "--mode",
        choices=("incremental", "on-sale", "full"),
        default="incremental",
        help="incremental=日常增量(1-3页，默认), on-sale=核对全部在售(~8页), full=全量(~33页)",
    )
    parser.add_argument("--parse-pdfs", type=int, default=3, help="本次最多解析多少个新在售产品 PDF（0=跳过，默认 3）")
    parser.add_argument("--min-delay", type=float, default=4.0, help="翻页最小礼貌间隔秒数（默认 4.0，下限 1.0）")
    parser.add_argument("--max-delay", type=float, default=9.0, help="翻页最大礼貌间隔秒数（默认 9.0）")
    parser.add_argument("--max-pages", type=int, default=None, help="覆盖最大翻页数上限")
    parser.add_argument("--lookback-days", type=int, default=30, help="incremental 模式回看天数（默认 30 天）")
    parser.add_argument("--dry-run", action="store_true", help="仅检查差异，不写入文件")
    parser.add_argument("--rebuild-meta", action="store_true", help="不联网，仅重建 meta.js 与 index.html 版本号")
    args = parser.parse_args()

    if args.rebuild_meta:
        m = rebuild_meta_and_index(REPO_ROOT)
        print(f"Rebuilt meta.js: {json.dumps({k: m[k] for k in ('version','totalCount','onSaleCount','latestDisclosureDate')}, ensure_ascii=False)}")
        return

    try:
        sync(
            mode=args.mode,
            parse_pdfs=max(0, args.parse_pdfs),
            min_delay=max(1.0, args.min_delay),
            max_delay=max(args.min_delay, args.max_delay),
            max_pages=args.max_pages,
            lookback_days=max(1, args.lookback_days),
            dry_run=args.dry_run,
        )
    except SyncBlockedError as exc:
        print(f"[BLOCKED] {exc}", file=sys.stderr)
        sys.exit(2)


if __name__ == "__main__":
    main()
