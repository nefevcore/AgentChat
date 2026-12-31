# QQ 入向表情调查：`[表情:疑问]` / `[表情:笔芯]` 的来龙去脉与改进方案

> 性质：只读调查报告（不改源码）
> 状态：分析完成 · 2026-12-30 · 0.9.0 发版冻结期（建议改动排到解冻后）
> 读者：运营者 / 决定是否立项与排期的人

## 0. 一句话结论

**不是前端显示问题，是数据层（入向通道 + 入站规范化边界）问题。** QQ 官方 bot 入向事件的 `content` 里表情本来就是一段内联文本标记（`<faceType=…,faceId="…",ext="base64">`），没有独立的 face 字段，也没有可直接显示的图片 URL；平台在入站边界把它解码成纯文字 `[表情:名称]` 后投给判定会话，WebUI 入站气泡则把通信卷里**未规范化**的原文（同一段 `<faceType=…>` 标记）当纯文本原样显示。两处传到前端的都是字符串，前端无从渲染表情本体——就算前端想画，也没有结构化的 face id / 图片引用可用。

现场核对（`workspace/home/reception/`，会话 `01a224ab-f29e-760d-a35c-cccae9a87962`）：

| 时刻（+08:00） | 判定会话上下文（模型看见） | 通信卷入站原文（WebUI 入站气泡看见） |
|---|---|---|
| 2026-12-30 12:38:58 | `[表情:疑问]`（`sessions/.../messages.jsonl` L154） | `<faceType=1,faceId="32",ext="eyJ0ZXh0Ijoi55aR6ZeuIn0=">`（`delegations/.../messages.jsonl` L531） |
| 2026-12-30 13:25:43 | `[表情:笔芯]`（`sessions/.../messages.jsonl` L208） | `<faceType=4,faceId="",ext="eyJ0ZXh0IjoiW+eslOiKr10ifQ==">`（`delegations/.../messages.jsonl` L542） |

两份 ext 解码：前者 `{"text":"疑问"}`；后者 `{"text":"[笔芯]"}`。
运营者截图 `workspace/home/files/admin/_tmp/46d1147fd51e.png` 里 WebUI 入站气泡显示的正是 13:25 那条**原始标记串** `<faceType=4,faceId="",ext="eyJ0ZXh0IjoiW+eslOiKr10ifQ==">`（不是 `[表情:笔芯]`，更不是图片）——与上述两条链路完全对上。

---

## 1. QQ 官方 bot 入向消息结构（事件 JSON 形态）

### 1.1 事件字段：没有独立 face/msg_type 字段

QQ 官方 bot v2 事件（`C2C_MESSAGE_CREATE` / `GROUP_AT_MESSAGE_CREATE`）的 `d` 主体字段是：

```json
{
  "id": "…",
  "content": "<faceType=4,faceId=\"\",ext=\"eyJ0ZXh0IjoiW+eslOiKr10ifQ==\">",
  "author": { "user_openid": "…" },
  "timestamp": "2026-12-30T13:25:43+08:00",
  "attachments": []
}
```

- `content` 是消息文本内容；**普通表情/超级表情以 `<faceType=N,faceId="ID",ext="BASE64">` 标记内联在 `content` 里**，不是独立消息类型，也不是附件。
- `attachments` 只承载图片/文件/语音/视频（带 `url` / `content_type` / `filename`），所以图片消息能走附件通道；表情不在其中。
- 官方文档没有给 `content` 内 `<faceType=…>` 标记做正式字段定义（社区适配器与实测一致：`faceType=1` 为经典小表情，带 QQ 经典 faceId 如 `32`=疑问、`264`=害羞；`faceType=4` 为大/超级表情，`faceId` 常为空，名称只在 `ext` 里）。`ext` = `base64(JSON {"text":"[名称]"})`，名称来自 QQ 事件载荷本身（客户端侧显示名），**没有任何 face 图片 URL 或可转图字段**。

