# 分寸账本技术栈与架构说明

本文根据仓库当前实现整理，描述的是现有行为，不代表尚未实现的规划。版本信息以 `package.json`、`pnpm-lock.yaml` 和 `render.yaml` 为准；部署平台的套餐、配额和运行规则可能变化。

## 技术栈与版本

| 层次 | 技术 | 仓库中可确认的版本或配置 |
| --- | --- | --- |
| 运行时 | Node.js | `package.json` 要求 `>=22.13.0`；Render 配置指定 `22.13.0`。 |
| 包管理器 | pnpm | `package.json` 声明 `pnpm@11.25.0`；依赖安装使用锁文件。 |
| HTTP 服务 | Express | 声明范围 `^5.3.0`；锁文件解析为 `5.3.0`。 |
| PostgreSQL 驱动 | `pg` | 声明范围 `^8.23.1`；锁文件解析为 `8.23.1`。 |
| 本地数据库 | Node.js 内置 `node:sqlite` | 通过同步 `DatabaseSync` 访问；没有独立 SQLite npm 依赖。 |
| 浏览器端 | 原生 HTML、CSS、JavaScript | ES module、DOM、Fetch、原生 SVG；没有前端框架或打包器依赖。 |
| 测试 | Node.js 内置测试工具 | `node --test`，通过 `pnpm test` 执行集成测试。 |

不要把版本声明范围误读为已安装版本：锁文件确认的是当前锁定版本，实际部署解析仍受锁文件与安装命令约束。

## 架构

应用是一个由单个 Node.js 进程提供的同源 Web 服务：Express 提供 JSON REST API，并托管 `public/` 下的静态页面；浏览器端 JavaScript 通过 `fetch` 调用 API。没有独立前端服务器、SSR、构建步骤、消息队列或微服务。

```text
浏览器 public/index.html + app.js + styles.css
             │ 同源 HTTP / Cookie 会话
             ▼
Express（server/index.js、server/app.js）
             │ 数据库适配器（server/database.js）
             ├── node:sqlite / data/ledger.sqlite（本地默认）
             └── pg Pool / DATABASE_URL（PostgreSQL，例如 Neon）
```

启动入口 `server/index.js` 创建 Express 应用并监听端口。`PORT` 默认是 `3000`；`HOST` 默认是本地的 `127.0.0.1`，生产模式默认监听 `0.0.0.0`。应用启动时初始化数据库表；生产环境没有 `DATABASE_URL` 时会拒绝使用本地 SQLite 启动。

## 数据库、适配器与隔离

### 数据库切换

- **SQLite：** 未设置 `DATABASE_URL` 时使用 `DATABASE_PATH`，默认 `./data/ledger.sqlite`。SQLite 启用外键和 WAL 日志。数据库操作通过统一的 `get`、`all`、`run`、`exec`、`transaction` 接口调用。
- **PostgreSQL：** 设置 `DATABASE_URL` 后，适配器创建 `pg.Pool`，最多 5 个连接，连接超时 10 秒。适配层把应用 SQL 中的 `?` 参数占位符转换为 PostgreSQL 的 `$1`、`$2` 等格式；事务使用单独的池连接并在结束时释放。
- 表结构由 `server/database.js` 中的 `CREATE TABLE IF NOT EXISTS` 在启动时初始化。项目没有独立迁移工具或版本化迁移脚本。

### 数据模型

