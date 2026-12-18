# 分寸账本项目交接文档

> 更新时间：2026-12-18
>
> 本文面向接手本项目的下一位开发者、自动化工作流或课程展示维护者。文档只记录项目结构、部署方式、当前功能和已知限制，不包含任何数据库连接串、密码、Cookie 或访问令牌。

## 1. 项目概况

- 项目名称：分寸账本（个人/家庭财务管理网站）
- GitHub 仓库：`https://github.com/s-ladder/Web-of-Financial-Management`
- 当前分支：`main`
- 当前最新提交：`0eaf43f Harden security, access revocation, audit logs, and account flows`
- 生产域名：`https://myfinancial3942.site/`
- Render 原始地址：`https://fencun-ledger.onrender.com/`
- 生产健康检查：`/api/health`（含数据库连通性检查）、`/api/config`
- 最近一次确认：2026-12-12，线上生产页面返回 HTTP 200，`/api/health` 返回 `{"ok":true,"database":"ok"}`，`/api/config` 返回 `{"demoMode":false}`；安全加固、授权取消/撤销、审计日志、过期游客清理与账户管理功能已上线。

该项目是 Web 编程课程大作业，目标是提供一个界面简洁、适合学生和家庭使用的收支记录与分析网站。当前已经完成公网部署，并接入 Neon PostgreSQL 作为生产数据库。

## 2. 当前完成状态

### 已完成

- Express Web Server 与静态前端同源部署。
- Render 免费 Web Service 部署。
- Neon PostgreSQL 生产数据库连接。
- GoDaddy 自定义域名 `myfinancial3942.site` 绑定。
- 界面全面重构：移除旧登录页风景照，改为账本预览卡片与登录/注册分段标签；去除装饰性英文眉标与水印，升级排版尺度与移动端底部导航。
- 浅色 / 深色（黑夜）模式切换，支持系统偏好检测与 `localStorage` 持久化。
- 主题与视觉工坊（`public/theme-studio.js`、`public/theme-boot.js`）：支持零闪烁首屏引导、素雅简约/纯粹单色/樱落星海（动漫）/量子科技四大主题缩略预览、任意单色取色器、内置与本地上传自定义壁纸、动态粒子画布、卡片聚光光晕与汇总数字滚动递增动画。
- Material 3 交互打磨：首屏灰色旋转加载圈（含冷启动提示）、顶栏细线进度条、按钮提交 Spinner、骨架屏占位、Snackbar 关闭动效、密码显隐切换与表单内联校验、月份步进器、明细表头排序、移动端卡片化明细列表、走势图垂直准星联合浮层以及游客/只读上下文横幅。
- 新增功能上线：首次登录分步新手指引（点击空白处关闭/跳过）、家庭只读授权成员点评面板、总览“按周”最近 8 周收支走势比较、按近 7 天/本周/本月/全年导出 CSV、未绑定安全密钥旧账户登录后引导及管理员命令行重置脚本 `pnpm reset-password`（`server/reset-password.js`）。
- Windows 桌面版客户端（`desktop/`，Electron 35）：内置 Node 22.16.0 + `node:sqlite` 支持本地离线账本（数据存 `%APPDATA%\分寸账本\fencun-ledger.sqlite`），并支持标题栏一键切换至线上 `https://myfinancial3942.site/`；适配无边框原生窗口按钮与主题颜色联动、Windows 滚动条样式、`Ctrl+N` 快捷键与原生保存对话框，已产出便携版与安装版 `.exe`。
- 安全加固：登录页找回密码接口统一返回 401 防邮箱枚举、每 IP 全局限流与注册限流、`/api/*` 禁用缓存（`Cache-Control: no-store`）、`Strict-Transport-Security`（生产）、`Permissions-Policy`、`Cross-Origin-Opener-Policy`、`Cross-Origin-Resource-Policy` 与 `Origin: null` 拦截。
- 图表悬停 Tooltip 与页面内自定义确认弹窗（替换原生 `window.confirm`）。
- 账户与安全治理：`GET /api/health` 数据库探活、同源与 `Sec-Fetch-Site` 跨站写请求（CSRF）防护、账本访问申请取消（pending）与授权撤销（approved）、`audit_logs` 家庭组与成员只读访问审计日志、7 天以上无活跃会话游客自动清理，以及登录态账户资料/分类模板修改、密码修改（同时失效旧会话）与账户永久注销。
- 用户注册、登录、退出和服务端 Cookie 会话。
- 游客模式，无需注册即可体验个人账本主要功能。
- 学生、上班族、家庭三种记账身份及分类模板。
- 个人账本和家庭共享账本分离。
- 收入/支出新增、修改、删除。
- 字段：日期、具体时间、地点、项目、内容、分类、金额。
- 项目与内容的语义区分：例如项目为“午饭，外卖”，内容为“土豆牛肉盖浇饭”。
- 月度收支走势和按日收支走势切换。
- 收支总览、分类统计、数据分析、月度对比和最大支出展示。
- CSV 导入、CSV 导出和 CSV 模板下载。
- 家庭组创建、邀请码加入、邀请码更换、成员退出和创建者移除成员。
- 家庭成员个人账本访问申请、同意/拒绝和只读查看。
- 旧数据库字段迁移与旧版 `备注/note` 到 `项目/project` 的兼容。
- 技术栈和数据结构文档：`docs/TECH_STACK.md`。

