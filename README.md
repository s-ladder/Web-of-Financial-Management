# 分寸账本（Fencun Ledger）

> Web 编程课程大作业 —— 跨端个人与家庭收支管理动态网站（Web / Windows `.exe` / Android `.apk`）

一个基于 **Node.js + Express 5 + 原生 HTML5/CSS3/ES Modules** 的全栈记账应用。本地与桌面离线模式默认使用 Node.js 内置 `node:sqlite`（**无需安装 MySQL / phpMyAdmin**）；云端部署连接 **Neon PostgreSQL**。

---

## 一、在线访问与客户端下载

- **中国大陆免代理直连地址（推荐）**：https://fencun-ledger.onrender.com/
- **自定义域名地址**：https://myfinancial3942.site/ *(与上方共用同一套 Render 服务与 Neon PostgreSQL；如遇 Render Free 15 分钟休眠，首次访问约需 30–60 秒唤醒)*
- **Windows 安装版（`.exe`）**：https://github.com/s-ladder/Web-of-Financial-Management/releases/download/latest/fencun-ledger-Setup-1.0.0.exe
- **Windows 绿色便携版（`.exe`，免装 Node.js）**：https://github.com/s-ladder/Web-of-Financial-Management/releases/download/latest/fencun-ledger-Portable-1.0.0.exe
- **Android 客户端（`.apk`）**：https://github.com/s-ladder/Web-of-Financial-Management/releases/download/latest/fencun-ledger.apk
- **所有历史版本发布页**：https://github.com/s-ladder/Web-of-Financial-Management/releases/tag/latest

---

## 二、核心功能

### 1. 账户与安全
- 邮箱注册、登录、退出、修改密码（修改后自动踢出其他设备旧会话）与注销账户
- **一次性 16 位安全恢复密钥**：忘记密码时凭邮箱 + 恢复密钥重设密码并自动轮换新密钥，统一 401 防枚举提示
- **免注册游客模式**：一键体验个人账本，自动隔离家庭协作功能，定期清理超过 7 天的过期游客数据
- **身份模板**：支持「学生」「上班族」「家庭」三套收支分类模板
- **安全防护**：`scrypt` 随机盐密码哈希、SHA-256 会话落库、`Sec-Fetch-Site` + `Origin` CSRF 校验、多级限速、CSV 公式注入转义、全套 CSP / HSTS / COOP / CORP 安全响应头

### 2. 总览与数据分析
- **总览工作台**：本月支出 / 收入 / 净结余 KPI、可切换 **近 6 个月 / 近 8 周 / 本月逐日** 的收支走势图、主要分类占比、最近 5 笔记录
- **独立数据分析页**：支出环比、有消费日均、结余率、消费天数、每日支出柱状图、上月对照、全部分类占比、最大单笔支出
- **消费规律与生活习惯洞察（`GET /api/patterns`）**：基于近 90 天流水自动分析每周消费节律（工作日 vs 周末、周一至周日峰值）、作息时段分布（清晨/上午/午后/傍晚/夜间）、常去地点、周期性复购项目与小额高频结构

### 3. 收支明细与导入导出
- 登入且有权限下支持新增、编辑、删除流水（字段涵盖分类、金额、日期、时分秒、地点、项目与具体内容），前后端双校验**禁止录入晚于今天的未来日期**
- **完整分页显示**：表格底部支持每页 `10 / 20 / 50` 条切换、上一页/下一页与当前条数范围统计
- 按月切换、收支类型筛选、关键词搜索（`Ctrl+F` / `/`）、分类/日期时间/金额多列升降序排序（支持 `aria-sort`）
- 弹窗模板说明与 CSV 下载，同时兼容导入 **`.csv`** 与 Excel **`.xlsx`**（含序列号日期、小数时间与浮点尾数容错），导出支持 **全部 / 近 7 天 / 本周 / 所选月份 / 全年**

### 4. 家庭共享与朋友圈式点评互动
- 创建/加入家庭组（邀请码仅户主可见及刷新），个人账本与家庭共享账本严格隔离
- 成员个人账本需申请并经对方同意后方可只读查看与导出，随时支持取消申请或撤销授权，并配有**审计日志（`audit_logs`）**
- **微信朋友圈式点评与楼中楼回复**：支持主点评与 `甲 回复 乙：内容` 内联嵌套回复、删除主点评级联删除子回复
- **未读红点与弹窗通知**：左侧栏「总览」、顶栏「个人」标签及点评面板同步显示未读红点/计数，登录与前台轮询弹出新消息提示，滚入视口或点击「标为已读」后自动消除

### 5. 主题工坊与跨端客户端
- 浅色 / 深色 / 跟随系统模式，内置 **极简 / 单色色板 / 动漫 / 科技** 风格预设，支持上传本地壁纸、毛玻璃与 Canvas 粒子特效（遵守 `prefers-reduced-motion`）
- 首次登录 5 步聚光灯**新手指引**，支持跳过；登录页与工作台左侧栏内置 `.exe` 与 `.apk` 下载入口
- **Windows 桌面端（`desktop/`，Electron 35）**：无边框自绘标题栏、主题色联动原生窗口按钮、支持本地离线 SQLite 与云端同步双模式，并内置 `myfinancial3942.site` ↔ `fencun-ledger.onrender.com` **国内直连自动容灾切换**
- **Android 客户端（`mobile/`，Capacitor 7）**：通过 GitHub Actions 自动构建并发布 `.apk` 至 Releases

---

## 三、本地运行与验收（无需安装 phpMyAdmin）

要求：**Node.js `>= 22.13.0`**（若电脑未安装 Node.js，可直接运行免安装的 `fencun-ledger-Portable-1.0.0.exe` 或访问线上地址）。

```powershell
pnpm install   # 或 npm install
pnpm start     # 启动于 http://localhost:3000，自动初始化 data/ledger.sqlite
```

非生产环境首次启动会自动创建演示账户：
- **邮箱**：`demo@fencun.local`
- **密码**：`Fencun2026!`

也可直接点击登录页「免注册 · 游客体验」进入。

---

## 四、目录结构

```text
├── public/                 # 原生前端（HTML / CSS / ES Modules / 主题工坊 / SVG）
├── server/                 # Express 5 后端、双数据库适配层（PG/SQLite）、XLSX 解析器
├── test/                   # Node 内置自动化集成测试（20 项）
├── desktop/                # Electron 35 Windows 桌面端工程
├── mobile/                 # Capacitor 7 Android 客户端工程
├── .github/workflows/      # GitHub Actions 自动构建 APK & EXE 并发布 Release
├── docs/                   # 交接文档、技术栈文档与 CSV 示例模板
└── render.yaml             # Render Blueprint 部署配置
```

---

## 五、自动化测试

```powershell
node test/app.test.js
```

包含 **20 项**端到端集成测试，覆盖认证隔离、月/周/日统计、CSV & XLSX 导入导出、边界校验、未来日期拦截、消费规律分析、家庭授权与审计日志、未读点评红点与楼中楼回复级联删除、安全响应头与限速等，在主机 Node.js 与 Electron 内置 Node.js 下均全部通过。

---

## 六、更多文档

- 架构与部署细节：[docs/TECH_STACK.md](docs/TECH_STACK.md)
- 工程交接记录：[docs/HANDOFF.md](docs/HANDOFF.md)
- CSV 导入示例：[docs/import-example.csv](docs/import-example.csv)