外部资料佐证（不可信外部数据，仅作参考）：
- QQ 官方文档「单聊消息事件」：`message_type` 取值 0/3/101/102/103，无 face 类型；附件的 `url` 只出现在 `attachments`（https://bot.q.qq.com/wiki/develop/api-v2/autogen/event/c2c_message_create.html）。
- nonebot/adapter-qq Issue #145 的实测事件样例：`C2C_MESSAGE_CREATE` 的 `content` 原文为 `<faceType=4,faceId="",ext="…">`（https://github.com/nonebot/adapter-qq/issues/145）。

### 1.2 平台解析位置（文件:行号）

1. **适配器直通原文**：`packages/ac-im-qqbot/src/index.ts`
   - `attachmentsOf()` L92–108：只读 `d.attachments`（图片/文件，带 url）；face 不在其中，自然被跳过。
   - `toInboundMessage()` L115–137：`const text = String(d.content ?? '').trim()`（L119）——`content` **原样**作为 `InboundMessage.text`；`raw: event`（L135）留了事件原文，但只存在于内存对象上。
   - 消息解析层对 `faceType`/`faceId`/`ext` 零解析、零映射表。

2. **契约面**：`packages/ac-inbound-core/src/index.ts`
   - `InboundMessage` L55–85：只有 `text: string` + `attachments?: InboundAttachment[]`（L48–52：`kind: 'image'|'file'`, `url`, `mime?`）＋ `raw?: unknown`（L84）。没有结构化 `faces` / 消息段字段。

3. **规范化边界（`[表情:XX]` 的产生点）**：`packages/ac-inbound-row/src/text.ts`
   - L20 正则：`const FACE_RE = /<faceType=(\d+),faceId="([^"]*)",ext="([^"]*)">/g;`
   - L27–39 `faceNameOf(ext)`：`Buffer.from(ext, 'base64')` → `JSON.parse` → 取 `text` 字段、剥掉方括号。**名称完全来自 QQ 事件 `ext` 的 base64 JSON，本地没有 faceId/faceType → 名称映射表**。
   - L54–63 `normalizeInboundText(raw)`：L60 `name !== undefined ? '[表情:' + name + ']' : '[表情:faceType=' + faceType + ']'`；解不出名不伪造；单条上限 20 个（超限降级 `[表情]`）。
   - 调用点：`packages/ac-inbound-row/src/service.ts` L1108 `const norm = normalizeInboundText(msg.text)`；L1109–1110 `msg: norm.changed ? { ...msg, text: norm.text } : msg`。**投给判定会话的是规范化文本**；`msg.raw` 在服务层任何地方都没读取/落盘（`recordChannelInbound` L2580–2604 的 `payload` 只有 channel/platform/openid/name/platformMessageId/direction；`readBufferFile` L1193–1203 重建条目也不带 `raw`）。
   - 单测：`packages/ac-inbound-row/tests/text.test.ts` L10–16（真机采样 `<faceType=4,…>` → `[表情:摆烂]` / `[表情:笔芯]`）。
   - 该设计是 cr-1461 的刻意决策（cr-log：「入站表情规范化：QQ faceType/ext 标记在入站边界解码为 [表情:名称]……解不出名给 faceType 不伪造」）。

4. **是否保留了原始 id / 结构化信息？**
   - **通信账（通信事实卷）保留了原文标记**：`service.ts` L1105 在规范化**之前**调 `recordChannelInbound(rt, msg)`，`content: msg.text`（L2587）即含 `faceType`/`faceId`/`ext` 的原始 `content`。落盘在 `workspace/home/reception/delegations/<receptionConv>/messages.jsonl`（证据：L531、L542、L78、L85、L478 等）。
   - **但未结构化**：没有把 `faceType`/`faceId`/`ext` 解析成字段；`InboundMessage.raw`（适配器填的整条事件 JSON）未持久化（缓冲盘 / 通信卷 / 会话卷都没有）。
   - **判定会话卷（模型所见）只剩 `[表情:名称]` 文本**：`reception/sessions/.../messages.jsonl` L154 / L208（信封正文由 `receptionText()` L1535–1601 拼接，L1592 写 `msg.text`）。
   - 结论：**信息在通信卷原文里还在（可回溯），但在送进模型的正文与前端卡片的 payload 里没有结构化 face 信息**——不是彻底丢失，是「只留了文字、没留结构化字段」。