### 当前未完成或暂未规划

- 没有独立 NGINX；当前由 Express 直接提供页面（含 gzip 传输压缩）与 API，Render 外层代理负责 HTTPS。
- 未接入第三方发信服务下的“邮箱验证”；忘记密码已支持凭 16 位“安全恢复密钥”自服务验证并重设密码（含密钥轮换）。
- 家庭邀请码目前仍只对创建者展示且无自动过期时间，可通过“更换邀请码”手动使旧邀请码失效。
- 跨成员个人账本访问支持申请取消与已同意授权撤销，但尚未设自动定时过期。
- CSV 导入采用追加模式，不做去重或覆盖；`audit_logs` 自动清理 180 天以前的历史记录。
- 没有数据库级 RLS，用户隔离由 Express 服务端查询条件保证。
- Render Free 服务空闲后会休眠，首次访问可能出现冷启动延迟（见第 11 节 12 月–2 月替代方案）。

## 3. 技术架构

```text
浏览器
  └─ public/index.html + public/app.js + public/styles.css
       │ 同源 Fetch + HttpOnly Cookie
       ▼
Express 5 / Node.js 22
  ├─ 认证、会话、账本 API
  ├─ CSV 导入导出
  ├─ 家庭组和个人账本访问控制
  └─ 静态文件服务
       │
       ├─ 本地：Node.js 内置 SQLite（data/ledger.sqlite）
       └─ 生产：pg 连接 Neon PostgreSQL（DATABASE_URL）
```

### 版本与依赖

- Node.js：`>=22.13.0`，Render 中固定为 `22.13.0`。
- 包管理器：pnpm，仓库声明版本为 `11.25.0`。
- HTTP 服务：Express `5.3.0`。
- PostgreSQL 驱动：`pg` `8.23.1`。
- 本地数据库：Node.js 内置 `node:sqlite` / `DatabaseSync`。
- 前端：原生 HTML、CSS、JavaScript ES Module。
- 图表：原生 SVG 和 CSS，无 Chart.js、ECharts 等图表依赖。
- 测试：Node.js 内置测试工具。

详细技术说明见：`docs/TECH_STACK.md`。

## 4. 重要目录和文件

### 服务端

- `server/index.js`：启动入口，加载 `.env.local`/`.env`，创建 Express 服务并监听端口。
- `server/app.js`：主要 API、认证、会话、账本权限、CSV 解析和安全响应头。
- `server/xlsx.js`：零依赖纯 Node.js（基于内置 `node:zlib`）`.xlsx` ZIP/XML 工作表解析器。
- `server/database.js`：SQLite/PostgreSQL 数据库适配器、建表语句、启动迁移和演示数据。

### 前端

- `public/index.html`：登录页、游客入口、工作台、家庭组页面、主题工坊与记账对话框。
- `public/app.js`：前端状态、Fetch 请求、视图切换、图表绘制、导入导出和家庭访问申请交互。
- `public/theme-boot.js`：`<head>` 同步主题引导脚本，消除非默认主题首屏闪烁。
- `public/theme-studio.js`：主题预设引擎、自定义单色推导、壁纸压缩存储与背景粒子特效画布。
- `public/styles.css`：页面布局、主题变量、毛玻璃/聚光特效、桌面端/移动端样式。
- `public/images/welcome-landscape.jpg`：历史风景图文件（新版登录页已移除展示，文件保留在仓库中以兼容 `test/app.test.js` 静态资源测试）。
- `public/icon.svg`：网站图标。

### 数据与文档

