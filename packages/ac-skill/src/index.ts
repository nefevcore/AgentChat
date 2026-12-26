// ============================================================
// ac-skill —— 技能行（SkillsService）：全局 / 本 Agent 专属 / 会话工作区
// 三源技能发现、目录注入、load_skill 与 /name 手势。发现/解析/渲染算法住
// 纯库 ac-skill-core；本行只做装配与 per-Agent 管控（把 agent-skill 的
// discovered_skills runStart 钩子映射到 loop/before-run）。正本指向：
// skill-injection-and-storage-vocab §1。
//
// 可见性：全局 <root>/skills 受 settings['skill'].whitelist 门控（name 或
// dirName 命中；空白名单 = 全部）；本 Agent 专属 files/<agentId>/skills
// （workspace.agentWorkdir，无 workspace 行回落 files/<agentId>/）不受约束；
// singles 会话挂载工作区扫描 .claude/skills、.github/skills、skills、
// .agents/skills、.dsh/skills 约定目录，同样不经 whitelist。同名遮蔽序：
// 本 Agent 专属 > 会话工作区 > 全局。
//
// 不变量：
//   · system prompt 对本行全静态；<available_skills> 经 before-run 注入面
//     落 user 行（source='skill'，跨 run 永久回放）。
//   · 判重 = 目录指纹（sha256 前 16 hex：全名 + location 前缀 + 正文指纹）
//     比对私有锚 .anchors.json + 回放在场判定（session.records 有同字节目录
//     行才判已注入——压缩边界 shadow 旧行而锚不动，仅凭锚 = 压缩后目录永久
//     失忆；读面缺席回落锚-only）。
//   · 现扫不缓存：每次消费（注入/加载/指纹）现读磁盘。
//   · 已加载技能磁盘版本 ≠ 历史注入体版本 → 注入 [技能变更] 通知行，Agent
//     自行决定是否重新 load_skill，不自动重注正文。
//   · load_skill 正文不进返回值：after-execute 登记 → before-step 驻留注入
//     → 消费点落账三段保证。
//   · /name 手势只判当前触发消息（request.messages 尾部 user 块），历史手势
//     不重扫，注入体持久在场即天然去重。
// ============================================================
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Service, type Context } from '@agentchat/cordis';
import type {} from 'ac-agents'; // ctx.agents 服务类型增强（type-only）
import type {} from 'ac-agent-loop'; // loop/* 事件类型增强（type-only，仅事件面消费）

import { inReplay, readAnchorMap, runAddress, wrapSystemReminder, writeAnchorMap } from 'ac-core-utils'; // run 地址（injectDurable 驻留注入通道锚）/ 注入体包裹（与账本回放同字节）/ 锚读写 / 回放在场判定

import type { ToolResult } from 'ac-tools';
import {
  bodyHashOf,
  buildSkillsBlock,
  discoverSkills,
  discoverWorkspaceSkills,
  escapeXml,
  filterSkills,
  isSkillName,
  readSkillBody,
  type SkillGroup,
  type SkillManifest,
  type WorkspaceSkillGroup,
} from 'ac-skill-core';

/** 行配置（cordis.yml config / bootTree configs / 构造直传） */
export interface SkillRowOptions {
  /** 数据根目录（缺省 './data'，相对 cwd；技能目录 = <root>/skills） */
  root?: string;
  /** SKILL.md 路径提示前缀（缺省 <root>/skills 的 POSIX 形） */
  locationPrefix?: string;
}

/** settings['skill'] 配置形状（per-Agent；形状由本插件自定义） */
export interface SkillSettings {
  /** 技能白名单（name 或 dirName 命中皆可；空白名单 = 全部全局技能） */
  whitelist?: string[];
}

/** 某 Agent 的技能可见态（注入与 load_skill 共用同一合成口） */
export interface AgentSkillView {
  /** 全局技能（白名单过滤后；该 Agent 可见的共享技能池） */
  global: SkillManifest[];
  /** 本 Agent 专属技能（files/<agentId>/skills；不受全局白名单约束） */
  own: SkillManifest[];
  /** 本 Agent 专属技能根目录（原始路径；无专属技能时为 undefined） */
  ownRoot?: string;
  /** 本 Agent 专属技能 SKILL.md location 前缀（POSIX 形） */
  ownPrefix?: string;
  /** 会话工作区技能组（singles 挂载工作区的多约定目录扫描；非 singles
   *  会话/未挂工作区 = 空数组） */
  workspace: WorkspaceSkillGroup[];
}

/** workspace 服务最小结构面（结构化读取，不引运行时依赖） */
interface WorkdirSource {
  agentWorkdir(agentId: string): string;
}

/** session 服务最小结构面（context 行落账 + 历史读取口；行未装时技能行只做步内注入） */
interface SessionRecordFace {
  recordContext(
    conversationId: string,
    agentId: string,
    content: string,
    extra: { source: string; label?: string; split?: boolean },
  ): void;
  /** 已落账行（跨 run 在场判定用；结构面只声明消费的字段） */
  records(conversationId: string): Promise<
    Array<{ role?: string; source?: string; agent_id?: string; content?: unknown }>
  >;
}

/** load_skill 工具输出形状（轻量化：正文不随返回值走——注入
 *  机制保证在场） */
export interface SkillLoadOutput {
  /** 技能名（<name>） */
  name: string;
  /** 来源：global = 全局共享池 / agent = 本 Agent 专属 / workspace = 会话工作区 */
  scope: 'global' | 'agent' | 'workspace';
  /** 技能目录（SKILL.md 所在目录；相对引用以此为基准） */
  baseDir: string;
  /** 注入状态：正文已注入会话上下文（context 行/步内注入），按其指令执行 */
  status: 'injected';
}

