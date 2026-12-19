# 产品检索｜阳光人寿公开信息披露助手

把阳光人寿官网公开披露的产品信息（条款、费率表、现价全表、产品说明书）整理为可快速检索、可对比、可测算收益率的纯静态网页工具。保留「所属公司」动态维度，后续可直接扩展到其他上市险企寿险子公司。

> 基于早期静态版本（2026-12-11）重构为 `src/` 结构，并补充低频同步与检索体验优化。

## 快速使用

| 方式 | 做法 |
| --- | --- |
| 本地离线 | 直接双击 `index.html`（采用 `<script>` 载入数据，无需起服务） |
| 在线访问 | GitHub Pages：`https://connielh.github.io/products/` |

### 主要功能
- **快速检索**：支持产品名称、官方产品代码（如 `BEAW02-1`）、内部编号（`YG1` 免前导零）、拼音首字母（如 `xynn` → 鑫盈年年）、同义词（`重疾`/`定寿`/`增额寿`/`养老` 等）、保证续保等责任关键词；快捷键 `/` 聚焦搜索、`Esc` 清空。
- **快捷筛选与多维过滤**：常用快捷标签（分红增额寿、养老年金、定期寿、万能险、重疾、医疗险、近 30 天披露、可测算收益）；多选筛选栏保留「所属公司」（由数据文件动态生成）。点击停售产品的下拉建议或对比页跳转时会自动放开停售筛选。
- **更新时间可见**：顶部与页脚展示最近同步时间与最新披露日期（点击可看更新记录）；每张卡片与详情均展示披露日期与记录更新时间。
- **收益率测算与对比**：已解析现价全表的产品按需懒加载 `src/data/p/YG*.js`，支持按性别/年龄/交费期间/保险期间测算 IRR、回本年与曲线；支持最多 4 个同类产品同模型点/不同模型点对比及同模型点可比产品抽屉。
- **分享与复制**：筛选、搜索、展开的产品和对比清单自动写入 URL，刷新不丢状态、可直接发链接；详情页提供「复制摘要」和「复制直达链接」。

## 目录结构

```text
products/
├─ index.html                       # 唯一入口（支持 file:// 双击）
├─ .nojekyll
├─ README.md
├─ src/
│  ├─ styles.css                    # 样式
│  ├─ app.js                        # 列表、搜索、筛选、URL 同步、同步记录弹窗
│  ├─ yield.js                      # 收益率测算与作图（按需加载 data/p/*.js）
│  ├─ hw.js                         # 保障型（健康/意外）责任解读与对比
│  ├─ similar.js                    # 同模型点可比产品边栏
│  ├─ compare.js                    # 产品对比（最多 4 个，收益型/保障型互斥）
│  ├─ assets/logo.png
│  └─ data/
│     ├─ meta.js                    # 自动生成：同步时间、公司统计、更新日志、版本号
│     ├─ index.js                   # 收益率索引（YDATA_INDEX）
│     ├─ companies/
│     │  └─ sunshine.js             # 阳光人寿产品清单（1 产品 1 行 JSON）
│     └─ p/                         # 单产品现价/收益率数据（按需加载）
│        └─ YG001.js …
├─ scripts/
│  ├─ build_meta.py                 # 公共读写、清洗、生成 meta.js 与注入 index.html 版本
│  ├─ sync_sunshine.py              # Playwright 同步阳光人寿官网公开披露列表
│  └─ requirements.txt
└─ .github/workflows/
   ├─ daily-sync.yml                # 手动同步并部署（已关闭每日定时，因海外 IP 受限）
   └─ deploy-pages.yml              # 推送 main 时自动部署 Pages
```

## 动态更新与 GitHub Pages 部署

### 首次开启 Pages
在 GitHub 仓库进入 **Settings → Pages → Build and deployment → Source**，选择 **GitHub Actions** 即可。推送 `main` 后由 `deploy-pages.yml` 自动部署（约 30 秒）。

### 按需同步（低频增量与礼貌限速）
- **当前更新方式（本机按需触发）**：2026-12-18 实测 GitHub Actions 海外节点无法加载 `www.sinosig.com` 披露表格（海外云服务器实测返回 `HTTP 405` 拦截）。因此 `.github/workflows/daily-sync.yml` 已关闭 `schedule` 每日定时，仅保留手动 `workflow_dispatch`；日常在可访问官网的本机运行 `sync_sunshine.py` 后 `git push`，`deploy-pages.yml` 会自动发布新版 Pages。
- 为减少对官网的访问压力、降低触发限流的风险，脚本支持 3 种模式（不做指纹伪装、代理轮换或验证码绕过）：
  | 模式 | 范围 | 默认翻页间隔 | 默认 PDF 上限 |
  | :--- | :--- | :--- | :--- |
  | `incremental`（默认） | 仅最新 1–3 页（越过近 30 天回看窗口即停） | 4–9 秒 | 3 份（每份间隔 4–8 秒） |
  | `on-sale` | 全部在售（约 8 页） | 4–9 秒 | 5 份 |
  | `full` | 全量列表（约 33 页，用于核对老产品停售） | 5–10 秒 | 5 份 |
- 熔断与数据保护：
  1. 完整保留已有产品的编号、精算测算/现价文件（`src/data/p/*.js`）与已解析的责任摘要。
  2. 仅当**状态、披露日期或 4 类 PDF 链接**真实变化时更新该条记录的 `updatedAt`；无变动时不改写 `sunshine.js`。
  3. 监听 `sinosig.com` 的 **HTTP 403 / 405 / 429**、披露接口 `5xx` 与可见验证码/限流提示，**一旦触发立即熔断退出（退出码 2）、不重试、不覆盖本地数据**；全量/在售模式抓取数不足（< 85% / 80%）同样拒绝覆盖。
  4. 对新上架的在售产品尝试用 `pypdf` 提取基础投保参数（年龄、保险期间、交费期间、交费方式、等待期）；现价全表收益率曲线需后续单独解析补充。
- **本机同步命令**（请勿高频运行 `full` 模式）：
  ```bash
  pip install -r scripts/requirements.txt
  python scripts/sync_sunshine.py --mode incremental --parse-pdfs 3
  git add src/data/companies/sunshine.js src/data/meta.js index.html
  git commit -m "chore(data): 同步阳光人寿产品披露"
  git push
  ```

### 扩展其他上市寿险子公司
1. 准备同结构的 `src/data/companies/<slug>.js`（例如 `pingan.js`、`cpic.js`），每条记录填写 `company` 字段并使用不冲突的 `id` 前缀（如 `PA001`、`TB001`）。
2. 若有现价测算数据，放入 `src/data/p/` 并在 `src/data/index.js` 注册索引。
3. 运行 `python scripts/build_meta.py`，脚本会自动把新公司加入 `index.html` 的脚本列表、刷新 `src/data/meta.js` 与 `?v=` 版本号，页面「所属公司」筛选、卡片公司标签与可比产品「同公司」过滤会自动生效，无需改前端代码。

## 免责声明

本工具仅整理保险公司官方公开披露信息，不构成投保建议或收益承诺；具体权利义务以保险合同及公司最新披露文件为准。
