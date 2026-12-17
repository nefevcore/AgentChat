// ============================================================
// 宿主 agents 行单测（cr-540）：身份编辑面唯一写口——配置轴原子写 +
// entries/ 机制数据 + 文档 + 头像 + 模板创建（skip-if-present / preset 剥除）
// + transient 合成不落盘 + 词法闸 fail-loud。数据根恒 sandbox。
// ============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Context } from '@agentchat/cordis';
import { makeAgentsHostRow, AgentsEditService, TEMPLATE_DIR, avatarFieldsOf, listTemplates } from '../src/index.ts';
import { settingLayers } from 'ac-agents-core';

const ROOT = path.join('sandbox', 'test-host-agents-' + process.pid);
beforeEach(() => { fs.rmSync(ROOT, { recursive: true, force: true }); fs.mkdirSync(ROOT, { recursive: true }); });
afterEach(() => fs.rmSync(ROOT, { recursive: true, force: true }));

/** null = 显式省略模板目录（行不在集形态——缺省参数不能用 undefined 表达） */
async function boot(templatesDir: string | null = TEMPLATE_DIR) {
  const ctx = new Context();
  const fiber = ctx.plugin(makeAgentsHostRow({ dataRoot: ROOT, ...(templatesDir !== null ? { templatesDir } : {}) }));
  await fiber;
  return {
    ctx,
    agents: (ctx as unknown as { agents: AgentsEditService }).agents,
    async dispose() { await fiber.dispose(); },
  };
}