| 表 | 主要字段 | 用途 |
| --- | --- | --- |
| `users` | `id`、`name`、`email`、`password_hash`、`password_salt`、`recovery_hash`、`recovery_salt`、`profile_type`、`is_guest`、`onboarding_done`、`created_at` | 账户与凭据；邮箱大小写不敏感唯一；含恢复密钥哈希及首次登录指引完成标记 `onboarding_done`。 |
| `sessions` | `token_hash`、`user_id`、`expires_at` | 服务端会话记录；用户外键带 `ON DELETE CASCADE`，建有 `expires_at` 与 `user_id` 索引。 |
| `households` | `id`、`name`、`invite_code`、`created_by`、`created_at` | 家庭账本及其唯一邀请码（仅创建者可见与轮换）。 |
| `household_members` | `household_id`、`user_id`、`role`、`joined_at` | 家庭成员关系；角色为 `owner` 或 `member`，每个账户最多属于一个家庭组。 |
| `ledger_access_requests` | `id`、`household_id`、`requester_id`、`target_id`、`status`、`created_at`、`responded_at` | 家庭成员之间访问个人账本的授权请求；状态为 `pending`、`approved` 或 `rejected`，支持申请方取消与目标成员撤销已同意授权。 |
| `audit_logs` | `id`、`household_id`、`actor_id`、`actor_name`、`target_id`、`action`、`detail`、`created_at` | 家庭协作操作、授权审批/撤销、家庭流水变更及成员只读查看/导出/点评审计日志（清理周期 180 天）。 |
| `ledger_comments` | `id`、`household_id`、`target_user_id`、`author_id`、`author_name`、`month`、`content`、`created_at` | 家庭只读授权成员针对他人个人账本发表的点评与账本主回复；支持按月/跨月展示与本人/账本主删除。 |
| `transactions` | `id`、`user_id`、`household_id`、`kind`、`amount`、`category`、`project`、`note`、`occurred_on`、`detail_time`、`location`、`content`、`created_at` | 收支流水；`user_id` 表示记录人，`household_id` 为空表示个人账本，非空表示共享家庭账本。项目用于标注消费场景，`note` 为旧版兼容字段。具体时间、地点、内容为可空字段，日期与时间分列保存。 |

金额在数据库中以整数分保存，服务端采用字符串优先精确解析避免浮点舍入误差（如 `1.005` 正确转为 `101` 分），输入金额限制为正数且不超过 1 亿元；日期以 `YYYY-MM-DD` 字符串保存，具体时间以 `HH:mm:ss` 文本保存。学生身份的新建表单默认预填“学校”，用户仍可修改或清空；兼容旧接口或不含地点列的旧 CSV 时才为学生补上“学校”。为旧版 transactions 表增加 `project` 字段时，会将原 `note` 复制到 `project`；`note` 列保留作为数据兼容字段，已填备注因此转为项目，不会丢失。SQLite 使用 `INTEGER` 主键和金额，PostgreSQL 使用 `BIGSERIAL` 主键和 `BIGINT` 金额。

所有账户共享数据库和相同表结构，**不是**每位用户独立数据库或独立 schema。隔离依靠服务端会话确定的用户 ID、家庭成员关系与查询条件实现。个人账本查询会同时限定当前 `user_id` 与 `household_id IS NULL`；家庭模式先由服务端确认成员关系，再限定到成员所属的单一 `household_id`。流水新增或导入时，记录人 ID 来自会话，账本归属由已验证的请求范围决定，不接受客户端传入其他用户或家庭的 ID。家庭组任意成员可查看、修改、删除共享流水；创建者独享邀请码查看/更换和移除普通成员权限，普通成员可退出。跨成员个人账本访问必须匹配同一家庭组中的 `approved` 请求；获得授权的成员账本会设置应用层 `readOnly` 标志，只允许查询和导出，且访问记录写入 `audit_logs`（同成员同月视图 5 分钟节流）。项目没有数据库行级安全策略（RLS），因此隔离边界在应用代码中。

身份类型保存于 `users.profile_type`，仅用于个性化收入/支出分类和界面提示；它不是权限角色。家庭账本模式会使用家庭分类模板。创建家庭组或通过邀请码加入不会把用户个人流水迁移到家庭账本，原有个人账目保持私有。每个账户目前最多加入一个家庭组；邀请码为随机 10 位十六进制字符串，仅创建者可见并可更换。创建者不能直接退出家庭组（需先移除其余成员后再注销账户以解散）。

注册时邮箱会被转为小写，登录使用 `lower(email)` 匹配；SQLite 使用 `COLLATE NOCASE`，PostgreSQL 也建立了 `users_email_lower`（`lower(email)`）唯一索引，使两套数据库的邮箱大小写唯一性与查找规则保持一致。

## 认证、会话与安全

