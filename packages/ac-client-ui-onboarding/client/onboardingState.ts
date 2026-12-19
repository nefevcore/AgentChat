// ============================================================
// client/onboardingState.ts —— 首启标记 + 步骤状态机（纯逻辑半边）
//（first-run-onboarding-plan §3.3/§3.4）
//
// 首启标记：localStorage 单键 agentchat.onboarding，值
// { version: 1, completedAt }——无键 = 首启该弹；走完全程或跳过（含
// 确认后仍跳过）即写。version 只作未来显式决策的锚，不是自动重弹
// 理由。不写后端 config：config/save 是白名单域 replace 语义，为
// 「首启一次」扩白名单不值当（§4.4——代价：换浏览器各弹一次，已接受）。
//
// 跳过确认判定（§3.4/D5）：正要跳过且一个 llmProviders 连接都没有
// → 拦一次（弹确认）；确认后不再拦。已配模型不弹。
//
// 步骤状态（cr-1871）：✓ 与副标题/导语由连接计数派生（纯函数——壳探测
// getPools 后喂入），不再靠步骤件事件上报完成（旧码表单「取消」也
// emit saved 打 ✓；已配连接的用户打开向导步骤 2 却无 ✓）。
// ============================================================

/** 首启标记持久化键 */
export const ONBOARDING_KEY = 'agentchat.onboarding';

/** 标记值形态（version = 未来显式决策锚，不驱动重弹） */
export interface OnboardingMark {
  version: number;
  completedAt: string;
}

type StorageLike = { getItem(k: string): string | null; setItem(k: string, v: string): void; };

/** 读标记（缺键/坏值 → null = 首启） */
export function readMark(storage: StorageLike): OnboardingMark | null {
  try {
    const raw = storage.getItem(ONBOARDING_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as Partial<OnboardingMark>;
    return typeof v.completedAt === 'string' && v.completedAt ? { version: 1, completedAt: v.completedAt } : null;
  } catch {
    return null;
  }
}

/** 写标记（走完全程或跳过时调用——completedAt = ISO 时间） */
export function writeMark(storage: StorageLike): void {
  try {
    storage.setItem(ONBOARDING_KEY, JSON.stringify({ version: 1, completedAt: new Date().toISOString() } satisfies OnboardingMark));
  } catch {
    /* 存储不可用（隐私模式等）不阻塞——本次会话不再弹即可 */
  }
}

// ── 步骤状态机 ──

export const ONBOARDING_STEPS = ['profile', 'llm', 'search', 'agent', 'tour'] as const;
export type OnboardingStepId = (typeof ONBOARDING_STEPS)[number];

/** 连接计数（$ 前缀的池元键不计；-1 = 未探得 / RPC 失败——按未知处理：不 ✓、不强调） */
export interface PoolCounts {
  llm: number;
  search: number;
}

/** 池条目计数（$ 前缀 = 池元键，非连接） */
export function poolCountOf(pool: Record<string, unknown> | undefined): number {
  return Object.keys(pool ?? {}).filter((k) => !k.startsWith('$')).length;
}

/** 步骤元数据——序 = ONBOARDING_STEPS。primary = 表单步底栏主按钮文案
 *  （调步骤件 submit，落盘成功推进；缺席 = 该步只有「下一步 / 完成」） */
export const STEP_META: Record<OnboardingStepId, { title: string; sub: string; lead: string; primary?: string }> = {
  profile: { title: '用户设置', sub: '头像与昵称', lead: '头像与昵称会用在会话气泡、群聊转录与活动栏署名。', primary: '保存并继续' },
  llm: { title: '模型设置', sub: '模型连接', lead: '没有可用的模型连接，Agent 一句话也说不出来。这是最关键的一步。', primary: '保存并继续' },
  search: { title: '搜索设置', sub: '可跳过', lead: '联网搜索依赖搜索引擎连接——不配不影响其他功能，可以直接下一步。', primary: '保存并继续' },
  agent: { title: 'Agent 设置', sub: '创建第一个 Agent', lead: '给它起名、选模型、写一段人格。', primary: '创建并继续' },
  tour: { title: '界面导览', sub: '开始使用', lead: '一张地图讲清整个界面——之后随时可以在「更多」菜单重播本引导。' },
};

/** 步骤 ✓：只有「连接就绪」有客观状态（§3.2 步骤 2：≥1 → ✓）；其余步骤无完成态概念 */
export function stepDone(id: OnboardingStepId, c: PoolCounts): boolean {
  if (id === 'llm') return c.llm > 0;
  if (id === 'search') return c.search > 0;
  return false;
}

/** 副标题（状态感知）：模型连接数 0 强调「还没配」、≥1 报计数；未探得回静态 */
export function stepSub(id: OnboardingStepId, c: PoolCounts): string {
  if (id === 'llm') return c.llm > 0 ? `已配置 ${c.llm} 个连接` : c.llm === 0 ? '还没配置' : STEP_META.llm.sub;
  if (id === 'search') return c.search > 0 ? `已配置 ${c.search} 个引擎` : STEP_META.search.sub;
  return STEP_META[id].sub;
}

/** 导语（状态感知）：已配模型不再说「没有可用的连接」 */
export function stepLead(id: OnboardingStepId, c: PoolCounts): string {
  if (id === 'llm' && c.llm > 0) return '已有可用的模型连接——可以直接下一步，或在这里追加。';
  return STEP_META[id].lead;
}

/** 跳过确认判定（§3.4）：无任何 llm 连接时才拦；确认过（或已配）不再拦 */
export function shouldConfirmSkip(llmPoolCount: number, confirmedOnce: boolean): boolean {
  return llmPoolCount === 0 && !confirmedOnce;
}