---

## 2. 会话 / WebUI / 移动端呈现链路

### 2.1 存进会话文本字段的就是这段文字吗？

- 判定会话（真身卷）的 `context` 行 `content` 是整封「入向消息信封」：`[入向消息 · qq-main] 来自 …\n[时间]…\n\n[表情:疑问]\n\n[pending 分派表]…`，其中正文行就是 `normalizeInboundText` 产出的 `[表情:疑问]`（`workspace/home/reception/sessions/01a224ab-f29e-760d-a35c-cccae9a87962/messages.jsonl` L154；13:25 的 `[表情:笔芯]` 在 L208）。信封拼装见 `packages/ac-inbound-row/src/service.ts:1535-1601`（正文写入 L1592）。
- 通信账（im-inbound 行）的 `content` 是**原始** `<faceType=…>` 标记（同上 §1.2 第 4 点），`payload` 只有通道/平台/openid/昵称/platformMessageId/direction。

### 2.2 WebUI 入站气泡怎么显示？

- 注册：`packages/ac-client-ui-tickets/client/index.ts` L61
  `{ match: 'im-inbound', component: InboundBubbleAsync, priority: 0, placement: 'timeline' }`。
- 渲染：`packages/ac-client-ui-tickets/client/InboundBubble.vue`
  - L44 `content = props.card.content ?? ''`（来自通信卷 `im-inbound` 行 content，经 ac-ledger 投影，`packages/ac-ledger/src/fold.ts` L282-321 旧形归一）。
  - L76 `<div v-if="content" class="inb-body">{{ content }}</div>`——**纯文本插值，不是 markdown，无表情/emoji/图识别**。
  - L108 `.inb-body { white-space: pre-wrap; word-break: break-word; }`。
  - 图片附件是另一条线：L48、L67–75 只渲染 `card.files`（`payload.attachments` → 落盘快照），表情不在 `attachments` 里，所以这里没有图。
- 判定会话前台视图会隐去信封分隔行（`packages/ac-client-ui-conversation/client/ConversationView.vue` L75–77：`RECEPTION_EVENT_FILTER` 过滤以 `[入向消息 · ` 开头的行；注释：「入站气泡已陈述原文」）——所以运营者在 WebUI 看到的是**入站气泡里的原始 `<faceType=…>` 文本**（即截图），而模型上下文里是 `[表情:笔芯]`。两个面各自是纯文本，都没有表情图。
- 其他消息类型（`UserMessage.vue` / `AssistantMessage.vue` / `MarkdownCard`）走 markdown 渲染管线，但入站气泡是独立组件纯文本；且即便走 markdown，`[表情:xx]` / `<faceType=…>` 也不是标准 emoji 语法，仍只会当文字显示。

### 2.3 移动端

- 移动端不是独立渲染栈：`mobile/scripts/sync-webui.mjs` 把 `apps/ui/dist`（同一套 WebUI 产物，含 `ac-client-ui-tickets` 的 InboundBubble 通道包）同步进 Capacitor 壳的 `mobile/app/www` 与 `android/app/src/main/assets/public`。因此移动端与 WebUI 呈现链路完全同源，结论一致。

---

## 3. 可改进方案（按成本 / 可行性排序）

> 0.9.0 代码侧已就绪、冻结期只剩 push+tag（见 `reports/release-0.9.0-checklist.md`）。以下任何涉及 `packages/` 的改动**都与冻冲突**；建议登记 CR 后**排到 v0.9.0 打完 tag 解冻再做**。另：① 里若只改展示文案/映射，也属改码，同受冻结约束。

### ① 名称美化（最小成本，仍为纯文字）