- 注册密码要求 8–72 位并同时包含英文字母和数字。每个账户生成 16 字节随机盐，使用 Node.js `scrypt` 派生 64 字节密码哈希；登录采用 `timingSafeEqual` 比较哈希，账户不存在时也执行一次哈希运算。
- 游客入口 `POST /api/auth/guest` 会创建一个随机内部邮箱、学生分类和不可登录的随机凭据，再使用同样的服务端 Cookie 会话；游客可以完整体验个人流水、统计、导入和导出，但家庭组端点统一拒绝。游客不会看到家庭组导航。
- 登录或注册成功时生成 32 字节随机会话令牌，以 Base64URL 编码交给浏览器；数据库只保存令牌的 SHA-256 哈希。会话有效期为 7 天，不依赖进程内存，数据库保持可用时应用重启后仍可验证。登出会删除该会话记录并清空 Cookie。
- Cookie 名为 `fencun_session`，设置 `HttpOnly`、`SameSite=Lax`、`Path=/` 和 7 天 `Max-Age`；生产模式另加 `Secure`。生产模式信任一个反向代理跳数，以支持部署平台代理后的请求信息。
- 服务端关闭 `X-Powered-By`，启用 Node 内置 `zlib` gzip 响应压缩，设置 `X-Content-Type-Options`、`X-Frame-Options`、`Referrer-Policy`、`Permissions-Policy`、`Cross-Origin-Opener-Policy`、`Cross-Origin-Resource-Policy`、`Strict-Transport-Security`（生产）与 Content Security Policy，并在 `/api/*` 强制 `Cache-Control: no-store`。所有 `/api` 写请求校验 `Sec-Fetch-Site`、`Origin !== 'null'` 与 `Origin`/`Referer` 同源性以防 CSRF。
- 前端将用户名、分类、项目、内容、点评和错误信息写入 DOM 时使用 `textContent`，而不是把用户内容拼入 HTML 字符串。
- 演示账户为 `demo@fencun.local` / `Fencun2026!`，只在非生产模式且未设置 `DISABLE_DEMO=true` 时开放；生产模式下演示登录路由返回 404。生产部署不可将环境配置成非生产模式。
- 限流在进程内以 15 分钟窗口计数：覆盖登录/找回（单 `IP + Email` 10 次与单 IP 全局 30 次）、注册（单 IP 10 次）、游客创建（20 次）、家庭组加入（20 次）、成员访问申请（30 次）、点评发布（30 次）以及账户改密/注销/恢复密钥（10 次）。找回密码接口统一返回 401 避免邮箱枚举；未绑密钥的旧账户仅在登录后提示补生成，或由管理员在服务端通过 `pnpm reset-password` 重置。

**安全边界：** 系统已具备同源 Cookie（`HttpOnly` + `SameSite=Lax`）、`Sec-Fetch-Site` + `Origin`/`Referer` CSRF 校验、防邮箱枚举、`no-store` API 缓存隔离、`COOP`/`CORP`/HSTS 安全响应头、`audit_logs` 审计与单进程多维度限流；但未配置第三方发信服务下的邮件找回流、单表级数据库 RLS 或跨实例分布式限流。

## REST API

受保护端点使用同源 Cookie 会话；未登录时通常返回 `401`。写操作根据验证结果返回 `400`，缺少资源或资源不属于当前用户时返回 `404`。

