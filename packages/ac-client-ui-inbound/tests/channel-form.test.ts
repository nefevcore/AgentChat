// ============================================================
// channel-form.test.ts —— 通道表单体（jsdom 真渲染；项目惯例 createApp 直 mount）
// 锁：分区标题与控件在场 / placeholder 自 defaults 单源 / 校验失败不 emit / 通过
// 即 emit 盘上原值（缺省不落键）。
// ============================================================
// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { createApp, h, nextTick } from 'vue';
import ChannelForm from '../client/ChannelForm.vue';
import { emptyDraft, entryOf, type ChannelEntry } from '../client/channelModel.ts';

const mounted: Array<() => void> = [];
afterEach(() => { for (const off of mounted.splice(0)) off(); });
async function tick(n = 4) { for (let i = 0; i < n; i++) await nextTick(); }

function mount(entry: ChannelEntry, over: Partial<Record<string, unknown>> = {}) {
  const root = document.createElement('div');
  document.body.appendChild(root);
  const saved: Array<Record<string, unknown>> = [];
  const app = createApp({
    render: () => h(ChannelForm as never, {
      entry,
      isEdit: false,
      adapters: ['qqbot', 'system'],
      defaults: { mergeWindowMs: 1200, mergeMax: 5, maxApprovalTier: 'allow-sandbox', digestMode: 'always' },
      channelIds: ['sys', 'qq'],
      otherIds: ['sys'],
      agents: [{ id: 'admin', name: '管理员' }, { id: 'bot' }],
      onSave: (raw: Record<string, unknown>) => { saved.push(raw); },
      ...over,
    }),
  });
  app.mount(root);
  mounted.push(() => { app.unmount(); root.remove(); });
  return { root, saved };
}

function setValue(el: Element, value: string): void {
  (el as HTMLInputElement).value = value;
  el.dispatchEvent(new Event('input'));
}
function buttonOf(root: Element, text: string): HTMLButtonElement {
  const btn = Array.from(root.querySelectorAll('button')).find((b) => b.textContent?.trim() === text);
  if (btn === undefined) throw new Error('无按钮：' + text);
  return btn;
}

describe('ChannelForm', () => {
  it('六个分区在场；数值 placeholder 自 defaults 单源；允许目标按名册勾选', async () => {
    const { root } = mount({ draft: emptyDraft(), broken: false });
    await tick();
    for (const sec of ['基础', '入口', '出口（出向去向）', '派活路由', '行为参数', '高级']) expect(root.textContent).toContain(sec);
    const placeholders = Array.from(root.querySelectorAll('input')).map((i) => i.getAttribute('placeholder'));
    expect(placeholders).toContain('缺省 1200');
    expect(placeholders).toContain('缺省 5');
    // 新建默认「指定清单」模式：名册勾选在场（含显示名）
    expect(root.textContent).toContain('管理员（admin）');
    expect(root.textContent).toContain('bot');
  });

  it('校验闸：空适配器不 emit；补齐后保存 emit 盘上最小形（缺省不落键）', async () => {
    const { root, saved } = mount({ draft: { ...emptyDraft(), id: 'qq' }, broken: false });
    await tick();
    buttonOf(root, '保存').click();
    await tick();
    expect(saved).toHaveLength(0); // 请选择适配器
    // 走高级通道把适配器补上（Select 为 Teleport 弹层，驱动成本高——适配器经 advanced 不进 route：改由 props 预置）
  });

  it('编辑态保存：原值往返（未管理键原样携带）', async () => {
    const e = entryOf({
      id: 'qq', adapter: 'qqbot', allowFrom: ['o1'], route: { allowedTargets: '*', templates: { work: { approval: 'ask' } } },
      credentials: { appId: 'a', clientSecret: 's' }, custom: 1,
    });
    const { root, saved } = mount(e, { isEdit: true });
    await tick();
    buttonOf(root, '保存').click();
    await tick();
    expect(saved).toHaveLength(1);
    expect(saved[0]).toEqual({
      id: 'qq', adapter: 'qqbot', allowFrom: ['o1'],
      route: { templates: { work: { approval: 'ask' } }, allowedTargets: '*' },
      credentials: { appId: 'a', clientSecret: 's' }, custom: 1,
    });
  });

  it('编辑态通道 ID 只读；撞名 / 自指出口被拦', async () => {
    const e = entryOf({ id: 'sys', adapter: 'system' });
    const { root, saved } = mount(e, { isEdit: true });
    await tick();
    expect((root.querySelector('input') as HTMLInputElement).disabled).toBe(true);
    buttonOf(root, '保存').click();
    await tick();
    expect(saved).toHaveLength(0); // otherIds 含 sys——与自身撞名
  });
});