/** /name 用户调用手势（DSH SKILL_GESTURE 同款）：用户消息中以空白为界、
 *  kebab-case 的 /<name> token；行中 URL（https://）不命中 */
const SKILL_GESTURE = /(^|\s)\/([a-z0-9]+(?:-[a-z0-9]+)*)(?=\s|$)/g;

/** 扫描单条用户消息中的 /<name> 调用手势（去重保序） */
function scanSkillGestures(message: { role?: string; content?: unknown }): string[] {
  const names: string[] = [];
  if (message.role !== 'user') return names;
  const content = message.content;
  const texts = typeof content === 'string' ? [content]
    : Array.isArray(content)
      ? content.filter((b): b is { type: 'text'; text: string } =>
        typeof b === 'object' && b !== null && (b as { type?: unknown }).type === 'text'
        && typeof (b as { text?: unknown }).text === 'string')
        .map((b) => b.text)
      : [];
  for (const text of texts) {
    for (const match of text.matchAll(SKILL_GESTURE)) {
      const name = match[2];
      if (!names.includes(name)) names.push(name);
    }
  }
  return names;
}

/** 手势注入体识别：本行产出的 <system-reminder> user 消息（正文含
 *  技能指令，可能出现 /token 词形——识别以跳过扫描，防级联触发） */
function isGestureInjection(message: { role?: string; content?: unknown }): boolean {
  return message.role === 'user'
    && typeof message.content === 'string'
    && (message.content.startsWith('<system-reminder>用户以 /<name> 显式调用以下技能')
      || message.content.startsWith('<system-reminder>以下技能已加载（load_skill）'));
}

/**
 * 技能锚（per-agent×会话）：
 *   catalog = 上次注入的目录指纹（可见集 + 正文指纹）；
 *   loaded  = 已加载技能 → 已通知过的目标正文指纹（同一变更只提一次）。
 * 兼容：纯字符串（仅目录指纹）读侧归一为 { catalog }。
 */
interface SkillAnchor {
  catalog?: string;
  loaded?: Record<string, string>;
}
/** 锚值解析（ac-core-utils anchor-map 的 parse）：纯字符串归一为 { catalog }；非数组对象原样；其余非法 = 无值 */
function parseSkillAnchor(v: unknown): SkillAnchor | undefined {
  if (typeof v === 'string') return { catalog: v };
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as SkillAnchor) : undefined;
}
/** 子调用登记键：<agentId>|<conversationId>（双身份齐备才有账） */
function subcallKey(agentId: string | undefined, conversationId: string | undefined): string | undefined {
  if (agentId === undefined || conversationId === undefined) return undefined;
  return agentId + '|' + conversationId;
}

/** 技能名 → 目录定位的越界守卫（load 面路径白名单） */
function assertInside(root: string, dirName: string): string {
  const rootAbs = path.resolve(root);
  const dir = path.resolve(rootAbs, dirName);
  if (dir !== rootAbs && !dir.startsWith(rootAbs + path.sep)) {
    throw new Error(`技能目录越界（${dirName}）`);
  }
  return dir;
}

export class SkillsService extends Service {
  /** 事件闭包/工具执行访问 ctx.agents/settings、ctx.tools 注册。
   *  agentLoop 不进硬依赖（注册面无段贡献）：loop 事件订阅在事件回调内，
   *  loop 行缺席时技能行照常装配（目录/手势/加载面不受拖垮，与可选能力行
   *  「摘行不拖垮 RPC 面」红线同口径）。 */
  static inject = ['agents', 'tools'];

  private dataRoot: string;
  private skillsRoot: string;
  private locationPrefix: string;
  /** run_code 子调用技能待注入清单：键 = <agentId>|<conversationId>，
   *  值 = 本 run 内新登记的技能（name → 注入正文；after-execute 登记
   *  （已落账在场判定——重复 load 不重登记），before-step 只对新增名做
   *  驻留注入（__injected__ 记本 run 已注入者），after-run 清账——跨 run
   *  不残留） */
  private subcallPending = new Map<string, Map<string, { name: string; body: string }>>();

