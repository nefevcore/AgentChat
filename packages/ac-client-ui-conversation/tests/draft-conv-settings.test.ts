// ============================================================
// draft-conv-settings.test.ts —— cr-1093 发送时写（消息边界生效）
//
// cr-1084 的主诉（草稿期会话键不得写哨兵键）在本批以更强形态落定：
// 草稿位与续聊位都不再「选择即写」——控件只改表单，写只发生一次，
// 在发送边界（prepareSend → flushConvSettings 一次 patch 写真实会话键）。
//
// 源断言（ChatInput 重组件无整挂先例，按 draft-single src.toContain 同款
// 锁定接线；草稿物化语义在 ac-client-ui-singles/tests/draft-single.test.ts）：
//   · conv-settings/set 直写面全前端只剩 flushConvSettings 一处；
//   · 蒸发物不得回流（setConvSetting / convSettingStored / persistToolMode）；
//   · 发送链两入口（send / sendNow）都经 prepareSend；
//   · 控件只改表单（草稿暂存面 setConvOverride 不再被调用）。
// ============================================================
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, '..', 'client', 'ChatInput.vue'), 'utf-8');

describe('cr-1093 发送时写（ChatInput 写时机接线）', () => {
  it('conv-settings/set 直写面：flushConvSettings 一处 + immediate 泛写口一处（cr-1259 选择即写）', () => {
    const hits = src.match(/rpc\.call\('conv-settings\/set'/g) ?? [];
    expect(hits).toHaveLength(2);
  });

  it('发送边界机制三件在场：基线 / 脏值 patch / 一次落盘', () => {
    expect(src).toContain('const convBaseline = reactive<Record<string, string>>({});');
    expect(src).toContain('function dirtyConvPatch(): Record<string, string | null> | null {');
    expect(src).toContain('async function flushConvSettings(conversationId: string | null, draftKey?: string): Promise<void> {');
    expect(src).toContain('async function prepareSend(): Promise<boolean> {');
  });

  it('蒸发物不回流：统一写口/暂存读口/偏好继承写登记', () => {
    expect(src).not.toContain('setConvSetting(');
    expect(src).not.toContain('convSettingStored(');
    expect(src).not.toContain('persistToolMode(');
    expect(src).not.toContain('setConvOverride(');
  });

  it('发送链两入口都经 prepareSend（草稿物化 + 键一次落盘，失败不出门）', () => {
    const calls = src.match(/if \(!\(await prepareSend\(\)\)\) return;/g) ?? [];
    expect(calls).toHaveLength(2); // send / sendNow
  });

  it('草稿位判定仍在（草稿位跳过服务端回读——哨兵脏值不回显）', () => {
    expect(src).toContain('const onDraft = computed(');
    const guards = src.match(/if \(onDraft\.value\) \{/g) ?? [];
    expect(guards.length).toBeGreaterThanOrEqual(2); // toolMode watch + browserTier watch
  });

  it('草稿位 immediate 键暂存接线（cr-1263）：暂存在场 + flush 合入 + 成功清位', () => {
    expect(src).toContain('const pendingImmediate = reactive<Record<string, string>>({});');
    expect(src).toContain('if (onDraft.value) stashImmediate(key, value);');
    expect(src).toContain("(patch ??= {})[key] = value === '' ? null : value;");
    expect(src).toContain('delete pendingImmediate[key]; // 已落盘，暂存清位（失败保留重试）');
  });

  it('控件函数写时机：toolMode/browserTier 只改表单；extKey 按 def.immediate 分流（cr-1259）', () => {
    const bodyOf = (name: string): string => {
      const start = src.indexOf(`function ${name}(`);
      expect(start).toBeGreaterThan(-1);
      // 函数体到下一个顶层 `\n}` 为止（本文件的控件函数均无嵌套块超过该缩进）
      const end = src.indexOf('\n}', start);
      return src.slice(start, end);
    };
    for (const fn of ['selectToolMode', 'selectBrowserTier']) {
      const body = bodyOf(fn);
      expect(body).not.toContain('rpc.call(');
      expect(body).not.toContain('setConvSetting(');
    }
    // extKey：缺省仍只改表单——RPC 只在 def.immediate 分流后（选择即写键
    // cr-1259），且有 immediate 守卫 + 草稿位跳过
    const extBody = bodyOf('selectExtKey');
    expect(extBody).toContain('def?.immediate');
    expect(extBody).toContain('onDraft.value');
    // model：singles 分支仍写 session.json 域（防双源例外），1v1 分支表单化
    const modelBody = bodyOf('selectModel');
    expect(modelBody).toContain("updateSession(props.single.id, { model: value || null })");
    expect(modelBody).not.toContain('conv-settings/set');
  });

  it('默认会话设置只读不写（cr-1689）：会话内的选择不写回默认——初值只取默认会话设置', () => {
    expect(src).toContain("import { loadSessionDefaults } from './sessionDefaults.ts';");
    expect(src).not.toContain('saveSessionDefaults(');
    expect(src).not.toContain('ComposePrefs');
    expect(src).not.toMatch(/偏好/); // 「组合偏好 / 上次选择」语义整体退场
    // 思考强度是消息级参数、不随会话落盘：进入会话（single / direct）与草稿就地重建都回默认初值
    expect(src).toContain('const reasoningEffort = ref<ComposeEffort>(effortDefault());');
    expect(src.match(/reasoningEffort\.value = effortDefault\(\);/g)).toHaveLength(3);
    expect(src).toContain('watch(() => (onDraft.value ? props.single?.draftEpoch : undefined), (epoch, prev) => {');
    // 词汇单源：三组选项文案来自 composeOptions（与设置「默认会话设置」节共用）
    expect(src).toContain("TOOL_MODE_OPTIONS as TOOL_MODE_BASE, type ComposeEffort, type ComposeBrowserTier, type ComposeToolMode } from './composeOptions.ts';");
    expect(src).not.toMatch(/const (EFFORT_OPTIONS|BROWSER_TIER_OPTIONS)/);
    // 模型选项与可达性经池域助手（与设置节同源）
    expect(src).toContain('const modelGroups = computed(() => poolModelGroups(llmPools.value));');
    expect(src).toContain('    discoveryAttempted,\n    (name) => rpc.call<{ models?: string[] }>(\'llm/models\', { name }),');
  });

  it('工具审批新会话初值（cr-1692）：草稿位 immediate 键取默认会话设置并播种暂存——只落新建会话，已有会话走服务端回读', () => {
    expect(src).toContain("return key === 'approval' ? (loadSessionDefaults().approval ?? '') : '';");
    expect(src).toContain('const v = stashed ?? draftImmediateDefault(k.key);');
    const seed = "if (stashed === undefined && v !== '') stashImmediate(k.key, v);";
    const draftBranch = src.indexOf('if (onDraft.value) {\n    applyPrefs();');
    const seedAt = src.indexOf(seed);
    const readBack = src.indexOf("const r = await rpc.call<{ settings?: Record<string, string> }>('conv-settings/get', { conversationId });");
    expect(draftBranch).toBeGreaterThan(-1);
    expect(seedAt).toBeGreaterThan(draftBranch); // 播种在草稿位分支内
    expect(readBack).toBeGreaterThan(seedAt); // 其后才是续聊位的服务端回读（不被默认改写）
    // 空壳草稿就地重建：工具审批同回默认初值（显式选择不带入新草稿）
    expect(src).toContain("const approval = draftImmediateDefault('approval');");
    expect(src).toContain("else delete pendingImmediate.approval;");
  });

  it('草稿暂存属主闸（cr-1692）：flush 只合入属主 = 本会话的暂存，草稿物化那次发送经 draftKey 认领——不串写切去后发送的别的会话', () => {
    expect(src).toContain('let pendingImmediateFor: string | null = null;');
    expect(src).toContain('if (draftKey !== undefined && pendingImmediateFor === draftKey) pendingImmediateFor = conversationId;');
    expect(src).toContain('if (pendingImmediateFor === conversationId) {');
    expect(src).toContain('await flushConvSettings(conversationId, draftKey);');
    expect(src).toContain('draftKey = PENDING_SINGLE_ID;');
    // 草稿位读暂存须认属主：别的会话（已物化）留下的暂存不作本草稿初值
    expect(src).toContain('const stashed = pendingImmediateFor === PENDING_SINGLE_ID ? pendingImmediate[k.key] : undefined;');
  });

  it('草稿位模型失效回落（cr-1689）：挂载预载池后判一次可达性，确证失效才清覆盖并提示', () => {
    expect(src).toContain('    dropUnreachableDraftModel();\n  });');
    expect(src).toContain('if (!onDraft.value || !selModel.value || !poolsLoaded.value) return;');
    expect(src).toContain('if (poolModelReachable(llmPools.value, selModel.value)) return;');
    expect(src).toContain("void board.updateSession(id, { model: null }).then(() => {");
  });
});