| 方法与路径 | 权限 | 行为 |
| --- | --- | --- |
| `GET /api/config` | 公开 | 返回演示模式状态。 |
| `GET /api/health` | 公开 | 执行 `SELECT 1` 检测数据库连通性，正常返回 `200`，异常返回 `503`。 |
| `GET /api/session` | Cookie 会话 | 检查会话并返回公开用户信息（含 `onboardingDone` 与 `needsRecoveryKey`）。 |
| `POST /api/auth/register` | 公开 | 注册账户、创建会话并返回一次性 16 位安全恢复密钥。 |
| `POST /api/auth/login` | 公开 | 验证账户并创建会话。 |
| `POST /api/auth/reset-password` | 公开 | 校验注册邮箱与安全恢复密钥后重设密码、失效旧会话并轮换新恢复密钥。 |
| `POST /api/auth/logout` | Cookie 可选 | 删除当前会话并清理 Cookie。 |
| `POST /api/auth/demo` | 仅演示模式 | 创建演示账户会话；生产禁用。 |
| `POST /api/auth/guest` | 公开 | 创建游客会话并节流清理 7 天以上过期无主游客数据（含关联审计记录）。 |
| `PATCH /api/account/profile` | 注册用户 | 修改账户昵称与分类模板。 |
| `POST /api/account/password` | 注册用户 | 验证当前密码后更新密码并注销其余设备会话。 |
| `POST /api/account/recovery-key` | 注册用户 | 验证当前密码后生成或轮换安全恢复密钥。 |
| `POST /api/account/onboarding` | 登录 | 记录当前用户已完成首次登录新手指引。 |
| `DELETE /api/account` | 注册用户 | 验证密码后永久注销账户与个人数据。 |
| `GET /api/categories` | 登录 | 返回收入与支出分类。 |
| `GET /api/dashboard?month=YYYY-MM` | 登录 | 返回月度汇总、上月对照、支出分类、逐日收支、近 8 周对比、近 6 月趋势和最近 5 条记录。 |
| `GET /api/transactions?month=YYYY-MM&kind=expense&q=...` | 登录 | 按月份、类型和分类/项目/时间/地点/内容搜索流水；单次最多返回 1,000 条。 |
| `POST /api/transactions` | 登录 | 新建一条当前用户流水。 |
| `PUT /api/transactions/:id` | 登录 | 更新当前用户拥有的流水。 |
| `DELETE /api/transactions/:id` | 登录 | 删除当前用户拥有的流水，成功返回 `204`。 |
| `GET /api/export.csv?range=all\|7d\|week\|month\|year` | 登录 | 按所选时间范围导出当前用户或只读授权流水。 |
| `POST /api/import.csv` | 登录 | 校验并原子导入当前用户的 CSV 流水（兼容 Excel 序列日期、小数时间与浮点尾数）。 |
| `POST /api/import.xlsx` | 登录 | 解析 `.xlsx` Excel 工作表并原子导入流水（最高 4 MB / 1,000 行）。 |
| `GET/POST /api/ledger-comments`、`DELETE /api/ledger-comments/:id` | 获授权成员/账本主 | 对只读成员账本发表点评及账本主查看、回复与删除。 |
| `POST /api/household/access-requests` | 登录且已加入家庭组 | 向同家庭成员申请查看对方个人账本。 |
| `PATCH /api/household/access-requests/:requestId` | 目标成员 | 使用 `action=approve` 或 `action=reject` 处理访问请求。 |
| `DELETE /api/household/access-requests/:requestId` | 申请人/目标成员 | 申请人取消待处理申请，或目标成员撤销已生效的只读授权。 |

月参数无效或缺失时使用服务端当前月份。搜索字符串最多取 80 个字符。接口只提供当前应用需要的功能，没有通用分页、排序或公开 API Token 认证。

## 前端渲染