  constructor(ctx: Context, options: SkillRowOptions = {}) {
    super(ctx, 'skills');
    const root = options.root ?? process.env.AGENTCHAT_DATA_ROOT ?? './data';
    this.dataRoot = path.resolve(root);
    this.skillsRoot = path.join(this.dataRoot, 'skills');
    this.locationPrefix =
      options.locationPrefix ?? `${root.replace(/\\/g, '/').replace(/\/+$/, '')}/skills`;

    // 回放声明（注册制）：skill 词的回放档由本行 owning 声明——
    // wrapper（<system-reminder> 外壳 + <skill_content> 内芯，历史已烘焙）。
    // 账本行未装 = 降级缺省 wrapper（同语义，无功能损失）。
    const ledgerDecl = this.ctx.get('ledger', false) as { registerReplayPolicy?: (d: { source: string; replay: 'original' | 'wrapper' | 'none' }) => unknown } | undefined;
    ledgerDecl?.registerReplayPolicy?.({ source: 'skill', replay: 'wrapper' });

    // ---- 目录注入：before-run 指纹比对——变化才经注入面落账（消费点统一
    //      落账，首步相位行之前）。system prompt 对技能行全静态。
    //      锚指纹只答「目录变没变」，不答「模型手里还有没有」——压缩边界
    //      shadow 旧目录行而私有锚不动（锚不随账本出清），仅凭锚 = 压缩后
    //      目录永久失忆；锚命中且回放读面无同字节目录行 → 重注（落新代尾；
    //      压缩本已整段失效前缀，零边际 KV 代价）。----
    this.ctx.on('loop/before-run', async (call, next) => {
      const req = call.request;
      // 干跑（previewSystemPrompt）：只读预览不落账、不写锚——
      // 预览吃掉指纹 = 真实 run 丢目录（dryRun 无本行段贡献，纯防副作用）
      if (req.dryRun === true || call.inject === undefined) return next();
      const convId = req.conversationId;
      const agentId = req.agent;
      // 无会话键（子 Agent / loop 直连测试路径）/ 无 agent：不注入
      if (convId === undefined || agentId === undefined) return next();
      const state = this.agentSkillState(agentId, convId);
      const groups = this.agentSkillViewGroups(state);
      if (groups.length === 0) return next(); // 三源全空：不注入（load_skill 有空态线索兜底）
      const fp = this.catalogFingerprint(groups);
      const block = buildSkillsBlock(groups);
      // 可见集未变（锚）且回放在场（读面有同字节目录行）才不重注
      if (this.readAnchorFull(agentId, convId).catalog === fp
        && await inReplay(this.ctx, convId, (rows) => rows.some((r) => r.source === 'skill' && r.content === block))) return next();
      // 注入面单写：消费点统一落账（首步相位行之前）
      call.inject({ role: 'user', content: block }, { injectSource: 'skill', label: '技能目录' });
      this.writeAnchor(agentId, convId, { ...this.readAnchorFull(agentId, convId), catalog: fp });
      return next();
    }, { description: '技能目录指纹注入（指纹变化才注入）' });

    // ---- 已加载技能变更通知：before-run 对账「模型手里版本」
    //      （历史注入体正文指纹，records 读面）vs「磁盘当前版本」——不一致
    //      且本次变更尚未通知过 → 注入一条 [技能变更] 通知行（wrapper 档，
    //      系统状态变化同构），由 Agent 自行决定重新 load_skill。不自动重注
    //      正文（重注会双份正文在场 + 剥夺 Agent 的判断权）。
    //      通知锚 per-(agent×会话)：name → 已通知的目标指纹，同一变更只
    //      提一次（Agent 选择忽略 = 其判断，不反复打扰）。----
    this.ctx.on('loop/before-run', async (call, next) => {
      const req = call.request;
      if (req.dryRun === true || call.inject === undefined) return next();
      const convId = req.conversationId;
      const agentId = req.agent;
      if (convId === undefined || agentId === undefined) return next();
      try {
        const state = this.agentSkillState(agentId, convId);
        const recorded = await this.recordedSkillHashes(agentId, convId);
        if (recorded.size > 0) {
          const anchor = this.readAnchorFull(agentId, convId);
          const notified = anchor.loaded ?? {};
          const changed: Array<{ name: string; from: string; to: string }> = [];
          for (const [name, seen] of recorded) {
            const cur = this.currentHashOf(name, state);
            if (cur === undefined || cur === seen) continue; // 已不可见 / 版本一致
            if (notified[name] === cur) continue; // 同一变更已通知过
            changed.push({ name, from: seen, to: cur });
          }
          if (changed.length > 0) {
            const lines = changed.map((c) => '- ' + c.name + '（正文指纹 ' + c.from + ' → ' + c.to + '）');
            call.inject(
              { role: 'user', content: ['[技能变更] 自你上次加载后，以下技能的 SKILL.md 已更新，你上下文里的版本可能已过期：', ...lines, '按需重新 load_skill 获取最新正文；若变更与当前任务无关可忽略。'].join('\n') },
              { injectSource: 'skill', label: '技能变更 ' + changed.map((c) => c.name).join('、') },
            );
            for (const c of changed) notified[c.name] = c.to;
            this.writeAnchor(agentId, convId, { ...anchor, loaded: notified });
          }
        }
      } catch {
        // 变更通知是尽力面：读账本/磁盘失败不阻断 run
      }
      return next();
    }, { description: '已加载技能变更通知（磁盘版本 ≠ 在场版本 → 注入 [技能变更]，Agent 自行重载）' });

    // ---- /name 用户显式调用：before-run 判定 + 持久化注入——只判「当前
    //      触发消息」= request.messages 尾部连续 user 块（已服务者与后续消息
    //      之间有 context/reply 行天然分界）；命中技能经 session 落账
    //      role:'context' 行（跨 run 永久回放，KV 前缀友好）+ 同字节 append
    //      进 request.messages（当前 run 即刻生效——双写同源，无瞬态/持久漂移）。
    //      历史手势不逐 run 重扫（去重依据 = 历史 context 行在场）；mid-run
    //      steer 的手势不服务；手势未命中不补偿（一次性判定）——注入体持久
    //      在场即天然去重。
    this.ctx.on('loop/before-run', (call, next) => {
      const req = call.request;
      // 无会话键无处落账（宿主直调 agentLoop 的测试路径）：跳过判定
      if (req.conversationId === undefined || call.inject === undefined) return next();
      const state = this.agentSkillState(req.agent, req.conversationId);
      const names = this.pendingGestureNames(req.messages);
      if (names.length === 0) return next();
      // 与目录注入同一可见性口径（locateSkill 内含遮蔽序与门控）
      const bodies = names
        .map((name) => this.renderSkillContent(name, state))
        .filter((body) => body !== '');
      if (bodies.length === 0) return next(); // 未命中：一次性判定，不补偿
      // 注入面单写：消息进数组 + 消费点落账由 loop 统一承担（replay
      // 缺省 wrapper 档——注入体内容自带 reminder 外壳，original 放行防双层包裹）
      call.inject(
        { role: 'user', content: `用户以 /<name> 显式调用以下技能，按其指令执行；这些技能已内联注入，无需再经 load_skill 加载。\n${bodies.join('\n')}` },
        { injectSource: 'skill', label: '用户调用技能 ' + this.skillNamesOf(bodies), replay: 'original' },
      );
      return next();
    }, { description: '/name 手势 before-run 判定 + 注入面持久化注入（每消息一次）' });

    // ---- load_skill：按 <name> 加载完整指令（参照 DSH skill 工具） ----
    // infra 标签：技能加载属会话基础设施
    this.ctx.tools.register({
      name: 'load_skill',
      description:
        '按名称加载一个技能的完整指令正文（<available_skills> 中列出的技能：会话工作区、全局与本 Agent 专属均可；加载后按其指令执行，不再重复加载）。注意：注入型工具——返回值只有 name/scope/baseDir/status:"injected" 回执，正文不进返回值（由注入机制随后进入上下文）；程序内判定成功看 status 字段，不要把返回值当数据处理。',
      parameters: {
        type: 'object',
        properties: {
          name: {
            type: 'string',
            description: '技能名（<available_skills> 条目中的 <name>，kebab-case）',
          },
        },
        required: ['name'],
      },
      execute: (args, call) =>
        this.loadSkill(
          typeof args.name === 'string' ? args.name : '',
          call.agentId,
          call.conversationId,
        ),
    });

    // ---- load_skill 链：after-execute 登记（此处）→ before-step 驻留注入
    //      （详述见该 handler）→ after-run 收束兜底——直调与 run_code 子调用同链。
    this.ctx.on('tool/after-execute', async (call, result) => {
      if (call.name !== 'load_skill' || !result.ok) return;
      // 直接调用与 run_code 子调用同登记：返回值轻量化后正文不进返回值，
      // 直调若不经本登记 = 看到状态卡片但正文从未进上下文；两条路径同走
      // pending 登记 → before-step 注入 + 收束落账。
      const out = result.output as SkillLoadOutput | undefined;
      if (!out || typeof out.name !== 'string') return;
      const agentId = call.agentId;
      const conversationId = call.conversationId;
      const key = subcallKey(agentId, conversationId);
      if (agentId === undefined || conversationId === undefined || key === undefined) return;
      // 正文现读（返回值已轻量化）：与 loadSkill 同源 renderSkillContent
      const state = this.agentSkillState(agentId, conversationId);
      const body = this.renderSkillContent(out.name, state);
      if (body === '') return; // 读取失败（不注入坏块，与手势口径一致）
      // 同步占位（并行 load 不互覆登记）：并行子调用在各自 await 期间都见
      // pending === undefined 会各建新 Map 后互相覆盖——先同步 claim 再进
      // 异步判定。
      let pending = this.subcallPending.get(key);
      if (pending === undefined) {
        pending = new Map<string, { name: string; body: string }>();
        this.subcallPending.set(key, pending);
      }
      if (!pending.has(out.name)) {
        // 跨 run 去重：历史行里已有同版本注入体（回放已可见）→ 不登记，
        // 否则每 run 重新登记 + 每步重注入 + 收束再落一行 = 同一技能多份
        // 正文在场。扫描面经 records() 统一读面覆盖 inject 事件与 context 行。
        // 在场判据含版本：历史行指纹 ≠ 当前 SKILL.md 正文 = 模型手里的
        // 版本已过期，本次 load 视为重新加载（不去重）；版本相同才跳过。
        const recorded = await this.recordedSkillHashes(agentId, conversationId);
        if (recorded.get(out.name) === this.currentHashOf(out.name, state)) return;
        if (this.subcallPending.get(key) !== pending) {
          // await 期间 run 已收束（after-run 清账）→ 直落 context 行兜底
          this.recordSkillContext(
            agentId,
            conversationId,
            [this.renderInjectedReminder([body])],
            `已加载技能 ${out.name}`,
          );
          return;
        }
      }
      // 同 run 内重新加载且正文变了（磁盘更新）：从已注入记账中摘除——
      // 否则 __injected__ 会把它当已注入而跳过新正文（版本变更语义与跨
      // run 判重一致：变了就要再注入一次）。
      const prior = pending.get(out.name);
      if (prior !== undefined && prior.body !== body) {
        const marker = pending.get('__injected__') as unknown as { body?: string } | undefined;
        if (marker !== undefined) {
          const left = (marker.body ?? '').split('|').filter((n) => n !== '' && n !== out.name);
          pending.set('__injected__', { name: '__injected__', body: left.join('|') } as { name: string; body: string });
        }
      }
      pending.set(out.name, { name: out.name, body });
    });
    this.ctx.on('loop/before-step', (call, next) => {
      const key = subcallKey(call.agent, call.conversationId);
      const pending = key === undefined ? undefined : this.subcallPending.get(key);
      if (pending === undefined || pending.size === 0) return next();
      const names = [...pending.keys()].filter((n) => n !== '__injected__').sort();
      if (names.length === 0) return next();
      // 增量注入：injectDurable 进工作数组后后续步自然继承——每步重拼全量
      // pending（a → a+b）会让先注入的技能重复在场。__injected__ 记本 run
      // 已注入的名字，只拼新增部分。
      const marker = pending.get('__injected__') as unknown as { body?: string } | undefined;
      const injected = typeof marker?.body === 'string' && marker.body !== '' ? marker.body.split('|') : [];
      const fresh = names.filter((n) => !injected.includes(n));
      if (fresh.length === 0) return next();
      const bodies = fresh.map((n) => pending.get(n)!.body);
      // 注入体 = 裸 bodies 拼接（消费点统一包裹 wrapSystemReminder——与
      // steer/durable 同口径，防 renderInjectedReminder 外壳双层包裹）
      const content = bodies.join('\n');
      // 【run 级驻留注入（meta 随行）】仅新增技能
      // 经 injectDurable 进 execute 工作数组（后续步自然继承，驻留点进前缀
      // KV 全命中）。落账归消费点（loop inject-consumed → ac-ledger）——
      // meta 随队列 item 走，不在此处双写。持久性（跨 run 可见）由消费点
      // 落的注入行承担。
      const handle = runAddress(call.agent, call.conversationId);
      const loop = this.ctx.get('agentLoop', false) as
        | { injectDurable(handle: string, message: { role: string; content: string }, meta?: { injectSource: string; label?: string }): boolean }
        | undefined;
      if (handle !== undefined && loop !== undefined) {
        const accepted = loop.injectDurable(
          handle,
          { role: 'user', content },
          { injectSource: 'skill', label: `已加载技能 ${fresh.join('、')}` },
        );
        if (!accepted) return next(); // 无活跃 run：本步不记账，下步重试（after-run 清账）
      }
      pending.set('__injected__', { name: '__injected__', body: [...injected, ...fresh].sort().join('|') } as { name: string; body: string });
      return next();
    }, { description: 'load_skill 技能增量驻留注入（只注入本 run 新增——已注入者后续步继承）' });
    // after-run 清账：落账归消费点（loop/inject-consumed →
    // ac-ledger 统一落账）。「load 后无下一步」形态（max-steps 耗尽/中断）
    // durable 队列未消费 = 消息没进模型数组，如实不落账（无消费点语义）——
    // 跨 run 持久性由下轮 load 时的 recordedSkillContexts 判重与重新注入承担。
    this.ctx.on('loop/after-run', (request) => {
      const key = subcallKey(request.agent, request.conversationId);
      if (key === undefined) return;
      this.subcallPending.delete(key);
    });
  }

