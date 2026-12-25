// ============================================================
// header-overflow-menu.test.ts —— 会话头窄屏折叠契约（cr-1799）
// 顶栏控件跨 4 个前端行包：窄屏折叠 = 宿主渲染溢出菜单 + 各行动作组件窄屏
// 自隐 + 各行经 conversation:header-menu 数据席贡献菜单项（onClick 经总线
// 转交挂载中的组件执行）。三段接线任何一处走散，表现都是「窄屏头部挤爆」
// 或「菜单项点了没反应」这类肉眼才发现的回归——本测试锁死接线与席位账。
// ============================================================
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { resolveHeaderMenuItems, HEADER_MENU_SLOT } from '../client/header/headerMenu.ts';

const here = dirname(fileURLToPath(import.meta.url));
const read = (p: string) => readFileSync(join(here, p), 'utf8');

const header = read('../client/header/ConversationHeader.vue');
const convIndex = read('../client/index.ts');
const agentsIndex = read('../../ac-client-ui-agents/client/index.ts');
const agentActions = read('../../ac-client-ui-agents/client/AgentHeaderActions.vue');
const singlesIndex = read('../../ac-client-ui-singles/client/index.ts');
const singleActions = read('../../ac-client-ui-singles/client/SingleHeaderActions.vue');
const jobsIndex = read('../../ac-client-ui-jobs/client/index.ts');
const jobsChip = read('../../ac-client-ui-jobs/client/ConversationJobsChip.vue');

describe('会话头窄屏折叠（cr-1799）', () => {
  it('宿主：视图选择器窄屏让位溢出菜单（同一 ui.narrow 单源，派发同一处理函数）', () => {
    expect(header).toMatch(/<Select\s+v-if="viewSelector && !ui\.narrow"/);
    expect(header).toMatch(/<HeaderOverflowMenu\s+v-if="ui\.narrow"/);
    expect(header).toContain('@select="onViewSelect"');
    expect(header).not.toContain('.chat-header .view-select { max-width: 140px; }');
  });

  it('数据席：声明在场（list·data·pub）+ 两条动作行的 seats 账含新席', () => {
    expect(convIndex).toContain(`'${HEADER_MENU_SLOT}': { kind: 'list'; data: true; public: true }`);
    expect(convIndex).toMatch(/ctx\.slots\.declare\(\{\s*key: HEADER_MENU_SLOT,\s*kind: 'list',\s*data: true,\s*public: true/);
    for (const pkg of ['ac-client-ui-agents', 'ac-client-ui-singles']) {
      const seats = JSON.parse(read(`../../${pkg}/package.json`)).ac.faces.web.seats as string[];
      expect(seats, pkg).toContain(HEADER_MENU_SLOT);
    }
  });

  it('动作行：按钮窄屏自隐 + 菜单项按 owner 上下文求值 + onClick 经总线转交挂载中的组件', () => {
    const rows: Array<[string, string, string]> = [
      [agentsIndex, agentActions, 'useAgentHeaderActionsBus('],
      [singlesIndex, singleActions, 'useSingleHeaderActionsBus('],
    ];
    for (const [idx, comp, bus] of rows) {
      expect(idx).toContain(`ctx.slots.register('${HEADER_MENU_SLOT}'`);
      expect(idx).toMatch(/meta:\s*\{\s*def:\s*\(data: unknown\)/);
      expect(comp).toContain('<template v-if="!ui.narrow">');
      expect(comp).toContain(bus);
    }
    // 危险项标 danger（宿主着 err 墨色档）
    expect(agentsIndex).toMatch(/label: '删除 Agent', icon: 'trash', danger: true/);
  });

  // cr-1799 拆分 → cr-1846 换源归位：子Agent chip 的数据源是 subagentBoard（cr-752 起
  // jobBoard 无 subagent 条目——留在 jobs 行按 kind 过滤 jobBoard 即恒不渲染）
  it('任务 chip 拆分（cr-1799）→ cr-1846 归位：jobs 行只供后台任务 chip；子Agent chip 归 subagent 行、数据源 subagentBoard 会话域清单', () => {
    const subIndex = read('../../ac-client-ui-subagent/client/index.ts');
    const subChip = read('../../ac-client-ui-subagent/client/ConversationSubagentChip.vue');
    expect(jobsIndex).toMatch(/id: 'jobs-chip',[\s\S]*?order: 10,\s*\}\)/);
    expect(jobsIndex).not.toContain("id: 'subagent-chip'");
    expect(jobsChip).not.toMatch(/\bkind\??:/); // 单种类化：无 kind prop
    expect(subIndex).toMatch(/ctx\.slots\.inject\('conversation:header-widget'[\s\S]*?id: 'subagent-chip',[\s\S]*?order: 12,/);
    expect(JSON.parse(read('../../ac-client-ui-subagent/package.json')).ac.faces.web.seats).toContain('conversation:header-widget');
    // 数据源 = 会话域清单（服务端过滤）+ 停止走 subagentBoard；卸载释放会话键
    expect(subChip).toContain('board?.forConversation(cur)');
    expect(subChip).toContain('board?.releaseConversation(');
    expect(subChip).toContain('void board?.stop(id);');
    expect(subChip).not.toMatch(/\?\.jobBoard/); // 不再消费 jobs 域投影（cr-752 起无 subagent 条目）
    expect(jobsChip).not.toContain('cj-section-title');
  });
});

describe('resolveHeaderMenuItems（数据席解析面）', () => {
  const onClick = () => {};
  const renameDef = (d: unknown) => ((d as { form: string }).form === 'single'
    ? { id: 'ren', label: '重命名会话', icon: 'pencil', onClick }
    : null);

  it('静态 def 与求值 def 混排：null / 坏形状 / 无 def 跳过，order 升序', () => {
    const out = resolveHeaderMenuItems([
      { id: 'a', order: 31, meta: { def: { id: 'del', label: '删除', danger: true, onClick } } },
      { id: 'b', order: 30, meta: { def: renameDef } },
      { id: 'c', order: 5, meta: { def: { id: 'bad', label: 42, onClick } } },
      { id: 'd', order: 5, meta: { def: { id: 'nope', label: 'x' } } },
      { id: 'e', order: 32, meta: {} },
    ], { form: 'single' });
    expect(out.map((i) => i.id)).toEqual(['ren', 'del']);
    expect(out[1].danger).toBe(true);
  });

  it('形态 gate：非目标形态不画；缺省 order 与 SlotEntry 同值（100，排在显式小 order 之后）', () => {
    const out = resolveHeaderMenuItems([
      { id: 'late', meta: { def: { id: 'late', label: 'L', onClick } } },
      { id: 'b', order: 30, meta: { def: renameDef } },
    ], { form: 'direct' });
    expect(out.map((i) => i.id)).toEqual(['late']);
    const gated = resolveHeaderMenuItems([{ id: 'b', order: 30, meta: { def: renameDef } }], { form: 'group' });
    expect(gated).toEqual([]);
  });

  it('求值异常隔离（cr-1997）：单条 def 抛错 → warn 跳过该条，其余条目照常（主区不崩）', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const out = resolveHeaderMenuItems([
      { id: 'boom', order: 10, meta: { def: () => { throw new Error('cannot get property "roster" without inject'); } } },
      { id: 'b', order: 30, meta: { def: renameDef } },
    ], { form: 'single' });
    expect(out.map((i) => i.id)).toEqual(['ren']);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][1])).toBe('boom');
    warn.mockRestore();
  });
});

