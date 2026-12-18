// ============================================================
// ac-edit-core/src/executor.ts —— edit 统一执行管线（src 原样继承，路径外置）
//
// 管线：读 → stripBom → 检测行尾 → 归一化 LF → old_string 文本匹配
//   → 变更摘要（首变更行 + 增删计数）→ 写回（恒 LF 收敛；*.bat/*.cmd 保持 CRLF——
//   cr-1000 行尾统一，与 .gitattributes 同款例外）。
// 路径解析（沙箱校验）归调用方——本库零策略。
// ============================================================

import * as fs from 'node:fs/promises';
import { constants } from 'node:fs';
import {
  detectLineEnding,
  normalizeToLF,
  repairDuplicatedCr,
  restoreLineEndings,
  stripBom,
} from './line-ending.ts';
import { applyEditsToNormalizedContent } from './apply.ts';
import { summarizeEdits, findLineBreaks, charToLine } from './diff.ts';
import { syntaxCheckBeforeWrite, editDeltaHint } from './syntax-check.ts';
import { withFileMutationQueue } from './mutation-queue.ts';
import type { EditPosition, ReplaceEdit } from './types.ts';

/** 一次编辑批次：old_string 文本匹配编辑列表（单文件） */
export interface EditBatch {
  textEdits: ReplaceEdit[];
  /**
   * 写前钩子（cr-1653 版本保护挂点）：在突变队列内、读完磁盘内容之后、
   * 匹配之前调用——版本校验须先于 old_string 匹配（外部改了但 old_string
   * 恰好仍匹配 = 静默成功，正是要堵的洞）。抛错 = 拒绝编辑、文件原状。
   * 传入磁盘原始内容（BOM/行尾未处理），返回值透传给 afterWrite。
   */
  beforeWrite?: (rawContent: string) => unknown;
  /**
   * 写后钩子（cr-1653）：写盘成功后、队列内调用。prevRaw = 写前磁盘原文，
   * written = 实际写入的最终文本，ctx = beforeWrite 的返回值。
   */
  afterWrite?: (written: string, prevRaw: string, ctx: unknown) => void;
}

/** 变更摘要 + 落点回显（cr-1663：不再携带 diff 文本——成功路径的 diff 是模型自付
 *  old/new 的复述、零活消费方；diff 文本的消费方〔前端面板 / 版本保护〕走 generateDiffString）*/
export interface EditBatchResult {
  firstChangedLine: number | undefined;
  fuzzyMatches: number;
  /** 行级新增数（编辑区 `+ ` 行；工具卡 Label +N 数据源） */
  diffAdded: number;
  /** 行级删除数（编辑区 `- ` 行；工具卡 Label -M 数据源） */
  diffRemoved: number;
  /** 编辑落点核验回显（readback）：编辑区前后各 ~3 行，带行号（read 同款格式） */
  readback?: string;
  /** 读入时修复的 CR 双写行尾损伤处数（\r\r\n → \r\n；0/无损伤省略——2026-09-21 画像 Ⓑ） */
  repairedCr?: number;
}

/**
 * 执行一次编辑批次（统一管线；同一文件经突变队列串行化）。
 *
 * 步骤：
 *   1. 读文件 → stripBom → 检测行尾 → 归一化 LF
 *   2. old_string 文本匹配（唯一性交叉校验；Level 2 拒绝编辑）
 *   3. 语法预检（json 解析 / JS·TS 真实解析器 / 括号配平，失败拒绝写回、文件保持原状；
 *      原因附括号计数等增量线索）
 *   4. 变更摘要（首变更行 + 行级增删计数；不渲染 diff 文本——cr-1663）
 *   5. 写回（混合换行按行保留行尾）
 */