  /** 全局技能清单（每次现扫、按名称排序——与专属/工作区组同口径） */
  list(): SkillManifest[] {
    return discoverSkills(this.skillsRoot);
  }

  /** 某 Agent 可见的全局（白名单过滤）+ 本 Agent 专属技能（供注入/管理面） */
  listForAgent(agentId: string, conversationId?: string): { global: SkillManifest[]; own: SkillManifest[]; workspace: WorkspaceSkillGroup[] } {
    const state = this.agentSkillState(agentId, conversationId);
    return {
      global: state.global,
      own: state.own,
      workspace: state.workspace,
    };
  }

  /**
   * 某 Agent（+ 可选会话）的技能可见态：全局白名单 / 专属目录现扫 /
   * 会话工作区约定目录扫描。注入与 load_skill 共用——各入口看到
   * 的是同一份清单。工作区组不受 whitelist 门控（会话挂载资产）。
   */
  private agentSkillState(agentId: string | undefined, conversationId?: string): AgentSkillView {
    const state: AgentSkillView = { global: [], own: [], workspace: [] };
    // 会话工作区组（singles 挂载；其余会话形态恒空）——现扫不缓存：
    // 工作区内容随用户编辑演进，弹层/注入按需扫描成本低（约定目录 readdir）
    const wsRoot = this.workspaceOf(conversationId, agentId);
    if (wsRoot) state.workspace = discoverWorkspaceSkills(wsRoot);
    if (agentId === undefined) {
      state.global = filterSkills(this.list());
      return state;
    }
    const cfg = this.ctx.agents.settingsOf(agentId, 'skill', conversationId); // 工作区层随会话键
    let whitelist: string[] | undefined;
    if (cfg !== undefined && cfg !== null && typeof cfg === 'object') {
      const skillSettings = cfg as SkillSettings;
      if (Array.isArray(skillSettings.whitelist)) {
        whitelist = skillSettings.whitelist.filter((s): s is string => typeof s === 'string');
      }
    }
    state.global = filterSkills(this.list(), whitelist);
    const ownRoot = this.agentOwnSkillsRoot(agentId);
    // 预设/未注册 Agent 的 workdir = 数据根 → own 目录即全局 skills 目录：
    // 重复扫描只会把全局清单镜像成"专属"（skills/list 读面会看到双份），
    // 直接不计。常规 Agent（files/<id>）不受影响。
    if (ownRoot === this.skillsRoot) return state;
    const own = discoverSkills(ownRoot);
    if (own.length > 0) {
      state.own = own;
      state.ownRoot = ownRoot;
      state.ownPrefix = ownRoot.replace(/\\/g, '/');
    }
    return state;
  }