- `docs/TECH_STACK.md`：详细技术栈、架构、API、数据库和部署说明。
- `docs/import-example.csv`：CSV 导入示例。
- `README.md`：项目介绍、功能、运行、部署和测试摘要。
- `render.yaml`：Render Blueprint 配置。
- `.env.example`：本地环境变量示例，不含真实连接串。
- `neon.ts`：Neon CLI 配置策略。
- `.agents/skills/`、`skills-lock.json`：Neon/PostgreSQL 辅助开发技能配置。

## 5. 数据库说明

### 生产数据库位置

生产数据部署在 Neon PostgreSQL 中。Render 通过环境变量 `DATABASE_URL` 连接 Neon；连接串不在仓库内，也不应写入文档、提交到 Git 或发送到聊天中。

应用启动时会执行 `server/database.js` 中的 `CREATE TABLE IF NOT EXISTS` 和兼容迁移。当前核心表包括：

- `users`：账户、密码哈希、身份类型和游客标记 `is_guest`。
- `sessions`：服务端会话令牌哈希和有效期。
- `households`：家庭组名称、邀请码和创建者。
- `household_members`：家庭组成员及 `owner/member` 角色。
- `ledger_access_requests`：家庭成员访问个人账本的申请、状态和处理时间。
- `audit_logs`：家庭组操作、授权审批/撤销、家庭流水变更、成员只读查看/导出与点评审计日志。
- `ledger_comments`：家庭成员对已获只读授权个人账本的月度/常规点评与账本主回复。
- `transactions`：收入/支出流水。

### 流水归属规则

- 个人流水：`household_id IS NULL`，并且通过当前会话的 `user_id` 隔离。
- 家庭流水：使用当前用户所属家庭组的 `household_id`。
- 家庭成员个人账本查看：仍查询目标用户的 `household_id IS NULL` 流水，但必须有同家庭组内、状态为 `approved` 的访问请求。
- 个人账本访问接口设置为只读；新增、修改、删除和导入会返回 HTTP 403。

### 迁移注意事项

旧数据库启动时会自动补齐：

- `users.profile_type`
- `users.is_guest`
- `transactions.household_id`
- `transactions.project`
- `transactions.detail_time`
- `transactions.location`
- `transactions.content`
- 家庭组和访问请求相关表

旧记录不会被删除。旧版 `note`/“备注”会在迁移时复制到 `project`/“项目”，原 `note` 字段仍保留以兼容旧数据。

## 6. 用户权限和验收流程

### 游客模式

1. 打开生产域名。
2. 点击“进入游客模式”。
3. 游客自动使用学生分类。
4. 可以使用个人记账、编辑、删除、数据分析、按日/按月走势、CSV 导入和 CSV 导出。
5. 游客不会显示家庭组导航，也不能调用家庭组接口。

游客模式通过 `POST /api/auth/guest` 创建随机内部账户和会话。游客并不是一个公共共享账户，不同浏览器或不同点击会创建不同游客账户。

### 普通登录账户

1. 注册时选择学生、上班族或家庭身份。
2. 登录后使用个人账本。
3. 在“家庭组”页面创建家庭组或输入邀请码加入。
4. 家庭账本是成员共同维护的账本，成员都可以新增和管理家庭流水。

### 家庭成员个人账本访问

1. 两个账户加入同一个家庭组。
2. 成员 A 打开家庭组页面，点击成员 B 的“请求访问”。
3. 成员 B 在“个人账本访问”区域看到申请。
4. 成员 B 点击“同意”或“拒绝”。
5. 同意后，成员 A 顶部会出现成员 B 的账本切换按钮。
6. 成员 A 可查看 B 的总览、分析、明细并导出 CSV。
7. 成员 A 不能新增、编辑、删除或导入 B 的记录。

注意：邀请码加入家庭组本身仍是立即加入，不需要家庭创建者再次审批；需要审批的是“访问成员个人账本”。

## 7. 本地运行

### 环境要求

- Node.js `>=22.13.0`
- pnpm `11.25.0` 或兼容版本

### 安装和启动

在项目根目录执行：

```powershell
pnpm install
pnpm dev
```

默认访问：`http://localhost:3000/`。

本地默认使用：

```text
DATABASE_PATH=./data/ledger.sqlite
HOST=127.0.0.1
PORT=3000
```

如果本地需要连接 Neon，可在被 `.gitignore` 忽略的 `.env.local` 中设置 `DATABASE_URL`。不要把 `.env.local`、数据库密码或连接串提交到 Git。

### 测试

标准命令：

```powershell
pnpm test
```

