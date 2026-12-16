// ============================================================
// inherit.ts —— spawn 继承判据单源（cr-856 症状三收敛 → cr-1396 E2 收窄）
//
// 铸子路径退役后本文件只剩两个纯函数：工具词过滤（spawn ⊆ 父授权投影，
// cr-616/762/763 拒绝词）与会话设置继承面（conv-settings → 子快照字段）。
// 子 config 的物化合成（spawnChildConfigOf）随子壳进程退役——同壳任务的
// 配置快照直接写 sessions/<uuid>/session.json（conv.writeSessionSnapshot），
// run 装配经 conv.effectiveConfigOf 收窄。
// ============================================================

/**
 * spawn 工具词过滤（spawn ⊆ 父授权投影）：
 *   · 未命中父壳活装配行集（cr-616——击穿子壳行集静态断言；cr-1022
 *     批4 词面从静态目录换轨为 bootShell 注入的活行集）；
 *   · subagent 行（cr-762——防子孙无限增长）；
 *   · run-code 行（cr-763——子域程序化形态会收窄掉全部授予工具）；
 *   · 不属父行集的词。
 * 三者皆拒（filtered 回报）；过滤后空集 = 纯推理子 Agent。
 * cr-1022 批2：词形 = 行 id 单一（工具名/捆绑词随 tools 声明退役）；
 * 批4 落地：词面 = 父壳活装配行集（bootShell 注入——静态目录不查）。
 */
export function filterSpawnTools(tokens: string[], parentRowIds: Set<string>, shellRowIds: ReadonlySet<string>): { granted: string[]; rejected: string[] } {
  const granted: string[] = [];
  const rejected: string[] = [];
  for (const token of tokens) {
    if (!shellRowIds.has(token) || token === 'subagent' || token === 'run-code'
      || !parentRowIds.has(token)) {
      rejected.push(token);
    } else {
      granted.push(token);
    }
  }
  return { granted, rejected };
}

/**
 * 会话设置继承面（cr-953 结构化换轨——tags 退役；cr-1082 access 臂退役；
 * cr-1092 grants 轴退役）：发起会话 conv-settings 覆盖值 → 子 config
 * 结构化字段。新增设置键的继承面在此登记。access 不继承（轴退役——子档位 = 沙箱常量，full 经父的
 * 门）。tc-* 不继承：交互形态非授权——子形态由装配结构化合成。
 * browserTier → levels.browser（取高者——父级更高时保父）。issueSubmit
 * 已随 issue 功能退役（cr-1794），无结构化继承面。
 */
export function convInheritOf(
  settings: Record<string, string>,
): { browserLevel?: 'observe' | 'manipulate' | 'inject'; approval?: ApprovalSetting } {
  const BROWSER_ORDER = { observe: 0, manipulate: 1, inject: 2 } as const;
  const browserLevel = settings.browserTier === 'observe' || settings.browserTier === 'manipulate' || settings.browserTier === 'inject'
    ? settings.browserTier
    : undefined;
  // 审批继承（cr-1393 用户裁决「对齐发起会话权限」）：发起会话的 approval
  // 固化进子快照——子任务的 ask 裁决按**发起会话**的意愿，不按 Agent 层
  // 预授权（此前 effective(uuid) 恒 {} 直落 Agent 层 allow，无人子任务拿到
  // 父的预授权——tester 二测 F1 真因）。合法值白名单与 conv-settings 契约同。
  const approval = settings.approval;
  return {
    ...(browserLevel !== undefined ? { browserLevel } : {}),
    ...(approval === 'allow-sandbox' || approval === 'allow-full' || approval === 'ask' || approval === 'deny' || approval === 'allow'
      ? { approval }
      : {}),
  };
}

/** 审批设置合法值（与 ac-conv-settings 契约 approval 键同词表） */
export type ApprovalSetting = 'allow-sandbox' | 'allow-full' | 'ask' | 'deny' | 'allow';