  /** 可见技能分组（目录注入渲染单源——工作区 > 全局 > 专属，遮蔽序同 locateSkill 特异性口径） */
  private agentSkillViewGroups(state: AgentSkillView): SkillGroup[] {
    const groups: SkillGroup[] = [];
    // 工作区组：随 singles 会话挂载的项目资产——不经 whitelist
    // 门控（与附件同语义：挂了就在，__standard__ 等无记忆预设同样可见）
    for (const g of state.workspace) {
      groups.push({ skills: g.skills, locationPrefix: g.locationPrefix });
    }
    if (state.global.length > 0) {
      groups.push({ skills: state.global, locationPrefix: this.locationPrefix });
    }
    if (state.own.length > 0 && state.ownPrefix) {
      groups.push({ skills: state.own, locationPrefix: state.ownPrefix });
    }
    return groups;
  }

  /**
   * 目录指纹（sha256 前 16 hex）：三源全名 + 位置 + 正文指纹序列——可见集
   * 变化（增删/改名/换组/白名单改）或任一 SKILL.md 内容变化（描述/正文）即变。
   * 含正文指纹：只算名与位置的话，SKILL.md 改动的目录卡不会重注。
   */
  private catalogFingerprint(groups: SkillGroup[]): string {
    const h = crypto.createHash('sha256');
    for (const g of groups) {
      const prefix = g.locationPrefix.replace(/\/+$/, '');
      for (const s of g.skills) h.update(prefix + '/' + s.name + '/' + (s.contentHash ?? '') + '\n');
    }
    return h.digest('hex').slice(0, 16);
  }

