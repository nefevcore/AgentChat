// ============================================================
// prefix-snapshot.ts —— singles system prompt 前缀物化
//
// 目标不变量：singles 的 [system] 块跨 run 跨重启字节恒定——首 run 把
// PromptSection 注册面的求值结果（段数组 + 指纹）冻结落盘；此后 run 不再
// 现场求值，直接喂快照段给 assembleSystemPrompt（段序由 order 承载）。
//
// 四机制（docs/design/platform/single-system-prompt-materialization-plan.md）：
//   ① 物化（首 run）/ ② diff（每 run 指纹对比）/ ③ 重算（缓存域必死时
//   重建基线——段位漂移 / sectionTexts 正文域漂移 / ptcSdk / tools 漂移；
//   ENV_APPROVAL 文本不计 sectionTexts，审批档位变化走 ④）/ ④ 注入（变化
//   清单 → ledger context 通知行 + 指纹更新）。
// 快照正文（人格层）不因 ④ 重写；③ 是唯一重写通道。
// 崩溃窗口：先落账（await）后更新指纹——落账后崩 → 重复落同内容行
//（requestId 幂等键收敛冗余，冗余但如实）；反序则漏通知。
//
// 本文件 = 纯 IO/纯函数（编排住 service.ts driveRun）；落点
// meta/prefix-snapshots/<sid>.json（与 singles 元数据分居——同居时被宿主侧
// listIds 通配扫描误收成幻影会话）。
// ============================================================
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';

/** 物化段（求值后的静态文本；order = SECTION_ORDER 具名位）。
 *  owner（组成透视来源标注）随物化落盘——不进 system 字节（指纹键面
 *  不含它），旧快照无此字段时读面透传 undefined。 */
export interface SnapshotSection {
  name: string;
  order: number;
  text: string;
  owner?: string;
}

/** 前缀快照（wire 形 = 持久形态） */
export interface PrefixSnapshot {
  version: 1;
  createdAt: string;
  sections: SnapshotSection[];
  /** §3 diff 指纹键面（model/tools/toolMode/browserTier/
   * workspace/access/ptcSdk/skills + ext.<扩展键>） */
  settingsFingerprint: Record<string, string>;
}

export function snapshotFileOf(dataRoot: string, sid: string): string {
  // 路径守卫：sid 由 singles 域生成（uuid 形），防御性拒绝路径词形
  if (sid === '' || sid.includes('/') || sid.includes('\\') || sid.includes('..')) {
    throw new Error('会话 id "' + sid + '" 非法（非空，禁路径分隔 / ..）');
  }
  // 快照独占目录（类型物理隔离——meta/sessions/ 通配扫描词汇 = 裸 <sid>.json
  // 会话元数据，不容忍寄居文件）
  return path.join(dataRoot, 'meta', 'prefix-snapshots', sid + '.json');
}

/** 读面墓碑段名：注册面已不产出这些段，但存量快照仍冻结着其正文——预览面
 *（previewSystemPrompt）不经 ③ 重算，不剔除则陈旧正文永驻 system（DATETIME
 * 即其一）。真实 run 的 ③ 重算（sectionTexts 键变）会重写盘上快照，墓碑只
 * 兜读面窗口。 */
const RETIRED_SECTIONS: ReadonlySet<string> = new Set(['DATETIME']);

/** 读快照（缺席/损坏/形状非法 → null = 按 ① 重新物化，fail-safe；墓碑段读面剔除） */
export function readPrefixSnapshot(dataRoot: string, sid: string): PrefixSnapshot | null {
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(snapshotFileOf(dataRoot, sid), 'utf-8'));
  } catch {
    return null;
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as { version?: unknown; createdAt?: unknown; sections?: unknown; settingsFingerprint?: unknown };
  if (r.version !== 1) return null;
  if (typeof r.createdAt !== 'string') return null;
  if (!Array.isArray(r.sections)) return null;
  const sections: SnapshotSection[] = [];
  for (const s of r.sections) {
    if (s === null || typeof s !== 'object') return null;
    const sec = s as { name?: unknown; order?: unknown; text?: unknown; owner?: unknown };
    if (typeof sec.name !== 'string' || typeof sec.order !== 'number' || typeof sec.text !== 'string') return null;
    if (RETIRED_SECTIONS.has(sec.name)) continue;
    sections.push({ name: sec.name, order: sec.order, text: sec.text, ...(typeof sec.owner === 'string' ? { owner: sec.owner } : {}) });
  }
  const fp = r.settingsFingerprint;
  if (fp === null || typeof fp !== 'object' || Array.isArray(fp)) return null;
  const settingsFingerprint: Record<string, string> = {};
  for (const [k, v] of Object.entries(fp as Record<string, unknown>)) {
    if (typeof v !== 'string') return null;
    settingsFingerprint[k] = v;
  }
  return { version: 1, createdAt: r.createdAt, sections, settingsFingerprint };
}