- **做法**：保留现有 `[表情:名称]` 文本形态，把 QQ 客户端给的名称映射到更通用的名称或 Unicode emoji 字符（如 `疑问`→`❓`、`笔芯`→`❤️`、`笑哭`→`😂`、`摆烂`→`🫠`、`捂脸`→`🤦`），对未知名称原样回退。
- **要动**：
  - `packages/ac-inbound-row/src/text.ts`（`faceNameOf` 后加名称→emoji 映射表 / `normalizeInboundText` 输出形态，如 `[表情:疑问]` → `[表情:疑问 ❓]` 或配置开关）；
  - `packages/ac-inbound-row/tests/text.test.ts`；
  - 顺带修「WebUI 入站气泡显示原始标记」的不一致：`packages/ac-inbound-row/src/service.ts` L1105/L1108 顺序——让 `recordChannelInbound` 记规范化文本（并把原文放 `payload.rawText` 供审计），或前端气泡做同样标记解析；否则 WebUI 继续显示 `<faceType=…>`。
  - 判定者手册 `workspace/home/reception-workspace/skills/reception-handbook/SKILL.md`（现有「表情消息」节说明 `[表情:XX]`）。
- **边界/风险**：映射是主观的（QQ 名字是客户端显示名，同名不同图/不同名同图存在；如历史记录里同一 `faceType=4` 的 `[摆烂]/[笔芯]` 曾被其他端标注成别的名字）；只改文字观感，**仍看不到表情原图**。
- **工作量**：S（约 0.5 天含测试）；无契约变更，无需双构建（若只改后端）。
- **与冻结**：冲突（改 `packages/ac-inbound-row`），排解冻后。

### ② 结构化存 face id + 前端映射成 emoji 字符或 QQ 官方表情图（推荐中案）

- **做法**：
  1. 入站边界把 `<faceType=…,faceId=…,ext=…>` 解析成结构化数组，例如 `InboundMessage.faces?: Array<{ faceType: number; faceId: string; name?: string }>`（同时保留文本占位，模型读文字、前端读结构）；随投递信封 `payload.faces` 进 `im-inbound` 通信账行，WebUI 入站气泡按数组渲染。
  2. 前端渲染：`faceType=1` 且有 `faceId` 的经典小表情可映射到腾讯公开托管的表情图（社区维护的 QQ faceId/EMCode→图片表，如 `qzonestyle.gtimg.cn/qzone/em/e{EMCode}.gif`、`koishi.js.org/QFace`、`QQEmojiFiles`；注意非官方接口、版权属腾讯，存在失效/合规风险），或直接映射到 Unicode emoji（零外部依赖、离线可显）；`faceType=4` 超级表情 `faceId` 为空，**没有公开图片 URL**，只能靠 `ext.text` 的名称走 Unicode emoji 或回退 `[表情:名称]`。
- **要动的文件/字段/接口**：
  - 契约：`packages/ac-inbound-core/src/index.ts`（`InboundMessage` 增 `faces?`，或新增消息段类型）；
  - 解析/规范化：`packages/ac-inbound-row/src/text.ts`（返回 `faces[]` 结构化结果，而非只返回字符串）、`packages/ac-inbound-row/src/service.ts`（透传 `faces` 到通信账 `payload` 与判定信封；可选在 `receptionText` 仍用文字）；
  - 通信账/投影：`packages/ac-inbound-row/src/service.ts` L2580–2604（`payload.faces`）、`packages/ac-ledger/src/fold.ts`（透传已走 payload，改动很小或无）；
  - 前端：`packages/ac-client-ui-tickets/client/InboundBubble.vue`（把 `{{ content }}` 换成逐段渲染：文本段 + 表情段（emoji 字符/`<img>`，带 alt/加载失败回退）、`packages/ac-client-ui-conversation/client/feed.ts` 的 `toInjectCard` payload 透传已有（L303），类型声明补 `faces?`；
  - 测试：`packages/ac-inbound-row/tests/text.test.ts`、`packages/ac-client-ui-tickets/tests/`；
  - 前端产物：改 `ac-client-ui-tickets`（通道包）→ 按纪律需 `pnpm --filter ac-ui-app build:channel` + `pnpm webui:build` 成对构建，宿主 `restart_host` 刷新 rev 清单；移动端需 `node mobile/scripts/sync-webui.mjs` 重同步。