  /** 锚读（per-agent×会话；缺席/坏文件 → 空对象 = 视为变化；读写经 ac-core-utils anchor-map） */
  private readAnchorFull(agentId: string, conversationId: string): SkillAnchor {
    return readAnchorMap(this.anchorFile(agentId), conversationId, parseSkillAnchor) ?? {};
  }

  /** 锚写（整文件 RMW + tmp+rename 原子；fail-soft：写失败 → 下次重注同目录一次，幂等收敛） */
  private writeAnchor(agentId: string, conversationId: string, anchor: SkillAnchor): void {
    writeAnchorMap(this.anchorFile(agentId), conversationId, anchor, parseSkillAnchor);
  }

  /** 锚文件路径（files/<agentId>/skill/.anchors.json） */
  private anchorFile(agentId: string): string {
    return path.join(this.dataRoot, 'files', agentId, 'skill', '.anchors.json');
  }

  /** 本 Agent 专属技能根：workspace.agentWorkdir 唯一事实源；未装 workspace
   *  行回落 <数据根>/files/<agentId>/ 同一约定（与 ac-memory/ac-archive 口径一致） */
  private agentOwnSkillsRoot(agentId: string): string {
    const ws = this.ctx.get('workspace') as WorkdirSource | undefined;
    const dir = ws ? ws.agentWorkdir(agentId) : path.join(this.dataRoot, 'files', agentId);
    return path.join(dir, 'skills');
  }

  /**
   * 会话工作区根（singles 挂载工作区 → 本机路径；其余会话形态/未挂 = null）。
   * workspace.conversationWorkspaceRoot 唯一事实源（与沙箱基准/允许根、
   * 提示词 [工作目录] 展示同源不漂移）；workspace 行未装时回落自带链
   * （singles 记录 → listWorkspaces——技能行不因此硬依赖 workspace）。
   *
   * workdir 锚点回落：子会话键 parent~sub-x 是 agent⇄agent 对桶，singles
   * 记录结构上到不了——挂载 miss 时读 agents 服务 settings.security.workdir
   * （spawn 快照的父挂载工作区锚点，与 sandboxWorkdir 第二层同源同序：
   * 挂载 > 显式 workdir > files/<id>），子 Agent 由此继承父挂载工作区的
   * 技能可见性；常规 singles 会话真未挂载时无该锚点，不受影响。传 agentId
   * 的接线垫片照此上溯：同壳子会话经 replyConversation 链取父挂载根；非
   * 子会话垫片忽略该参。
   */
  private workspaceOf(conversationId: string | undefined, agentId?: string): string | null {
    if (!conversationId) return null;
    const ws = this.ctx.get('workspace') as
      | { conversationWorkspaceRoot?(cid: string, agentId?: string): string | null }
      | undefined;
    if (typeof ws?.conversationWorkspaceRoot === 'function') {
      const root = ws.conversationWorkspaceRoot(conversationId, agentId);
      return root !== null ? root : this.workdirAnchorOf(agentId, conversationId);
    }
    const singles = this.ctx.get('singles') as
      | { get(sid: string): { workspaceId?: string } | null }
      | undefined;
    const record = singles?.get(conversationId);
    const wsId = typeof record?.workspaceId === 'string' ? record.workspaceId : '';
    if (wsId) {
      const workspace = this.ctx.get('workspace') as
        | { listWorkspaces(): Array<{ id: string; path: string }> }
        | undefined;
      return workspace?.listWorkspaces().find((w) => w.id === wsId)?.path ?? null;
    }
    return this.workdirAnchorOf(agentId, conversationId);
  }

  /** settings.security.workdir 锚点（agents 合并面——子 Agent spawn 快照层）；无身份/无服务/无锚点 = null */
  private workdirAnchorOf(agentId: string | undefined, conversationId?: string): string | null {
    if (agentId === undefined) return null;
    const agents = this.ctx.get('agents', false) as
      | { settingsOf?(id: string, name?: string, conversationId?: string): unknown }
      | undefined;
    if (typeof agents?.settingsOf !== 'function') return null;
    const security = agents.settingsOf(agentId, 'security', conversationId);
    const v = security !== undefined && security !== null && typeof security === 'object'
      ? (security as { workdir?: unknown }).workdir
      : undefined;
    return typeof v === 'string' && v !== '' ? path.resolve(v) : null;
  }

  /** 按名定位技能（优先序 = 特异性：本 Agent 专属 > 会话工作区 > 全局） */
  private locateSkill(name: string, state: AgentSkillView): { hit: SkillManifest; root: string; scope: SkillLoadOutput['scope'] } | null {
    const ownHit = state.own.find((s) => s.name === name);
    if (ownHit) return { hit: ownHit, root: state.ownRoot as string, scope: 'agent' };
    for (const g of state.workspace) {
      const wsHit = g.skills.find((s) => s.name === name);
      if (wsHit) return { hit: wsHit, root: g.root, scope: 'workspace' };
    }
    const globalHit = state.global.find((s) => s.name === name);
    if (globalHit) return { hit: globalHit, root: this.skillsRoot, scope: 'global' };
    return null;
  }