本次交接前已使用以下命令验证，12 项测试全部通过：

```powershell
node test/app.test.js
```

另外建议在修改后执行：

```powershell
node --check server/app.js
node --check server/database.js
node --check public/app.js
git diff --check
```

## 8. 生产部署

### Render 配置

`render.yaml` 当前配置：

- 类型：Node Web Service
- 服务名：`fencun-ledger`
- 计划：`free`
- 构建命令：`pnpm install --frozen-lockfile`
- 启动命令：`pnpm start`
- 健康检查：`/api/health`（含数据库 `SELECT 1` 探活）
- `NODE_VERSION=22.13.0`
- `NODE_ENV=production`
- `DATABASE_URL`：Render 控制台中手动设置的密钥变量

生产部署流程：

1. 修改代码并在本地测试。
2. 提交并推送到 GitHub 的 `main` 分支。
3. Render 根据 GitHub 更新自动构建和部署。
4. 检查 Render 部署日志和 `/api/config`。
5. 检查 `https://myfinancial3942.site/` 页面是否能打开。

除非用户明确要求，不要直接改写生产数据库，也不要重新生成数据库连接串。

### 当前域名配置记录

GoDaddy DNS 当前曾配置为：

- 根域名 `@`：A 记录指向 Render 提供的 IP `216.24.57.1`。
- `www`：CNAME 指向 `fencun-ledger.onrender.com`。
- GoDaddy 的 NS、SOA、`_domainconnect` 和 `_dmarc` 记录保留。

如果自定义域名异常而 Render 原始地址正常，优先检查 DNS 解析、TTL、HTTPS 证书状态和手机网络。Render Free 冷启动也可能造成第一次访问等待较久。

### NGINX 说明

当前没有安装或启动 NGINX。架构是：

```text
浏览器 → Render HTTPS 代理 → Express Node.js 服务 → Neon PostgreSQL
```

对于当前单个 Render Web Service，不需要额外配置 NGINX。若以后迁移到自有 VPS，再考虑使用 NGINX 做 TLS、反向代理、静态缓存和限流。

## 9. API 速查

### 认证

- `POST /api/auth/register`
- `POST /api/auth/login`
- `POST /api/auth/reset-password`
- `POST /api/auth/guest`
- `POST /api/auth/demo`：仅非生产演示模式可用
- `POST /api/auth/logout`
- `GET /api/session`
- `GET /api/config`
- `GET /api/health`
- `PATCH /api/account/profile`
- `POST /api/account/password`
- `POST /api/account/recovery-key`
- `POST /api/account/onboarding`
- `DELETE /api/account`

### 账本

- `GET /api/categories`
- `GET /api/dashboard?month=YYYY-MM&scope=personal|household|member&memberId=...`（含近 6 个月月度、近 8 周按周比较与本月逐日走势）
- `GET /api/transactions?month=YYYY-MM&kind=expense|income&q=...&scope=...`
- `POST /api/transactions`
- `PUT /api/transactions/:id`
- `DELETE /api/transactions/:id`
- `GET /api/export.csv?range=all|7d|week|month|year&month=YYYY-MM`
- `POST /api/import.csv`
- `POST /api/import.xlsx`
- `GET /api/ledger-comments`、`POST /api/ledger-comments`、`DELETE /api/ledger-comments/:commentId`：家庭只读授权成员对个人账本发表点评及账本主人回复/管理

### 家庭组

- `GET /api/household`
- `POST /api/household`
- `POST /api/household/join`
- `DELETE /api/household/leave`
- `POST /api/household/invite-code`
- `DELETE /api/household/members/:userId`
- `POST /api/household/access-requests`
- `PATCH /api/household/access-requests/:requestId`
- `DELETE /api/household/access-requests/:requestId`：申请人取消待处理申请，或被查看人撤销已批准的只读授权

## 10. CSV 结构

当前导入导出表头：

```text
date,time,type,category,amount,location,project,content
```

必填：`date`、`type`、`category`、`amount`。

可选：`time`、`location`、`project`、`content`。

示例：

```csv
date,time,type,category,amount,location,project,content
2026-11-27,12:30:00,expense,餐饮,26.50,学校,"午饭，外卖",土豆牛肉盖浇饭
2026-11-27,18:20:00,income,兼职,500.00,,兼职结算,设计稿
```

导入兼容旧版表头 `note`/`备注`，会把旧备注值读作项目。学生用户在 CSV 完全没有地点列时，服务端会补上“学校”；如果 CSV 明确包含地点列但单元格为空，则保留为空。