- `public/index.html` 提供登录/注册、总览、流水列表和录入对话框的静态骨架；`public/app.js` 作为原生 ES module 执行，不经过转译或打包。
- 页面通过 DOM API 建立流水行、分类列表和图表；收支走势图支持最近六个月按月查看或选择月份后按日查看，并以原生 SVG 绘制；每日支出分析图同样使用 SVG，分类占比、月份比较条以 CSS 宽度条显示，不依赖图表库。`Intl.NumberFormat` 用于人民币显示，`Intl.DateTimeFormat` 用于日期展示。
- 总览提供月度收支汇总、可切换的月度/逐日收支趋势和前六个支出分类；独立的“数据分析”视图提供支出环比、按有支出的日期计算的日均支出、结余率、消费天数、逐日支出图、上月收入/支出对照、全部支出分类占比和最大单笔支出。
- 游客界面复用同一套个人账本页面，因此无需注册即可体验新增、修改、删除、统计分析、CSV 导入和导出；游客会隐藏家庭组导航。登录成员在家庭组页面可向其他成员发起个人账本访问申请，获得同意后通过顶部“成员账本”标签进入只读视图。
- 所有分析数据由已登录用户的服务端查询产生，并按会话中的 `user_id` 过滤。选月后，汇总、对照、分类、逐日序列和最大单笔使用同一个月参数；逐日数组包含该月的每个自然日，没有流水的日期以 0 元显示。
- 分析口径：支出环比为 `(本月支出 - 上月支出) / 上月支出`，上月没有支出时显示“新基准”而不伪造百分比；有消费日均为本月支出总额除以至少有一笔支出的日期数；结余率为 `(本月收入 - 本月支出) / 本月收入`，无收入时不计算。它们仅描述账本已录入流水，不是预算预测或投资回报指标。
- 登录界面采用 Google 风格轻量认证卡片并结合 `theme-boot.js` / `theme-studio.js`（支持零闪烁主题引导、浅色/深色模式、预设主题、任意单色取色器、内置与本地上传自定义壁纸和动态粒子画布），不再依赖外部图床 CDN。
- 浏览器端维护当前用户、月份、收支筛选、搜索词及正在编辑的流水等内存状态；月度数据从 API 拉取。搜索输入有 180 毫秒防抖，图表支持桌面端悬停与触屏端点击查看，对话弹窗支持焦点管理与归还，表格表头支持 `aria-sort` 排序语义，分段控制器支持 `tablist` 键盘左右键切换。静态 CSS 包含窄屏布局与减少动态效果的媒体查询。
- 页面与 API 由同一个 Express origin 提供，`fetch` 使用 same-origin 凭据；项目没有独立前端路由、客户端持久化账本或服务端渲染。

## CSV 导入与导出

模板及导出列为 `date,time,type,category,amount,location,project,content`。`date`、`type`、`category` 和 `amount` 必填；其余字段可省略。“项目”表示消费场景（如“午饭，外卖”），“内容”表示具体物品（如“土豆牛肉盖浇饭”）。日期使用 `YYYY-MM-DD`；具体时间可用 `HH:mm:ss` 或 `HH:mm`；类型可用 `expense` / `income` 或“支出”/“收入”；分类必须属于服务端固定分类；金额最多两位小数。地点最长 80 字，项目与内容各最长 120 字。学生用户导入的新流水如果 CSV 不含地点列，会记录为“学校”；如果 CSV 含有但对应单元格为空，则地点保持为空。为兼容旧文件，导入仍识别旧 `note` / `备注` 列并将其值读作项目；原 `date,type,category,amount,note` 文件仍可导入。示例位于 `docs/import-example.csv`，页面模板按钮提供当天日期的 CSV 文件。

导出范围是当前用户的全部流水，而不是当前筛选月份。导出为 UTF-8 BOM 与 CRLF 换行的 CSV，金额转换回元；新增字段以 `=`, `+`, `-`, `@` 或控制字符开头的单元格会加文本前缀，以降低电子表格公式注入风险。导入采用追加写入，没有去重、覆盖或更新匹配记录的逻辑。

CSV 仅迁移流水，不包含账户、密码哈希、会话或其他用户资料。因此 SQLite 与 PostgreSQL 间切换时需要分别处理账户创建；CSV 不是数据库级备份，也不包含数据库 schema。

## 本机运行

环境要求：Node.js `>=22.13.0` 和 pnpm（仓库声明 `pnpm@11.25.0`）。项目根目录执行：

```powershell
pnpm install
pnpm dev
```

`pnpm dev` 运行 `node --watch server/index.js`，默认打开 `http://localhost:3000`。首次创建本地数据库时，非生产模式会建立演示账户和样例流水。也可注册自己的账户。

仓库包含 `.env.example` 作为变量参考。服务器启动时通过 Node.js 内置的 `process.loadEnvFile()` 加载项目根目录的 `.env.local`；该文件不存在时再尝试 `.env`。已经在操作系统或托管平台设置的同名环境变量优先，不会被文件内容覆盖。Neon CLI 的环境拉取已将连接变量写入 `.env.local`；`.env.local` 和 `.env` 都不应提交到 Git，仓库 `.gitignore` 已忽略这两个文件。Render 不读取开发机上的环境文件，部署时必须在 Render 的环境变量页面单独设置 `DATABASE_URL`。常用变量：