  /** /name 手势注入的正文渲染（<skill_content> 包装）；定位不到/读取
   *  失败 → 空串（不注入坏块，模型可回落 load_skill 拿到可读错误） */
  private renderSkillContent(name: string, state: AgentSkillView): string {
    const content = this.readSkillFile(name, state);
    if (content === '') return '';
    return `<skill_content name="${escapeXml(name)}">\n${readSkillBody(content)}\n</skill_content>`;
  }

  /** SKILL.md 全文（定位不到/越界/读取失败 → 空串；渲染与指纹同一读口） */
  private readSkillFile(name: string, state: AgentSkillView): string {
    const located = this.locateSkill(name, state);
    if (!located) return '';
    try {
      const dir = assertInside(located.root, located.hit.dirName);
      return fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf-8');
    } catch {
      return '';
    }
  }

  /** 已加载技能的当前正文指纹（undefined = 技能已不可见，无版本可言） */
  private currentHashOf(name: string, state: AgentSkillView): string | undefined {
    const content = this.readSkillFile(name, state);
    return content === '' ? undefined : bodyHashOf(readSkillBody(content));
  }

  /**
   * before-run 手势判定：request.messages 尾部连续 user 块中的 /<name>
   * token（去重）——「当前触发消息」语义。历史消息不判定：
   * 其手势已被服务（注入体/技能 context 行在历史中场即天然分界），逐 run
   * 重扫重注入正是 KV 漏损的根因。注入体自身跳过（防级联）。
   */
  private pendingGestureNames(messages: { role?: string; content?: unknown }[]): string[] {
    const names: string[] = [];
    let sawInjection = false;
    for (let i = messages.length - 1; i >= 0; i--) {
      const message = messages[i];
      if (message.role !== 'user') break; // 尾部连续 user 块到非 user 为止
      if (isGestureInjection(message)) {
        // 已有注入体在块内 = 手势已服务（busy 排队重触发窗口）——天然
        // 去重：注入体之前的消息正是触发它的消息，整块跳过
        sawInjection = true;
        continue;
      }
      if (sawInjection) continue; // 注入体之前的消息：已服务过
      for (const name of scanSkillGestures(message)) {
        if (!names.includes(name)) names.push(name);
      }
    }
    return names.reverse(); // 保持消息内出现序
  }

  /**
   * 手势通道落账：session 落账 context 行（跨 run 永久回放）。
   * 工作数组 append 已由 before-run 钩子完成（同字节渲染）。
   */
  private injectSkillContext(
    agentId: string | undefined,
    conversationId: string | undefined,
    bodies: string[],
  ): void {
    this.recordSkillContext(
      agentId,
      conversationId,
      bodies,
      '用户调用技能 ' + this.skillNamesOf(bodies),
    );
  }
  /** context 行落账（session 结构化面；source:'skill' + label） */
  private recordSkillContext(
    agentId: string | undefined,
    conversationId: string | undefined,
    bodies: string[],
    label: string,
  ): void {
    if (agentId === undefined || conversationId === undefined) return;
    const session = this.ctx.get('session') as SessionRecordFace | undefined;
    if (!session || typeof session.recordContext !== 'function') return; // session 行未装：只做步内注入，不落账
    session.recordContext(conversationId, agentId, bodies.join('\n\n'), {
      source: 'skill',
      label,
    });
  }
  /** 注入体中 <skill_content> 块的技能名 → 正文指纹（去重与变更检测
   *  共用的「历史在场版本」读面。正文取 name 开标签到闭合标签之间——与
   *  renderSkillContent 写面同字节源（含两侧 \n），无属性行同样可比） */
  private recordedHashesOf(content: string): Map<string, string> {
    const out = new Map<string, string>();
    for (const m of content.matchAll(/<skill_content name="([^"]+)">\n([\s\S]*?)\n<\/skill_content>/g)) {
      const [, name, body] = m as unknown as [string, string, string];
      if (!out.has(name)) out.set(name, bodyHashOf(body));
    }
    return out;
  }

  /** 已落账技能注入体：技能名 → 注入时的正文指纹（跨 run 在场判定）：扫
   *  session.records() 统一读面 source='skill' 且 content 含 <skill_content
   *  name="<name>"> 的行。inject 事件（injectSource='skill'）经读面投影为
   *  source=injectSource 的 context 形态行，与 context 行同口径覆盖；手势
   *  行（"用户调用技能"）同源扫——两种通道口径一致。同名多行取**最新**
   *  （后扫覆盖）——在场版本 = 模型最后看到的那份。[技能变更] 通知行不含
   *  <skill_content>，天然不计入。session 行未装/读失败 → 空表（fail-open：
   *  无历史可判，登记不拦截）。 */
  private async recordedSkillHashes(agentId: string, conversationId: string): Promise<Map<string, string>> {
    const session = this.ctx.get('session', false) as SessionRecordFace | undefined;
    if (!session || typeof session.records !== 'function') return new Map();
    let records: Array<{ role?: string; source?: string; agent_id?: string; content?: unknown }> = [];
    try {
      records = await session.records(conversationId);
    } catch {
      return new Map(); // 读失败按无历史处理（fail-open，与手势口径一致）
    }
    const hashes = new Map<string, string>();
    for (const r of records) {
      if (r.source !== 'skill') continue;
      if (r.agent_id !== undefined && r.agent_id !== agentId) continue;
      const content = typeof r.content === 'string' ? r.content : '';
      // 一行可含多技能块（bodies 以 "\n\n" 拼一行落账）——逐块入表
      for (const [name, hash] of this.recordedHashesOf(content)) hashes.set(name, hash);
    }
    return hashes;
  }

  /** 子调用注入体渲染（before-step 与 after-run 兜底共用，字节同源） */
  private renderInjectedReminder(bodies: string[]): string {
    return '<system-reminder>以下技能已加载（load_skill），按其指令执行；正文已注入，无需重复加载。\n' + bodies.join('\n') + '</system-reminder>';
  }
  /** 注入体 → label 技能名串（skill_content name 提取） */
  private skillNamesOf(bodies: string[]): string {
    const names: string[] = [];
    for (const body of bodies) {
      for (const m of body.matchAll(/<skill_content name="([^"]+)">/g)) {
        if (!names.includes(m[1])) names.push(m[1]);
      }
    }
    return names.join('、');
  }
  /** load_skill 执行体：按名解析（本 Agent 专属 > 会话工作区 > 全局）+ 读正文 */
  private loadSkill(name: string, agentId: string | undefined, conversationId?: string): ToolResult {
    if (!isSkillName(name)) throw new Error(`技能名 "${name}" 非法（须 kebab-case，如 pdf-export）`);
    if (!agentId) throw new Error('技能加载需要 Agent 身份（load_skill 仅供 Agent 会话内调用）');
    const state = this.agentSkillState(agentId, conversationId);
    const located = this.locateSkill(name, state);
    if (!located) {
      // 可见目录为空时给结构性线索：三源全空 vs 目录有货但没这个名字，
      // 修复成本天差地别——空态明说，模型不盲试。
      const visible = [...state.own, ...state.workspace.flatMap((g) => g.skills), ...state.global].map((s) => s.name);
      const suffix = visible.length === 0
        ? '（当前无任何可见技能：Agent 专属/会话工作区/全局三源均空——子 Agent 会话需父在任务中指路或自带技能）'
        : visible.length <= 8
          ? `——当前可见：${visible.join('、')}`
          : `——当前可见 ${visible.length} 个技能（目录前 8：${visible.slice(0, 8).join('、')}）`;
      throw new Error(`技能 "${name}" 不存在或当前不可用（仅目录中列出的技能可加载）${suffix}`);
    }
    const dir = assertInside(located.root, located.hit.dirName);
    const file = path.join(dir, 'SKILL.md');
    let content: string;
    try {
      content = fs.readFileSync(file, 'utf-8');
    } catch (err) {
      throw new Error(`技能 "${name}" 读取失败：${err instanceof Error ? err.message : String(err)}`);
    }
    // 返回值轻量化：正文不随返回值走（run_code 场景防
    // 「返回一份 + 注入一份」双份冗余与搬运诱饵）——注入由 after-execute
    // 登记 + before-step 瞬态注入 + 收束落账三段保证；程序内分析 SKILL.md
    // 改走 read（baseDir 在返回值）。
    const output: SkillLoadOutput = {
      name: located.hit.name,
      scope: located.scope,
      baseDir: dir.replace(/\\/g, '/'),
      status: 'injected',
    };
    return { ok: true, output };
  }
}