/** 原子写（tmp + rename，同 singles session.json 惯例） */
export function writePrefixSnapshot(dataRoot: string, sid: string, snap: PrefixSnapshot): void {
  const file = snapshotFileOf(dataRoot, sid);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.' + process.pid + '.' + Date.now() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(snap, null, 2) + '\n', 'utf-8');
  fs.renameSync(tmp, file);
}

/** 旧档位词强度序（仅服务存量快照 diff 一次性迁移通知——词汇轴已死） */
const LEGACY_ACCESS_ORDER: Record<string, number> = { 'base-access': 0, 'sandbox-access': 1, 'full-access': 2 };

/** 指纹规范化（幂等键的输入——键序稳定防同内容异序哈希） */
function canonicalFp(fp: Record<string, string>): string {
  return JSON.stringify(Object.keys(fp).sort().map((k) => [k, fp[k]]));
}

/** 指纹漂移键清单（③ 日志用）：逐键比前后值（缺键记 '∅'），值取 sha256 前 8 位
 *  ——工具清单 / 段文本 hash 序列不倒全文。只报差异键；缺键与 '' 视同（指纹缺省形）。 */
export function driftedKeysOf(oldFp: Record<string, string>, nextFp: Record<string, string>): string[] {
  const short = (v: string | undefined): string => v === undefined ? '∅' : crypto.createHash('sha256').update(v).digest('hex').slice(0, 8);
  return [...new Set([...Object.keys(oldFp), ...Object.keys(nextFp)])].sort()
    .filter((k) => (oldFp[k] ?? '') !== (nextFp[k] ?? ''))
    .map((k) => k + ' ' + short(oldFp[k]) + '→' + short(nextFp[k]));
}

/**
 * #5 工作区挂载变化通知句（diffFingerprints 与 ③ 重算补发共用单源——措辞锁定
 * 面在下方测试）。无变化 = undefined。
 */
export function workspaceNotice(oldWs: string, nextWs: string): string | undefined {
  if (oldWs === nextWs) return undefined;
  // 移除后默认基准（私有空间 files/<id>）多在数据根内——不写路径（cr-2198），
  // 正文由 ENV_WORKDIR 段同轮 ③ 重算说明（段已给数据根相对形 + 变量表达式）
  if (nextWs === '') return '[会话设置] 工作区已移除，回到默认工作目录（见 [工作目录] 段）。';
  if (oldWs === '') return '[会话设置] 工作区已挂载：' + nextWs + '。';
  return '[会话设置] 工作区已切换：' + oldWs + ' → ' + nextWs + '。';
}

/**
 * 变化注入清单（审批档位以 ENV_APPROVAL 段正文 approval 键表示——存量 access
 * 单键只做迁移）：逐键 diff → 通知句清单 + 幂等键。
 * 合并规则：一次 diff 检出多项 → 多句并列（调用方合并一条 context 行）；
 * toolMode 连带的清单变化归 toolMode 一句，不重复报。措辞按方案表逐条锁定
 *（对齐 system-prompt 按条目锁措辞先例，防渐进膨胀）。
 */