| 变量 | 用途 | 默认/说明 |
| --- | --- | --- |
| `PORT` | HTTP 监听端口 | `3000` |
| `HOST` | 监听地址 | 开发时 `127.0.0.1`；生产默认 `0.0.0.0` |
| `DATABASE_PATH` | SQLite 文件路径 | `./data/ledger.sqlite`；仅未设置 `DATABASE_URL` 时生效 |
| `DATABASE_URL` | PostgreSQL 连接串 | 设置后选择 PostgreSQL；生产必须设置 |
| `DATABASE_URL_UNPOOLED` | PostgreSQL 直连串 | Neon CLI 可同时拉取；供管理或迁移工具使用，应用运行时使用池化的 `DATABASE_URL` |
| `NODE_ENV` | 运行环境 | 设为 `production` 会关闭演示模式并启用生产 Cookie/代理配置 |
| `DISABLE_DEMO` | 在非生产环境关闭演示模式 | 仅字符串 `true` 生效 |

生产启动命令为 `pnpm start`。测试命令是 `pnpm test`，用于验证认证、权限隔离、输入校验和 CSV 流程。

## Neon CLI 与分支配置

Neon CLI 将当前代码目录关联到 Neon 项目和 `production` 分支。`.neon` 是本机项目指针，已加入 `.gitignore`；`.env.local` 保存本机连接变量，也已忽略。不要把这两个文件、连接串或数据库密码提交到 Git。应用的 `pg` 连接池使用 Neon 提供的池化 `DATABASE_URL` 处理 Web 请求；`DATABASE_URL_UNPOOLED` 是直连地址，适用于迁移、备份或管理任务，不应作为日常 Web 请求连接。

`neon.ts` 是 Neon CLI 使用的基础设施策略文件，不是 Express 运行代码。当前策略只保留 PostgreSQL，并对新建的非默认分支设置七天有效期；现有 `production` 分支没有额外覆盖。`neon config plan` 检查结果为无差异，因此当前不需要执行 `neon deploy`。`@neon/config` 与 `@neon/env` 放在开发依赖中，供本地 Neon 配置工具使用，不参与网站运行时请求。`.agents/skills/` 与 `skills-lock.json` 保存 Neon 及 PostgreSQL 专用的代理开发指南和版本锁定信息。

## Render 与 Neon 部署

仓库中的 `render.yaml` 定义 Render Blueprint：Node Web Service、`free` 计划、构建命令 `pnpm install --frozen-lockfile`、启动命令 `pnpm start`、健康检查 `/api/health`；设置 `NODE_VERSION=22.13.0` 与 `NODE_ENV=production`，并要求部署时提供未同步进仓库的 `DATABASE_URL`。

部署步骤：

1. 在 Neon 选择 PostgreSQL 项目与分支；Web 应用使用池化连接串。Neon CLI 可把项目环境变量拉取到本机 `.env.local`。
2. 将代码推送到 Render 可访问的 Git 仓库，在 Render 创建 Blueprint 部署。
3. 在 Render 环境变量中填写池化的 `DATABASE_URL`，不要提交连接串或数据库密码。Neon 本地 `.env.local` 不会自动传到 Render。应用启动时会在该连接所选数据库/schema 的默认搜索路径中创建账户、会话、家庭、成员、访问请求、审计日志和流水相关表。
4. 等待 `/api/health` 健康检查通过后，使用 Render 提供的服务地址访问并注册账户。生产模式不会提供演示账户。

