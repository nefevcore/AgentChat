// ============================================================
// cr1114-faces.test.ts —— cr-1114 批1 三面验收（cr-1121 换契约缓存源）
//
// 目的态：白名单/程序化会话首 run 即见 timer 与 update_agent_profile——
//   ① tc-base 会话工具面（llmToolFace 单源 → toolDefs）含二者
//   ② singles + tc-programmatic 会话**首 run** 物化的前缀快照即含
//      GUIDELINES_TIMER 段与 PTC_SDK 中的 timer 声明（非 run 2 收敛）
// 真壳 boot（bootShell——骨架行全量；静态面 = 宿主写契约缓存，本测试
// 种真宿主同款缓存——timer-face/profile-face 贡献并集）。
// ============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bootShell, type ShellBootResult } from '../boot.ts';
import { makeEnvelope } from 'ac-envelope-core';
import { readPrefixSnapshot } from 'ac-shell-conversation/src/prefix-snapshot.ts';
import { writeAgentConfig, writeAgentPatchV3At, rowsToMenuDefs } from 'ac-agents-core';
import { readCatalog } from 'ac-rowset-core';

const ROOT = path.join('sandbox', 'test-cr1114-faces-' + process.pid);
const CATALOG = fileURLToPath(new URL('../../catalog/row-catalog.json', import.meta.url));

beforeEach(() => fs.mkdirSync(ROOT, { recursive: true }));
afterEach(() => fs.rmSync(ROOT, { recursive: true, force: true }));

/** 能力行定义面（catalog 非骨架行）——rowsToMenuDefs 的展开源 */
function capabilityRows(): Array<{ id: string; name?: string; requires?: string[] }> {
  return readCatalog(CATALOG).rows
    .filter((r) => r.tree === 'shell' && r.zone !== 'skeleton')
    .map((r) => ({
      id: r.id,
      ...(r.path !== undefined ? { name: 'link:' + r.path } : {}),
      ...(r.requires !== undefined ? { requires: r.requires } : {}),
    }));
}

/**
 * Agent 播种：rows = 行集点名（v3 菜单片段定义面）。
 * 注意与 toolFaceOf 的 include 词形区分——后者只影响工具名展开，不驱动行装配
 *（行装配 = 骨架 ∪ patch defs ∪ installed，menu-assembly §六）。
 */
function seedAgent(id: string, rows?: string[]): void {
  writeAgentConfig(ROOT, { id, model: 'mock', ...(rows !== undefined ? { rows } : {}) } as never);
  const dir = path.join(ROOT, 'agents', id);
  fs.mkdirSync(dir, { recursive: true });
  const { defs, fingerprints } = rowsToMenuDefs(rows, capabilityRows());
  writeAgentPatchV3At(dir, defs, fingerprints);
}

/**
 * 契约缓存直投（真宿主 = host-face 行 discover 处理器落盘的注册面聚合
 * 契约；cr-1121 起壳侧 boot 静态面数据源——timer-face + profile-face
 * 贡献并集同款，GUIDELINES_TIMER 带 promise 标记）。
 */
function seedContractCache(): void {
  fs.mkdirSync(path.join(ROOT, 'meta'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'meta', 'host-face-contract.json'), JSON.stringify({
    version: 1,
    tools: [{
      name: 'timer',
      description: '管理定时任务（cr-1147 探测循环）：set 安排一条探测任务（code = 判定脚本 (a, u) => ({ action?, next?, state?, active? })，落盘前自动干跑自检）；test 干跑看 verdict；list 查看条目；cancel 按 id 取消。会话维度：在哪个会话设置就回哪个会话。',
      parameters: { type: 'object', properties: { action: { type: 'string', enum: ['set', 'list', 'cancel', 'test'] }, code: { type: 'string' }, label: { type: 'string' }, entry_id: { type: 'string' } }, required: ['action'] },
    }, {
      name: 'update_agent_profile',
      description: '更新 Agent 档案（name/description/system/persona/tools/maxSteps/settings）。默认改自己，具备 admin 能力可改他人；name 是显示名称（名册/群聊展示），description 是一句话简介（不影响显示名）；persona 写入 Agent 目录 AGENTS.md。',
      parameters: { type: 'object', properties: { fields: { type: 'object' } }, required: ['fields'] },
    }],
    sections: [{
      name: 'GUIDELINES_TIMER',
      text: '主动安排：值得持续跟进或适时提醒的事项，主动用 timer(action="set") 安排，不必等用户指令。定时器 = 探测循环 + 判定脚本：宿主按脚本 next 周期探测，action 有值才唤醒你（静默轮零 token）。',
      promise: true,
      gate: { toolsAny: ['timer'] },
    }],
    facts: ['singles', 'group'],
  }), 'utf-8');
}