export function diffFingerprints(
  oldFp: Record<string, string>,
  nextFp: Record<string, string>,
): { notices: string[]; requestId: string } {
  const notices: string[] = [];
  const val = (s: string): string => (s === '' ? '默认' : s);
  // #2 toolMode（先判——收窄连带的清单变化归此句）
  const modeChanged = oldFp.toolMode !== nextFp.toolMode;
  if (modeChanged) {
    if (nextFp.toolMode === 'tc-programmatic') {
      notices.push('[会话设置] 工具调用模式已切换：程序化——一切工具调用经 run_code 编排完成，不再逐个直调。');
    } else if (nextFp.toolMode === 'tc-none') {
      notices.push('[会话设置] 工具调用模式已切换：工具已全部停用，纯对话。');
    } else {
      notices.push('[会话设置] 工具调用模式已恢复工具直调。');
    }
  }
  // #1 工具集：tools 键漂移走 ③ 重算——syncPrefixSnapshot 抢先重写快照，本句
  // 不可达。语义：工具集变化 = 正文字节变 = KV cache 前缀必死，重算即对齐。
  // #3 browserTier：降档/停用/从停用恢复都通知；observe→'' 等 knob 清除 = 回落
  // tags——若 Agent 本有 browser 档标签则档位静默变化，无法区分，静默
  if (oldFp.browserTier !== nextFp.browserTier) {
    if (nextFp.browserTier === 'disabled') {
      notices.push('[会话设置] 浏览器工具本会话已停用。');
    } else if (oldFp.browserTier === 'disabled') {
      notices.push('[会话设置] 浏览器工具已恢复可用（档位 ' + val(nextFp.browserTier) + '）。');
    } else if (nextFp.browserTier !== '') {
      notices.push('[会话设置] 浏览器能力档位已调整：' + val(oldFp.browserTier) + ' → ' + nextFp.browserTier + (nextFp.browserTier === 'observe' ? '（交互动作不再可用）' : '') + '。');
    }
  }
  // #4 issueSubmit（非指纹键，无消费面）：存量快照残留旧键不产生通知
  // #5 workspace（挂载根路径）——句形单源 workspaceNotice。挂载根进正文
  //（ENV_WORKDIR 段）后本键变化必落 ③ 重算、④ 路径不可达——重算路径经
  // service.ts syncPrefixSnapshot 补发同一句
  const workspace = workspaceNotice(oldFp.workspace, nextFp.workspace);
  if (workspace !== undefined) notices.push(workspace);
  // #6 技能卸载（装载不注入——技能注入机制本身落 context 行已自明）
  if (oldFp.skills !== nextFp.skills) {
    const oldNames = oldFp.skills === '' ? [] : oldFp.skills.split(',');
    const nextSet = new Set(nextFp.skills === '' ? [] : nextFp.skills.split(','));
    const removed = oldNames.filter((n) => !nextSet.has(n));
    if (removed.length > 0) notices.push('[会话设置] 技能 ' + removed.join('、') + ' 已卸载，其指引不再适用。');
  }
  // #7 安全档位——现行 = 审批档位（ENV_APPROVAL 段正文，指纹 approval 键）：段不计
  // sectionTexts、不触发 ③，system 头部冻结首 run 档位；通知行携带新正文（首句
  // 自带「本会话生效 X（裁决层）」，与头部旧陈述一比即知升降；硬闸在门，头部陈旧
  // 只是预期偏差）。存量快照无此键（改码前物化）：首见不发——它会先落 ③
  //（sectionTexts 口径变）重算带上键。旧 access 单键只服务存量迁移通知。
  const legacyFp = oldFp as Record<string, string | undefined>;
  if (legacyFp.approval !== undefined && legacyFp.approval !== nextFp.approval) {
    notices.push('[会话设置] 审批档位已变化，以当前为准：' + nextFp.approval);
  }
  // 旧快照兼容：旧两键（tier/elevation）取 rank 高者作旧值——旧 tier 含 base 值、
  // 旧 elevation 只有两档。
  // nextFp 恒无 access 键——只有旧快照真有值（access/tier/elevation 任一在场）
  // 才通知一次迁移；两边缺席零噪声。
  const oldAccessRaw = legacyFp.access ?? [
    legacyFp.tier, legacyFp.elevation,
  ].filter((v): v is string => v !== undefined && v !== '')
    .reduce((hi, cur) => (LEGACY_ACCESS_ORDER[cur] ?? 0) >= (LEGACY_ACCESS_ORDER[hi] ?? 0) ? cur : hi, '');
  const nextAccess = (nextFp as Record<string, string | undefined>).access ?? '';
  const oldAccess = oldAccessRaw === '' ? 'base-access' : oldAccessRaw;
  if (oldAccessRaw !== nextAccess) {
    const down = (LEGACY_ACCESS_ORDER[nextAccess] ?? 0) < (LEGACY_ACCESS_ORDER[oldAccess] ?? 0);
    notices.push('[会话设置] 安全档位已调整：' + val(oldAccess) + ' → ' + val(nextAccess) + (down ? '，部分工具调用将需要授权。' : '。'));
  }
  // #11 段集增删：新增/移除注册段——行为面变化（模型按旧段集认知 system），
  // 对齐 #1 精神注入通知；sectionTexts 纯文本漂移不通知（散文不产生可执行
  // 先验——键值仍进指纹，漂移只报一次即指纹对齐）。
  if (oldFp.sectionSet !== nextFp.sectionSet) {
    // 段名集为不可逆 hash——通知只报事实不定名（名集差异由注册面对账，重算/下一
    // 物化自然对齐；此处通知引导模型以当前 system 为准）。
    notices.push('[会话设置] 系统提示词段落构成已变化（新增/移除了指引段落），以当前会话为准。');
  }
  // #9 PTC_SDK 漂移：ptcSdk 键漂移走 ③ 重算——本句不可达。快照正文重写即
  // 携带新 SDK 投影，无需通知行。
  // #10 生态扩展键（ext.approval 除外——它是 approval 内置键的存量形态：cr-2133 前会话键
  // 落 ext；由 #7 承接。不过滯的话，物化时 ENV_APPROVAL 为空段的存量快照〔不触发 ③〕
  // 会发一句「approval 已变化：X → 无」噪声）
  const extKeys = [...new Set([...Object.keys(oldFp), ...Object.keys(nextFp)].filter((k) => k.startsWith('ext.') && k !== 'ext.approval'))].sort();
  for (const k of extKeys) {
    const ov = oldFp[k] ?? '';
    const nv = nextFp[k] ?? '';
    if (ov === nv) continue;
    notices.push('[会话设置] ' + k.slice(4) + ' 已变化：' + (ov === '' ? '无' : ov) + ' → ' + (nv === '' ? '无' : nv) + '。');
  }
  const requestId = notices.length === 0 ? '' : 'conv-notice-' + crypto.createHash('sha256')
    .update(canonicalFp(oldFp) + '|' + canonicalFp(nextFp)).digest('hex').slice(0, 16);
  return { notices, requestId };
}