export async function applyEditBatch(filePath: string, batch: EditBatch): Promise<EditBatchResult> {
  return withFileMutationQueue(filePath, async () => {
    // 1. 读文件 + 归一化
    try {
      await fs.access(filePath, constants.R_OK | constants.W_OK);
    } catch {
      // 回显收到的路径原文而非 basename（cr-1505 / ISSUE-42）：basename 把
      // 调用方的原意图路径抹掉——11-29 实测 1 例回显 `AgentChatpackages…`
      //（反斜杠被 JS 转义吃掉，日志既看不出原路径也看不出被吃）。
      // 本库只负责如实回显它收到的路径；「反斜杠被转义吃掉」的启发式提示归
      // 调用方（ac-fs-tools 的 edit）——那里才握有**未解析的用户原始输入**
      //（传到这里时已被 sandbox.resolve 成绝对路径，恒含分隔符，判不出）。
      throw new Error(`文件不存在: ${filePath}。如需创建新文件请使用 write 工具。`);
    }
    const buffer = await fs.readFile(filePath);
    const rawContent = buffer.toString('utf-8'); // 保留原始（含 BOM/行尾），混合换行按行恢复用
    // cr-1653：版本校验先于匹配（见 EditBatch.beforeWrite）——抛错即拒
    const hookCtx = batch.beforeWrite?.(rawContent);
    const content = stripBom(rawContent);
    // 存量 CR 双写损伤修复（\r{2,}\n → \r\n）：既往事故的行尾损伤会让后续
    // 所有标准 CRLF old_string 失配——读入即修，一次损伤不再放大成连环失败
    // （2026-09-21 画像 Ⓑ 实锤：一次行尾损伤放大成 27 次失配）
    const { fixed: repairedContent, count: repairedCr } = repairDuplicatedCr(content);
    const lineEnding = detectLineEnding(repairedContent);
    const normalized = normalizeToLF(repairedContent);

    // 2. 文本匹配编辑（old/new 先入 LF 匹配空间——CR 双写源头治理：
    // 模型从 read 输出复制的文本常带 CRLF 行尾，原样混入会让精确匹配失配、
    // new_string 的 \r\n 经写回行尾恢复再叠一层 \r 产出 \r\r\n 双写）
    const textEdits: ReplaceEdit[] = batch.textEdits.map((e) => ({
      oldText: normalizeToLF(e.oldText),
      newText: normalizeToLF(e.newText),
    }));
    let r: ReturnType<typeof applyEditsToNormalizedContent>;
    try {
      r = applyEditsToNormalizedContent(normalized, textEdits, filePath);
    } catch (err: unknown) {
      // 失配诊断增强（画像 Ⓑ.2）：仅当磁盘文件或调用方原始 old_string 含 CR 时
      // 附行尾形态统计（cr-1828：统计须取归一化**前**的文本——原实现对 normalized /
      // textEdits 统计，两侧恒为 CRLF=0，整行构造上零信息；现双纯 LF 省略，含 CR
      // 才有一眼判别价值）
      if (err instanceof Error && err.message.includes('未找到 old_string')) {
        const rawOlds = batch.textEdits.map((e) => e.oldText).join('\n');
        const eolDiag =
          /\r/.test(repairedContent) || /\r/.test(rawOlds)
            ? `\n行尾诊断：文件 ${describeLineEndings(repairedContent)}；old_string ${describeLineEndings(rawOlds)}（edit 已自动把 CRLF 归一化为 LF 匹配，行尾不是失配原因——内容已变，须 read 重新对齐）`
            : '';
        throw new Error(`${err.message}${eolDiag}`);
      }
      throw err;
    }
    const currentContent = r.newContent;
    const editPositions = r.editPositions;

    // 3. 写回前语法预检（P1 fail-fast）：json 解析 / JS·TS 真实解析器 / 括号配平失败 →
    //    拒绝编辑、文件保持原状。编辑前已损坏的文件放行（修复编辑不该被旧伤锁死）。
    //    解析器懒加载——首次校验代码文件时才付 typescript 的加载成本。
    const syntax = await syntaxCheckBeforeWrite(filePath, normalized, currentContent);
    if (syntax) {
      // cr-1685：原建议「可改用 write 整段重写」等于教调用方绕开护栏——write 不做预检，
      // 账本 160 次拦截里 22 次最终走了 write。改为指向修正 new_string，并附增量线索。
      const hint = editDeltaHint(
        textEdits.map((e) => e.oldText).join('\n'),
        textEdits.map((e) => e.newText).join('\n'),
      );
      throw new Error(
        `编辑被拒绝（写回前语法预检）：${syntax.reason}\n` +
          (hint ? `${hint}\n` : '') +
          `恢复建议：用 read 重新读取目标段落核对 old_string 落点，修正 new_string 后重试 edit。` +
          `不要改用 write 绕过——write 不做语法预检，会把同样的错误原样写进文件。`,
      );
    }

    // 4. 变更摘要（无编辑位置 = 无变更，摘要自带零值短路）
    const { firstChangedLine, diffAdded, diffRemoved } = summarizeEdits(normalized, currentContent, editPositions);

    // 5. 写回（恒 LF 收敛——非 bat/cmd 文件编辑一次即归一；cr-1000）
    const finalContent = restoreLineEndings(currentContent, lineEnding, filePath);
    // 写回终检：任何路径产出的 CR 双写形态在此归一（防御性保险，零成本）
    const { fixed: safeContent } = repairDuplicatedCr(finalContent);
    await fs.writeFile(filePath, safeContent, 'utf-8');
    batch.afterWrite?.(safeContent, rawContent, hookCtx);

    // 6. readback 回显（P2）：编辑落点核验用，行号格式与 read 工具一致
    const readback =
      editPositions.length > 0
        ? renderReadback(currentContent, editPositions)
        : undefined;

    // fuzzy 统计（按实际生效的匹配级别：0=精确，1=归一化模糊）
    const fuzzyMatches = r.matchLevels.filter((lv) => lv >= 1).length;

    return {
      firstChangedLine,
      fuzzyMatches,
      diffAdded,
      diffRemoved,
      readback,
      ...(repairedCr > 0 ? { repairedCr } : {}),
    };
  });
}