/** singles 注册表直投（SinglesShim 读面——meta/sessions/） */
function seedSingles(sid: string): void {
  const dir = path.join(ROOT, 'meta', 'sessions');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '.singles-registry.json'), JSON.stringify({ version: 1, entries: { [sid]: {} } }), 'utf-8');
}

/** conv-settings 直投（壳内 ConvSettingsShim 读面） */
function seedConvSettings(sid: string, patch: Record<string, string>): void {
  fs.mkdirSync(path.join(ROOT, 'conv-settings'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'conv-settings', sid + '.json'), JSON.stringify(patch), 'utf-8');
}

async function boot(agentId: string): Promise<ShellBootResult> {
  fs.copyFileSync(CATALOG, path.join(ROOT, 'row-catalog.json'));
  return bootShell({ dataRoot: ROOT, agentId, catalogFile: CATALOG, mockProvider: true });
}

describe('cr-1114 批1 三面验收（宿主能力面承诺面）', () => {
  it('① 白名单 Agent：tc-base 会话工具面含 timer 与 update_agent_profile（boot 即在册，无需首 run）', async () => {
    // 能力行 host-face-tools 点名（cr-1934：宿主代理工具归能力行，骨架管道零工具面）
    seedAgent('timerable', ['fs-tools', 'host-face-tools']);
    seedContractCache(); // 宿主写契约缓存在数据根（真宿主 discover 落盘同款）
    const shell = await boot('timerable');
    try {
      const conv = shell.ctx.get('conversation', false) as { toolDefs(conversationId?: string): { names: string[] } } | undefined;
      expect(conv).toBeDefined();
      const names = conv!.toolDefs('u~timerable').names;
      expect(shell.rowset.rowIds).toContain('fs-tools'); // 点名行已装配
      expect(names).toContain('timer');
      expect(names).toContain('update_agent_profile');
      expect(names).toContain('read'); // 点名行工具照旧在面
    } finally { await shell.close(); }
  });

  it('② singles tc-programmatic 会话：首 run 快照即含 GUIDELINES_TIMER 段与 PTC_SDK timer 声明', async () => {
    seedAgent('timerable', ['run-code', 'host-face-tools']);
    seedContractCache();
    const sid = 'sid-cr1114-prog';
    seedSingles(sid);
    seedConvSettings(sid, { toolMode: 'tc-programmatic' });
    const shell = await boot('timerable');
    try {
      expect(shell.rowset.rowIds).toContain('run-code');
      const conv = shell.ctx.get('conversation', false) as unknown as {
        receiveEnvelope(env: unknown, opts: { fresh: boolean }): Promise<unknown>;
      };
      await conv.receiveEnvelope(makeEnvelope({
        uuid: sid, requestId: 'cr1114-r1', sender: 'user', to: 'timerable',
        payload: { text: '第一问' },
      }), { fresh: true });
      // 首 run 物化的快照（无第二次 run）
      const snap = readPrefixSnapshot(ROOT, sid);
      expect(snap).not.toBeNull();
      const byName = new Map(snap!.sections.map((s) => [s.name, s.text]));
      // 远程段：GUIDELINES_TIMER（壳内无本地 owner，宿主承诺面提供）
      expect(byName.get('GUIDELINES_TIMER')).toContain('主动用 timer(action="set")');
      // SDK 投影：PTC_SDK 段文本含 timer 声明
      const ptc = byName.get('PTC_SDK') ?? '';
      expect(ptc).toContain('timer');
      expect(ptc).toContain('update_agent_profile');
    } finally { await shell.close(); }
  });
});