describe('宿主 agents 编辑面（身份文集唯一写口）', () => {
  it('配置轴：saveAgent 原子落盘 + 读回 + 目录清单 + removeAgent 删整树', async () => {
    const h = await boot();
    try {
      h.agents.saveAgent({ id: 'alpha', model: 'mock', name: '甲' });
      h.agents.saveAgent({ id: 'beta', model: 'mock' });
      expect(h.agents.agentIds()).toEqual(['alpha', 'beta']);
      expect(h.agents.getAgent('alpha')?.name).toBe('甲');
      // 落盘布局单源：agent.patch.yml（cr-918 patch 主写；无临时文件残留）
      const dir = path.join(ROOT, 'agents', 'alpha');
      expect(fs.existsSync(path.join(dir, 'agent.patch.yml'))).toBe(true);
      expect(h.agents.getAgent('alpha')?.model).toBe('mock');
      expect(fs.readdirSync(dir).filter((f) => f.endsWith('.tmp'))).toEqual([]);
      // 删身份 = 删整树（含 entries / 文档）
      h.agents.saveEntry('beta', 'timer', { entries: [] });
      expect(h.agents.removeAgent('beta')).toBe(true);
      expect(h.agents.removeAgent('beta')).toBe(false);
      expect(fs.existsSync(path.join(ROOT, 'agents', 'beta'))).toBe(false);
      expect(h.agents.agentIds()).toEqual(['alpha']);
      // 路径穿越 fail-loud
      expect(() => h.agents.saveAgent({ id: '../evil', model: 'm' })).toThrow();
      expect(() => h.agents.getAgent('../evil')).toThrow();
    } finally {
      await h.dispose();
    }
  });

  it('cr-1729 removeUnit：删设置单元文件（saveAgent 只写不删的删除半边）；缺席 = 无操作', async () => {
    const h = await boot(null);
    try {
      h.agents.saveAgent({ id: 'alpha', model: 'mock', settings: { 'permission-gate': { onAsk: 'allow' }, memory: { enabled: true } } });
      // 只写不删：合成档去掉单元后盘上文件仍在、读回复活——删除须经 removeUnit
      h.agents.saveAgent({ id: 'alpha', model: 'mock', settings: { memory: { enabled: true } } });
      expect(h.agents.getAgent('alpha')?.settings?.['permission-gate']).toEqual({ onAsk: 'allow' });
      h.agents.removeUnit('alpha', 'permission-gate');
      expect(h.agents.getAgent('alpha')?.settings).toEqual({ memory: { enabled: true } });
      expect(() => h.agents.removeUnit('alpha', 'ghost-unit')).not.toThrow();
      expect(() => h.agents.removeUnit('alpha', 'config')).toThrow('保留字');
    } finally {
      await h.dispose();
    }
  });

  it('cr-1586 get 契约面：设置读取器在宿主 agents 面上取 Agent 层（此前缺此方法 → 宿主进程内 TypeError）', async () => {
    const h = await boot(null);
    try {
      h.agents.saveAgent({ id: 'alpha', model: 'mock', settings: { inbound: { enabled: false }, timers: { timezone: 'Agent TZ' } } });
      // 契约面镜像：get ≡ getAgent；未知 id = undefined（无 Agent 层）；词法闸同源
      expect(h.agents.get('alpha')).toEqual(h.agents.getAgent('alpha'));
      expect(h.agents.get('ghost')).toBeUndefined();
      expect(() => h.agents.get('../evil')).toThrow();
      // 读取器联调：settingLayers 经 ctx.get('agents') 取到的就是本服务——
      // 宿主进程里 Agent 层读面（agentUnit / unit / chain）必须不抛且合成正确
      const r = settingLayers(h.ctx, { agentId: 'alpha' });
      expect(r.agentUnit('inbound')).toEqual({ enabled: false });
      expect(r.unit('inbound')).toEqual({ enabled: false });
      expect(r.unit('absent')).toBeUndefined();
      expect(settingLayers(h.ctx, { agentId: 'ghost' }).unit('inbound')).toBeUndefined();
      expect(r.chain('timers', 'timezone')).toEqual([
        { layer: '工作区设置（? 挂载工作区 settings.timers.timezone）', value: undefined }, // cr-1803：宿主树无 workspace 行 = 层空
        { layer: 'Agent 设置（agents/alpha/timers.json）', value: 'Agent TZ' },
        { layer: '全局 config（config.json settings.timers.timezone）', value: undefined },
      ]);
    } finally {
      await h.dispose();
    }
  });

  it('entries：entries/<key>.json 布局（timers 行直读同路径）+ 往返 + 键词法闸', async () => {
    const h = await boot();
    try {
      h.agents.saveAgent({ id: 'alpha', model: 'mock' });
      h.agents.saveEntry('alpha', 'timer', { entries: [{ id: 'e1' }] });
      h.agents.saveEntry('alpha', 'goal', [{ id: 'g1' }]);
      const file = path.join(ROOT, 'agents', 'alpha', 'entries', 'timer.json');
      expect(fs.existsSync(file)).toBe(true);
      expect(h.agents.readEntry<{ entries: Array<{ id: string }> }>('alpha', 'timer')?.entries[0].id).toBe('e1');
      expect(h.agents.readEntry('alpha', 'absent')).toBeUndefined();
      expect(() => h.agents.saveEntry('alpha', '../evil', {})).toThrow(/非法/);
      expect(() => h.agents.saveEntry('alpha', 'UpCase', {})).toThrow(/非法/);
    } finally {
      await h.dispose();
    }
  });

  it('文档：AGENT.md 唯一写口（尾换行归一）+ 非法名拒写', async () => {
    const h = await boot();
    try {
      h.agents.saveAgent({ id: 'alpha', model: 'mock' });
      h.agents.saveDoc('alpha', 'AGENT.md', '---\ntitle: 甲\n---\n\n人设正文');
      expect(h.agents.readDoc('alpha', 'AGENT.md')).toBe('---\ntitle: 甲\n---\n\n人设正文\n');
      expect(h.agents.removeDoc('alpha', 'AGENT.md')).toBe(true);
      expect(h.agents.removeDoc('alpha', 'AGENT.md')).toBe(false);
      expect(h.agents.readDoc('alpha', 'AGENT.md')).toBeUndefined();
      expect(() => h.agents.saveDoc('alpha', '../evil.md', 'x')).toThrow(/非法/);
      expect(() => h.agents.saveDoc('alpha', 'sub/AGENT.md', 'x')).toThrow(/非法/);
      expect(() => h.agents.saveDoc('alpha', 'config.json', 'x')).toThrow(/非法/);
    } finally {
      await h.dispose();
    }
  });

  it('头像：扩展名归一小写 + 旧扩展名残留回收 + 探测/删除', async () => {
    const h = await boot();
    try {
      h.agents.saveAgent({ id: 'alpha', model: 'mock' });
      h.agents.saveAvatar('alpha', Buffer.from('x'), '.PNG');
      const AVATAR = (ext: string) => path.resolve(ROOT, 'agents', 'alpha', `avatar.${ext}`);
      expect(h.agents.avatarPath('alpha')).toBe(AVATAR('png'));
      h.agents.saveAvatar('alpha', Buffer.from('y'), '.webp');
      expect(h.agents.avatarPath('alpha')).toBe(AVATAR('webp'));
      expect(h.agents.removeAvatar('alpha')).toBe(true);
      expect(h.agents.removeAvatar('alpha')).toBe(false);
      expect(h.agents.avatarPath('alpha')).toBeUndefined();
    } finally {
      await h.dispose();
    }
  });

  it('cr-1739 生效头像：预设 id 无活体 → 回落模板自带；活体盖过模板；删除只删活体', async () => {
    const h = await boot();
    try {
      const tplAvatar = listTemplates().find((t) => t.id === 'standard')!.avatar!;
      // 读侧回落不物化：数据根不落任何文件
      expect(h.agents.avatarPath('__standard__')).toBe(tplAvatar);
      expect(fs.existsSync(path.join(ROOT, 'agents', '__standard__'))).toBe(false);
      expect(avatarFieldsOf(ROOT, '__standard__', TEMPLATE_DIR)).toEqual({ hasAvatar: true, avatarVersion: expect.stringMatching(/^\d+:\d+$/) });
      // 普通身份不回落（非预设词形）；退役预设（模板缺席）亦无
      h.agents.saveAgent({ id: 'alpha', model: 'mock' });
      expect(h.agents.avatarPath('alpha')).toBeUndefined();
      expect(h.agents.avatarPath('__retired__')).toBeUndefined();
      // 用户自传活体盖过模板
      const live = path.resolve(ROOT, 'agents', '__standard__', 'avatar.png');
      h.agents.saveAvatar('__standard__', Buffer.from('mine'), '.png');
      expect(h.agents.avatarPath('__standard__')).toBe(live);
      // 删除只删活体——模板文件（出厂默认）不被触碰，读侧回落模板；再删 = 无可删
      expect(h.agents.removeAvatar('__standard__')).toBe(true);
      expect(fs.existsSync(live)).toBe(false);
      expect(h.agents.avatarPath('__standard__')).toBe(tplAvatar);
      expect(h.agents.removeAvatar('__standard__')).toBe(false);
      expect(fs.existsSync(tplAvatar)).toBe(true);
    } finally {
      await h.dispose();
    }
  });

  it('cr-1739 模板面不可用（行缺席形态）：预设头像不回落', async () => {
    const h = await boot(null);
    try {
      expect(h.agents.avatarPath('__standard__')).toBeUndefined();
      expect(avatarFieldsOf(ROOT, '__creator__', undefined)).toEqual({ hasAvatar: false });
    } finally {
      await h.dispose();
    }
  });

  it('模板面：createFromTemplate 写文集（preset 剥除）+ skip-if-present（用户数据优先）', async () => {
    const h = await boot();
    try {
      const created = h.agents.createFromTemplate('standard', 'helper');
      expect(created.id).toBe('helper');
      expect('preset' in created).toBe(false); // 创建物是真实身份（cr-880：字段退役，词形判类属）
      expect(created.name).toBe('标准模式');
      expect('preset' in h.agents.getAgent('helper')!).toBe(false);
      // 用户改过之后重入：不覆盖（幂等 skip-if-present）
      h.agents.saveAgent({ ...h.agents.getAgent('helper')!, name: '我的助手' });
      const again = h.agents.createFromTemplate('standard', 'helper');
      expect(again.name).toBe('我的助手');
      // 覆盖项（如模型引用）在模板之上生效，行集仍取模板
      const overridden = h.agents.createFromTemplate('standard', 'mini', { model: 'mock-1', provider: 'p1' });
      expect(overridden.model).toBe('mock-1');
      expect(overridden.provider).toBe('p1');
      expect(overridden.rows).toEqual(created.rows);
      expect(() => h.agents.createFromTemplate('nope', 'x')).toThrow(/模板不存在/);
      // cr-810：模板自带文档随物化落地（skip-if-present——用户编辑优先）
      const guide = h.agents.createFromTemplate('creator', 'plug-dev');
      expect(guide.settings?.['persona']).toEqual({ file: 'AGENTS.md' });
      expect(h.agents.readDoc('plug-dev', 'AGENTS.md')).toContain('load_skill');
      // cr-879：模板自带技能落地 files/<id>/skills/（skip-if-present 同语义）
      const skillFile = path.join(ROOT, 'files', 'plug-dev', 'skills', 'plugin-dev', 'SKILL.md');
      expect(fs.readFileSync(skillFile, 'utf-8')).toContain('name: plugin-dev');
      fs.writeFileSync(skillFile, '# 我的定制技能\n', 'utf-8');
      h.agents.createFromTemplate('creator', 'plug-dev'); // 重入幂等
      expect(fs.readFileSync(skillFile, 'utf-8')).toBe('# 我的定制技能\n');
    } finally {
      await h.dispose();
    }
  });

  it('模板面清单（preset-builtin 行注入）', async () => {
    const h = await boot();
    try {
      expect(h.agents.templates().map((t) => t.id)).toEqual(['standard', 'creator', 'abap-dev']);
    } finally {
      await h.dispose();
    }
    // preset-builtin 行不在集（boot 不注入模板目录）：CRUD 照常，模板面报不可用
    const bare = await boot(null);
    try {
      expect(bare.agents.templates()).toEqual([]);
      bare.agents.saveAgent({ id: 'plain', model: 'm' });
      expect(bare.agents.getAgent('plain')?.model).toBe('m');
      expect(() => bare.agents.createFromTemplate('standard', 'x')).toThrow(/模板面不可用/);
    } finally {
      await bare.dispose();
    }
  });
});