declare module '@agentchat/cordis' {
  interface Context {
    /** 技能服务（ac-skill 提供）：全局 + 本 Agent 专属 + 会话工作区技能发现、before-run 注入、load_skill */
    skills: SkillsService;
  }
}

// KV Cache effect: Prefix-stable —— system prompt 对本行全静态（目录不进
// system）。目录注入走 before-run 注入面（消费点落账）：追加语义，零 system
// 失效；指纹未变且回放在场 → 零注入，压缩出清后重注落新代尾（压缩本已整段
// 失效前缀，零边际失效）。load_skill 正文经 durable 注入（仅追加历史），
// 不参与 system 前缀。

export const name = 'ac-skill';
// ── 扩展自述（注册制目录）：运行时零依赖（type-only import）；per-Agent 参数面
//    字段形状住 global-config.ts（agentConfig）。契约：ac-extension-core。
import type { ExtensionMeta } from 'ac-extension-core';
export const extension: ExtensionMeta = {
  name: 'skill',
  label: '技能注入',
  description: '技能目录指纹注入（before-run 指纹变化才落 context 行 + user 行双写，system 全静态；锚命中但回放读面无目录行〔压缩出清〕即重注）+ load_skill 按名加载 + /name 用户显式调用确定性注入',
  listeners: [
    { event: 'loop/before-run', role: '目录指纹注入 + /name 手势判定', description: 'Agent 循环启动前拦截：技能目录指纹变化时落 context 行（跨 run 永久回放）+ 同字节 user 行双写；当前触发消息尾部 user 块的 /<name> 判定——命中落账 + 工作数组双写（每消息一次）' },
    { event: 'loop/before-step', role: 'load_skill 技能增量驻留注入', description: '本 run 内 load_skill（直调/子调用）新登记的技能经 injectDurable 驻留注入——只注入本 run 新增（__injected__ 记账，已注入者后续步自然继承，不重拼全量）；落账归消费点 loop/inject-consumed' },
    { event: 'loop/after-run', role: 'load_skill 待注入清单清账', description: 'run 收束清 pending（durable 队列未消费 = 正文未进模型数组，如实不落账；跨 run 持久性由下次 load 时 recordedSkillHashes 判重承担）' },
    { event: 'tool/after-execute', role: 'load_skill 登记（直调/子调用）', description: 'load_skill 成功后现读正文登记 pending（已落账且版本相同 → 跨 run 重复 load 不再登记）' },
  ],
};
export const inject = ['agents', 'tools'];
export function apply(ctx: Context, options: SkillRowOptions = {}) {
  ctx.plugin(SkillsService, options);
}