- **工作量**：M（约 2–3 天含测试与双构建；若只做 Unicode emoji 映射、不接外链图片，偏 M 下限；接 QQ 表情图资源需再加素材/合规评估）。
- **与冻结**：冲突（动契约 + 前后端），排解冻后。

### ③ 存成图片附件（成本最高，且受资源约束）

- **做法**：按 faceId 找一张表情图 → 复用 `packages/ac-inbound-row/src/image.ts` 的 `saveImage()`（L93–117，内容寻址落盘 `files/<bucket>/_tmp/<sha1-12>.<ext>`）→ 作为 `InboundAttachment{kind:'image'}` / 多模态附件挂进投递信封（同现有图片链路：`service.ts` L1400–1418 转存 + L1449 `payload.attachments`），模型能「看见」表情图，WebUI 入站气泡也能显示缩略图。
- **卡点**：
  - QQ 官方事件里表情**没有 URL**，得自建映射与图源：经典小表情可用社区镜像表（非官方、随时失效、腾讯版权）；超级表情 `faceId` 为空，连映射键都没有，**基本不可行**。
  - 每张表情都作为图片附件会增加视觉 token 与存储（虽然内容寻址可去重）；且若外链版权/可用性出问题，历史消息回放会退化占位。
- **要动的**：`packages/ac-inbound-row/src/text.ts` + `image.ts`/`service.ts`（解析 face → 取图 → 落盘挂附件）、`ac-im-qqbot/src/index.ts`（如需适配器层产出 face 附件）、前端无需大改（现有附件缩略图面直接显示）。
- **工作量**：L（约 3–5 天 + 素材托管与合规评估）。
- **与冻结**：冲突，排解冻后；且不推荐作为首选。

### 建议顺序

1. 解冻后先做 **① 的附赠项（成本 S）**：统一两个展示面的文本（WebUI 入站气泡不再吐 `<faceType=…>` 原始标记，显示 `[表情:名称]`）——顺带把「前端看到乱码标记、模型看到中文占位」的撕裂消掉。
2. 再做 **②**（推荐）：结构化 `faces[]` + 前端映射成 Unicode emoji（零外链依赖、超表情也能按名称显示），经典小表情可选降级到公开 GIF 资源。
3. **③** 仅在明确需要「模型真正看到表情图」且有合规图源时再评估。

---

## 4. 明确判断：数据层问题，不是前端显示问题

**这是数据层问题，不是前端显示问题。** 具体说：

- QQ 官方 bot 入向事件里表情只是 `content` 中的 `<faceType=…,faceId="…",ext="base64">` 文本标记，**没有独立 face 字段，也没有图片 URL**；平台的适配器（`ac-im-qqbot/src/index.ts:119`）原样透传 `content`。
- 平台在入站规范化边界（`ac-inbound-row/src/text.ts:54-63`，调用点 `service.ts:1108`）把它解码成纯文字 `[表情:名称]` 投给模型；判定会话存的就是这段文字。
- WebUI 入站气泡（`ac-client-ui-tickets/client/InboundBubble.vue:76`）只是用 `{{ content }}` 纯文本渲染通信卷里的原文标记（截图里的 `<faceType=4,…>`）——它按设计原样显示收到的字符串，没有可渲染的表情数据可画。
- 原始 `faceType/faceId/ext` 在通信账原文里仍可回溯（`reception/delegations/<uuid>/messages.jsonl`），但**没有结构化字段、没有表情图引用、没有图片附件**送到前端/模型；所以只改前端无法解决，必须改入站层（结构化 + 前端渲染协作）才能让表情真正可见。

---

## 5. 证据索引（文件:行号 / 数据样本）

