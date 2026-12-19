// ============================================================
// packages/ac-client-ui-onboarding/tests/onboarding-dom.test.ts ——
// 组件编排面回归锁（cr-479/480 深审补测试；cr-1871 向导整备扩面）。
//
// · ProfileStep 头像 file input 必须嵌在 <label> 内（cr-480：无 for 关联，
//   在 label 外则点击头像永不唤起文件选择器）。
// · requestSkip 的 -1 哨兵契约（cr-479：探测失败静默降级不弹确认——
//   经 shouldConfirmSkip 纯函数断言，组件行为由模板消费该函数保证）。
// · 首启触发（cr-1871）：WizardOverlay 挂载即判定首启标记——不依赖
//   __agentchatBootReady / boot-ready 事件（二者自 cr-703 起无人置位，旧码
//   只在「事件已发生」分支外永不打开——首启两个月不弹的根因）。
// · ✓ 由连接计数派生；底栏「保存并继续」经步骤件 submit（校验失败不推进）。
// ============================================================
// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { createApp, h, nextTick } from 'vue';
import { shouldConfirmSkip, ONBOARDING_KEY } from '../client/onboardingState.ts';
import { openOnboarding } from '../client/onboardingBus.ts';
import ProfileStep from '../client/steps/ProfileStep.vue';
import WizardOverlay from '../client/WizardOverlay.vue';

// 连接池数据面桩：1 个模型连接（$ 前缀 = 池元键不计）、0 个搜索引擎；
// 其余 RPC 一律拒绝（无 runtime）——步骤件走各自的失败降级面。
vi.mock('ac-client-ui-settings/client/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('ac-client-ui-settings/client/api')>();
  return {
    ...actual,
    getPools: async () => ({ llmProviders: { myds: {}, $meta: {} }, searchProviders: {} }),
    defaultRpc: { call: async () => { throw new Error('no rpc in test'); } },
  };
});

const mounted: Array<() => void> = [];
afterEach(() => {
  for (const off of mounted.splice(0)) off();
  localStorage.removeItem(ONBOARDING_KEY);
});

async function tick(n = 4) { for (let i = 0; i < n; i++) await nextTick(); }

function mountWizard() {
  const root = document.createElement('div');
  document.body.appendChild(root);
  const app = createApp({ render: () => h(WizardOverlay as never, {}) });
  app.mount(root);
  mounted.push(() => { app.unmount(); root.remove(); });
}
const dialog = () => document.body.querySelector('.ui-modal[role="dialog"][aria-label="新手引导"]');
const eyebrow = () => document.body.querySelector('.ob-eyebrow')?.textContent;
const footButton = (label: string) =>
  Array.from(document.body.querySelectorAll<HTMLButtonElement>('.ob-foot button')).find((b) => b.textContent?.trim() === label);

// ◐c 退役批（cr-696）：STANDARD_TAGS parity 锁随 ac-agent-presets-builtin 退役删除（预设面归 preview 域）

describe('cr-479 · 跳过确认 -1 哨兵契约（探测失败静默降级）', () => {
  it('-1（探测失败）且未确认过 → 不拦（Math.max 钳制回归锁）', () => {
    expect(shouldConfirmSkip(-1, false)).toBe(false);
  });
});

describe('cr-480 · ProfileStep 头像 file input 嵌 label 内（DOM 结构锁）', () => {
  it('点击头像（label）能唤起文件选择器：input[type=file] 是 label 的后代', async () => {
    const root = document.createElement('div');
    document.body.appendChild(root);
    const app = createApp({
      render: () => h(ProfileStep as never, {
        // defaultRpc 无 runtime → agents/get-config 拒绝桩 → loadError 面（不影响 DOM 结构断言）
      }),
    });
    app.mount(root);
    mounted.push(() => { app.unmount(); root.remove(); });
    await tick();
    const label = root.querySelector('label.pf-avatar-uploader');
    const input = root.querySelector('input[type=file]');
    expect(label).toBeTruthy();
    expect(input).toBeTruthy();
    expect(label!.contains(input!)).toBe(true); // label 无 for → input 必须是其后代
  });
});

describe('cr-1871 · 首启触发（挂载即判定——boot-ready 信号已不在场）', () => {
  it('无首启标记 → 挂载即开（不等任何全局事件）', async () => {
    mountWizard();
    await tick();
    expect(dialog()).toBeTruthy();
  });

  it('已有标记 → 不弹', async () => {
    localStorage.setItem(ONBOARDING_KEY, JSON.stringify({ version: 1, completedAt: new Date().toISOString() }));
    mountWizard();
    await tick();
    expect(dialog()).toBeNull();
  });

  it('重播（更多菜单 openOnboarding）→ 有标记也打开，且重置到第 1 步', async () => {
    localStorage.setItem(ONBOARDING_KEY, JSON.stringify({ version: 1, completedAt: new Date().toISOString() }));
    mountWizard();
    await tick();
    openOnboarding();
    await tick();
    expect(dialog()).toBeTruthy();
    expect(eyebrow()).toBe('第 1 步 / 共 5 步');
  });
});

describe('cr-1871 · ✓ 由连接计数派生（步骤件事件上报退役）', () => {
  it('已配 1 个模型连接、搜索 0 → 步骤 2 ✓ 且副标题报计数、步骤 3 不 ✓；头部状态「已配置」', async () => {
    mountWizard();
    await tick(8);
    const steps = document.body.querySelectorAll('.ob-step');
    expect(steps[1].classList.contains('done')).toBe(true);
    expect(steps[1].textContent).toContain('已配置 1 个连接');
    expect(steps[2].classList.contains('done')).toBe(false);
    expect(document.body.querySelector('.ob-status')?.textContent).toBe('模型：已配置');
  });
});

describe('cr-1871 · 底栏主按钮承载表单保存（「下一步」纯导航）', () => {
  it('步骤 1 昵称留空点「保存并继续」→ 原地报错不推进；「下一步」不保存直接推进', async () => {
    mountWizard();
    await tick(8);
    footButton('保存并继续')!.click();
    await tick();
    expect(document.body.textContent).toContain('昵称不能为空');
    expect(eyebrow()).toBe('第 1 步 / 共 5 步');
    footButton('下一步')!.click();
    await tick();
    expect(eyebrow()).toBe('第 2 步 / 共 5 步');
  });

  it('步骤 2（embedded PoolEntryForm）正文无「取消 / 保存」钮——保存只在底栏', async () => {
    mountWizard();
    await tick(8);
    footButton('下一步')!.click();
    await tick(8);
    const body = document.body.querySelector('.ob-body')!;
    expect(body.textContent).toContain('提供方');
    const labels = Array.from(body.querySelectorAll('button')).map((b) => b.textContent?.trim());
    expect(labels).not.toContain('取消');
    expect(labels).not.toContain('保存');
    expect(footButton('保存并继续')).toBeTruthy();
  });
});