`render.yaml` 没有声明持久磁盘。Render Free Web Service 会在 15 分钟没有入站请求后休眠，并使用临时文件系统；因此云端应使用 Neon 等外部持久 PostgreSQL，而不要把服务目录中的 SQLite 当作可靠存储。Render 会分配一个公开的 `*.onrender.com` 子域名，可先用于课程演示；它不是注册在个人名下的域名。Render 支持绑定自有域名，但域名注册与 DNS 仍需自行处理。Neon 免费计划截至 2026-11-14 的官方说明为每项目每月 100 CU-hours、1 GB 存储；额度及快照/恢复能力可能调整，应以[Render 免费服务文档](https://render.com/docs/free)、[Render 自定义域名文档](https://render.com/docs/custom-domains)和[Neon 免费额度文档](https://neon.com/docs/introduction/provisioned-compute#free-tier)为准。不要把免费额度视作 SLA 或数据库备份方案。

Render 的 `/api/health` 健康检查会执行 `SELECT 1` 验证 Neon PostgreSQL 连通性并在异常时返回 HTTP 503。`pg` 的 SSL/TLS 配置由连接串参数等驱动配置决定，应用没有单独设置强制 SSL 选项。仓库没有自动备份、恢复演练或数据库连接迁移流程。

## 设计取舍与限制

- **同一套 API 对接两种数据库：** SQLite 适合无需外部服务的本地演示；PostgreSQL 适合部署到临时文件系统之外。适配器减少业务层重复，但数据库语法与类型仍有差异。
- **行级用户隔离：** 共享 schema，通过绑定当前会话用户 ID 限定流水，部署简单；不是数据库级 RLS，未来新增查询/导出接口必须持续加入所有者过滤。
- **家庭共享账本：** `household_members` 授权访问一个家庭 `household_id`；个人流水通过 `household_id IS NULL` 与家庭流水隔离。邀请码仅创建者可见且无自动过期时间，创建者可随时轮换邀请码和移除普通成员；重要协作动作与成员只读访问会写入 `audit_logs`。
- **游客与个人账本授权：** 游客使用随机内部账户体验个人功能，不进入家庭组，且系统会按 7 天窗口自动清理过期无主游客及其关联记录；家庭成员之间的个人账本访问通过 `ledger_access_requests` 建立双向授权关系，审批后以只读方式查询，写接口和导入接口会返回 `403`，且支持随时取消申请或撤销已同意授权。
- **身份只是分类模板：** 学生、上班族、家庭身份仅用于个性化分类推荐，登录用户可通过账户设置随时修改昵称、切换分类模板、修改密码或注销账户。
- **SQLite API 是同步的：** `DatabaseSync` 调用虽然被包装成适配器 Promise，但底层 I/O 仍在 Node 主线程同步执行。对并发较高或持续生产负载不理想；部署选择 PostgreSQL 也避免依赖临时 SQLite 文件。
- **轻量启动迁移：** 启动会为旧 schema 补齐缺失列并构建索引（包括遗留 SQLite 库缺失 `household_id` 级联删除时的安全重建），不会丢弃既有记录。项目尚无独立的版本化迁移工具；更复杂的数据回填或约束变更应采用显式迁移脚本并验证两种数据库。
- **PostgreSQL 占位符转换很轻量：** 适配器通过正则把每个 `?` 替换成 `$n`，不是 SQL 解析器；当前 SQL 参数位点符合该约定，但将来 SQL 字符串字面量或注释中若出现问号，转换可能出错。
- **内存限流有部署边界：** 限流计数存在单进程 `Map` 中，扩展多个实例后计数不共享；应用重启会重置计数。
- **列表上限与导出：** 月度流水接口最多返回 1,000 条（无通用分页）；CSV 导出支持导出全部个人/授权流水。
- **导入导出不是完整迁移/备份：** CSV 只含流水、导入会追加且可能产生重复记录；用户账户和数据库 schema 需要另行管理。
- **未覆盖的边界：** 未内置第三方邮件发信服务，因此不含邮件验证和忘记密码找回邮件流；亦未内置分布式限流或数据库级备份策略。

## 主要实现文件

- `package.json`、`pnpm-lock.yaml`：运行时要求、脚本与锁定依赖版本。
- `server/index.js`：进程启动、监听地址与关闭处理。
- `server/app.js`：Express 中间件、认证、API、校验、CSV 与安全响应头。
- `server/database.js`：SQLite/PostgreSQL 适配器、表结构和演示数据。
- `public/index.html`、`public/app.js`、`public/styles.css`：静态页面结构、客户端渲染与响应式样式。
- `neon.ts`、`skills-lock.json`、`.agents/skills/`：Neon 分支策略与版本锁定的 PostgreSQL 开发技能。
- `.env.example`、`render.yaml`、`README.md`：本机环境变量参考与部署说明。