## 11. 已知风险处理状态与后续建议

### 原风险项处理状态

1. ~~为 `ledger_access_requests` 增加“撤销授权”或“取消申请”接口~~：**已解决**（`DELETE /api/household/access-requests/:requestId` + 前端成员列表“取消申请”与授权面板“撤销授权”按钮，权限失效时前端自动切回个人账本）。
2. ~~为游客账户增加定时清理策略~~：**已解决**（`cleanupStaleGuests` 自动节流清理创建超过 7 天且无有效会话的游客账户及关联流水）。
3. ~~增加访问授权和家庭账本操作日志~~：**已解决**（新增 `audit_logs` 表，记录家庭组管理、授权审批/取消/撤销、家庭账本写操作及成员只读查看/导出，并在家庭组页面展示最近 20 条协作动态）。
4. ~~增加 CSRF 防护、密码修改与账户删除流程~~：**基本解决**（新增 `Sec-Fetch-Site` + `Origin`/`Referer` 校验、`POST /api/account/password`、`PATCH /api/account/profile`、`DELETE /api/account`；仅未配置邮件发信服务下的“忘记密码邮箱找回”留作可选扩展）。
5. **建议保留**：定期通过界面导出 CSV 并保存本地备份；大作业提交时随源码打包设计文档与导出样本。

### 部署与运维（含 12 月至 2 月课程交付托管替代方案）

- Render Free 会在 15 分钟无访问后休眠（冷启动约 30–60 秒），课程演示或老师集中批改期间可能影响首访体验：
  - **推荐 1（零改动、最省心）**：在 12 月–2 月批改窗口期间临时升级为 **Render Starter（$7/月，共 2 个月约 $14）**，无休眠、无需改动 DNS 或 Neon 配置，答辩/批改结束后可随时降回 Free。
  - **推荐 2（课程交付“零依赖本地可运行包”）**：本项目未设置 `DATABASE_URL` 时默认使用 Node.js 内置 `node:sqlite` 自动初始化 `data/ledger.sqlite`（零外部依赖）。提交压缩包时附带运行说明（`pnpm install && pnpm start`），老师本地双击/一条命令即可稳定运行验收，完全不受公网冷启动影响。
  - **推荐 3（其他云平台对比）**：**Railway** Hobby 计划 $5/月无休眠（免费额度已收紧为 $1/月且仍会休眠）；**Fly.io** 绑定信用卡后提供每月 $5 免费额度可运行单个 256MB 常驻微实例，但超时用量会按量计费；**Zeabur / Koyeb** 免费常驻配额较紧或需升级方案；若面向国内校园网稳定性，香港/新加坡轻量 VPS + Caddy/NGINX 也可避免休眠且无需 ICP 备案。
- Neon 和 Render 的免费额度、休眠规则和域名配置可能变化，后续操作应以平台控制台当前状态为准。
- 生产环境必须保持 `NODE_ENV=production`，不要为了显示演示账户而改成开发模式。
- 任何数据库迁移都要同时验证 SQLite 和 PostgreSQL。
- 不要把真实财务数据、连接串、密码、Cookie 或 Neon 密钥写入 GitHub。

## 12. 接手工作流建议

下一位工作流建议按以下顺序开始：

1. 阅读本文件、`README.md` 和 `docs/TECH_STACK.md`。
2. 执行 `git status --short`，确认不要误处理现有未跟踪文件。
3. 检查 `git log --oneline -5`，确认代码基于提交 `0eaf43f`（或最新 `HEAD`）。
4. 运行 `node test/app.test.js`。
5. 如果要改功能，优先在 `server/app.js` 和 `public/app.js` 中定位对应 API/UI，再同步更新测试和文档。
6. 如果要改数据库，先修改 `server/database.js` 的 PostgreSQL schema、SQLite schema 和旧库迁移逻辑。
7. 用户已明确授权后续验证通过的改动可直接提交并推送 `main` 部署，推送后等待 Render 自动部署并检查两个公网地址。
8. 完成后更新本交接文档中的“更新时间”“最新提交”和“当前完成状态”。

## 13. 当前工作区注意事项

交接文档生成时，Git 工作区中还有以下未跟踪项目文件：

- `Web编程第1讲.pptx`
- `outputs/`
- `分寸账本-2026-11-20.xlsx`

这些文件与本次网站功能改动无关，之前部署时也没有提交到 Git。后续工作流不要擅自删除、移动或批量加入提交。