/** 行尾形态统计（失配诊断用）：CRLF / 纯 LF / 孤立 CR 各计数量 */
function describeLineEndings(s: string): string {
  const crlf = (s.match(/\r\n/g) ?? []).length;
  const loneCr = (s.match(/\r(?!\n)/g) ?? []).length;
  const lf = (s.match(/(?<!\r)\n/g) ?? []).length;
  return `CRLF=${crlf} LF=${lf} 孤立CR=${loneCr}`;
}

/** readback 渲染：编辑区（新内容坐标）前后各 ~3 行，`行号 文本`（与 read 工具
 *  输出同格式；换行符前缀数组与二分查打 diff.ts 并源共享） */
function renderReadback(content: string, edits: EditPosition[]): string {
  const lines = content.split('\n');
  const breaks = findLineBreaks(content);

  const RANGE = 3;
  const selected = new Set<number>();
  // cr-1662：oldCharStart 是写前坐标——前序编辑改变长度后在新内容里失准，须累加
  // 偏移；窗口终点取编辑区末行（原按起点 ±3 取，多行替换的块尾与其后上下文缺失）
  let offset = 0;
  for (const e of edits) {
    const start = e.oldCharStart + offset;
    offset += e.newCharLen - e.oldCharLen;
    const firstLine = charToLine(breaks, start);
    // 终点 exclusive → 末字符所在行；纯删除（newCharLen=0）退化为起点行
    const lastLine = charToLine(breaks, Math.max(start, start + e.newCharLen - 1));
    for (let l = Math.max(0, firstLine - RANGE); l <= Math.min(lines.length - 1, lastLine + RANGE); l++) {
      selected.add(l);
    }
  }

  const out: string[] = [];
  // cr-1662：首行之前不吐分隔符（原 prev=-2 初值让每个 readback 都以孤立的 `...` 开头）
  let prev: number | undefined;
  for (const l of Array.from(selected).sort((a, b) => a - b)) {
    if (prev !== undefined && l > prev + 1) out.push('...');
    out.push(`${l + 1} ${lines[l]}`);
    prev = l;
  }
  return out.join('\n');
}