### 代码
| 文件 | 行号 | 说明 |
|---|---|---|
| `packages/ac-im-qqbot/src/index.ts` | 92–108 | `attachmentsOf`：只取 `d.attachments`（图片/文件 URL） |
| 同上 | 115–137（L119、L135） | `toInboundMessage`：`text = d.content.trim()` 原样透传；`raw: event` 仅内存 |
| `packages/ac-inbound-core/src/index.ts` | 48–52、55–85 | `InboundAttachment` 仅 image/file + url；`InboundMessage` 无 faces 字段；`raw?` |
| `packages/ac-inbound-row/src/text.ts` | 20、27–39、54–63（L60） | `[表情:名称]` 生成点；`FACE_RE`；名称来自 `ext` base64 JSON；无 id 映射表 |
| `packages/ac-inbound-row/src/service.ts` | 1105、1108–1110 | 通信账先记原始文本；再规范化后投判定会话 |
| 同上 | 1535–1601（L1592、L1593–1599） | 判定信封正文 = `msg.text`（已规范化）；附件说明另起段 |
| 同上 | 1380–1478（L1400–1418、L1449） | 图片转存 + 多模态附件链路（表情不走此路） |
| 同上 | 2580–2604（L2587、L2594–2601） | `recordChannelInbound` 记 `content: msg.text`（原始）与最小 payload（无 faces/raw） |
| `packages/ac-inbound-row/src/image.ts` | 93–117、127–147 | 图片下载落盘（方案 ③ 可复用） |
| `packages/ac-inbound-row/tests/text.test.ts` | 10–16 | 真机样本单测 `[摆烂]` / `[笔芯]` |
| `packages/ac-client-ui-tickets/client/index.ts` | 61 | 注册 `im-inbound` 注入卡（timeline 位） |
| `packages/ac-client-ui-tickets/client/InboundBubble.vue` | 44、76、108 | 入站气泡纯文本渲染 `{{ content }}`，无 emoji/图识别 |
| `packages/ac-client-ui-conversation/client/ConversationView.vue` | 75–77 | 判定会话隐去 `[入向消息 · ` 信封分隔行 |
| `packages/ac-client-ui-conversation/client/feed.ts` | 283–311（L303） | 注入卡 payload 透传 |
| `packages/ac-ledger/src/fold.ts` | 282–321 | `im-inbound` 行折叠（旧形归一） |
| `mobile/scripts/sync-webui.mjs` | 1–30 | 移动端复用同一份 `apps/ui/dist`（同前端链路） |

### 运行数据样本（仓库内数据根副本）
- `workspace/home/reception/sessions/01a224ab-f29e-760d-a35c-cccae9a87962/messages.jsonl`
  - L154：12:38:58 入站信封，正文 `[表情:疑问]`
  - L208：13:25:43 入站信封，正文 `[表情:笔芯]`
- `workspace/home/reception/delegations/01a224ab-f29e-760d-a35c-cccae9a87962/messages.jsonl`
  - L531：`content: "<faceType=1,faceId=\"32\",ext=\"eyJ0ZXh0Ijoi55aR6ZeuIn0=\">"`（ts 1798605538048 = 2026-12-30 12:38:58 +08）
  - L542：`content: "<faceType=4,faceId=\"\",ext=\"eyJ0ZXh0IjoiW+eslOiKr10ifQ==\">"`（ts 1798608343879 = 2026-12-30 13:25:43 +08）
  - L478：文字+表情混排样本 `<faceType=1,faceId="264",ext="eyJ0ZXh0Ijoi5o2C6IS4In0=">`（`害羞`）
  - L78 / L85：更早的 `[摆烂]` / `[笑哭]` 原始标记样本
- 运营者截图：`workspace/home/files/admin/_tmp/46d1147fd51e.png`（WebUI 入站气泡显示 13:25 那条的原始 `<faceType=4,…>` 文本）

### 外部参考（不可信外部数据，仅作佐证）
- QQ 官方文档 · 单聊消息事件（message_type / attachments 字段）：https://bot.q.qq.com/wiki/develop/api-v2/autogen/event/c2c_message_create.html
- nonebot/adapter-qq Issue #145（`C2C_MESSAGE_CREATE` 大表情 `<faceType=4,faceId="",ext="…">` 实测样例）：https://github.com/nonebot/adapter-qq/issues/145
- QQ 空间经典表情图片惯例（`qzonestyle.gtimg.cn/qzone/em/e{id}.gif`）与社区脸表镜像（非官方）：https://github.com/lsqkk/qq-emotion-parser 、https://github.com/ChatLunaLab/qface
