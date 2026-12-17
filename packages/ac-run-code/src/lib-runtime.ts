// ============================================================
// ac-run-code/src/lib-runtime.ts —— 会话级临时库（lib）的 worker 侧运行时
//
// 生命周期：主线程在 run 间持源码注册表（同 agent+conversation 命名空间），
// init 注入 / done 快照带出；worker 侧每次前置求值成对象，经闭包第二参数
// 传入程序体：(async (tools, lib) => { … })(tools, lib)（输出走 globalThis.console，cr-1818）。
// 安全：① 源码过 findBannedModuleSyntax（防借道注入 eval 拼装——求值门单次
// 扫描，define / resolve / 直调三路同门）；② define 试求值自检（自由变量在
// 干净作用域即 ReferenceError——报「必须自包含」）；③ 求值闭包只有 tools
// （无 require/import 面）；④ 注册表容量上限（源码总量 64KB + 条目 32）。
// 零 worker_threads 依赖（tools / checkAbort / strip 经参数注入）——可单测
//（cr-1652 自 worker.ts main() 闭包提出）。
// ============================================================
import { normalizeSource, findBannedModuleSyntax, scanFreeVariables } from 'ac-run-code-core';
import { errText, frameOf, hintSyntaxRecovery } from './diagnostics.ts';

type ToolResult = { ok: boolean; output?: unknown; error?: string };
export type ToolsFace = Record<string, (args?: unknown) => Promise<ToolResult>>;
type Strip = (code: string, options?: { mode?: 'strip' | 'transform' }) => string;

export interface LibApi {
  /** 取用库：resolve('名') 返回求值本体；无参 = 纯静态清单（不执行任何库源码） */
  resolve(name?: string): unknown;
  /** 注册库；返回值带 warning = 词法级外围引用告警（不拒绝） */
  define(name: string, value: unknown): { ok: boolean; registered: string; sizeBytes: number; warning?: string };
}

export interface LibRuntime {
  lib: LibApi;
  /** 源码注册表（done.libExports 快照数据源） */
  registry: Map<string, string>;
  /** 本程序内 define 成功的库名（P1：失败收束时宿主据此提示注册已丢弃） */
  definedInRun: Set<string>;
  /** 调用期引用悬空的坏条目（立项③-C：done.libRotted 带出，主线程剔除） */
  rottedNames: Set<string>;
}

export function createLibRuntime(
  initSource: Record<string, string> | undefined,
  tools: ToolsFace,
  checkAbort: () => void,
  strip: Strip,
): LibRuntime {
  const registry = new Map<string, string>();
  const definedInRun = new Set<string>();
  const rottedNames = new Set<string>();
  if (initSource !== undefined) {
    for (const [name, src] of Object.entries(initSource)) registry.set(name, src);
  }

  /**
   * 函数形态库值的包裹层（立项③-B）：把裸 ReferenceError 改写为指向
   * define 闭包陷阱的可读错误，并记名（不管程序是否捕获异常，rot 事实
   * 已发生——done 统一带出）。仅函数形态包裹；同步函数保持同步（Promise
   * 结果挂 .catch 装饰，不改原函数的 sync/async 语义），length/name 透传。
   */
  function wrapCallable(name: string, value: unknown): unknown {
    if (typeof value !== 'function') return value;
    const rewrite = (err: unknown): unknown => {
      if (err instanceof ReferenceError) {
        rottedNames.add(name);
        return new Error(
          `lib.${name} 调用报 ReferenceError（${err.message}）——该库注册时引用了外围变量（fn.toString() 只带走源码，不带闭包环境），跨程序调用必炸。` +
          `修复：外部值经参数进入或内联为常量后重新 define 同名覆盖；本条目已记入待剔除清单。`,
        );
      }
      return err;
    };
    const wrapper = function (...args: unknown[]): unknown {
      try {
        const out = (value as (...a: unknown[]) => unknown)(...args);
        if (out instanceof Promise) return out.catch((err: unknown) => { throw rewrite(err); });
        return out;
      } catch (err: unknown) {
        throw rewrite(err);
      }
    };
    Object.defineProperty(wrapper, 'name', { value: (value as { name?: string }).name ?? name, configurable: true });
    Object.defineProperty(wrapper, 'length', { value: (value as { length?: number }).length ?? 0, configurable: true });
    return wrapper;
  }

  /** 库源码形态判定（函数形 vs 程序体）：求值分支与 resolve() 摘要单源 */
  function isFnFormSrc(src: string): boolean {
    return /^\s*(async\s+)?(function\b|\(|[\w$]+\s*=>)/.test(src);
  }

  /**
   * 单条库源码 → 值（函数直接求值；程序体形态包裹后求值取 return）。
   * bannedTail：define 路径追加「本程序将失败收束」提示（预检在求值门单次扫描）。
   */
  function evalLibSource(name: string, src: string, bannedTail = ''): unknown {
    checkAbort();
    const banned = findBannedModuleSyntax(src);
    if (banned !== undefined) {
      throw new Error(`lib.${name} 源码被拒：${banned.replace('程序体不允许', '库源码不允许')}${bannedTail}`);
    }
    const isFnForm = isFnFormSrc(src);
    let js: string;
    try {
      // 函数形态：括号包裹后 strip（表达式语境化）。裸 strip 对匿名 function
      // 报 "Expected ident"（strip 只认语句位的函数声明——实测 9eaf3f03 复盘
      // ①：匿名 fn 串与 fn.toString() 带类型的函数直传均炸，具名/箭头侥幸过），
      // 包裹后匿名/具名/箭头/带类型一律成立；程序体形态：先包裹再 strip
      //（顶层 return 在 module 语境非法——与主程序同坑，见 worker.ts 包裹注释）
      js = isFnForm
        ? strip(`(${src})`, { mode: 'strip' })
        : strip(`(function(){\n${src}\n})()`, { mode: 'strip' });
    } catch (err: unknown) {
      // 程序体形态含 await 是高頻误用（9eaf3f03 复盘：sync 包裹里 await 解析必炸）——给针对性正解
      const awaitHint = !isFnForm && /\bawait\b/.test(src)
        ? '——常见嫌疑：程序体形态按同步求值不能含 await，要调 tools 请改 async 函数形态（具名函数或箭头函数源码）'
        : '';
      const e = err instanceof Error ? err : new Error(String(err));
      throw new Error(`lib.${name} 类型擦除失败（限可擦除 TS 语法）：${errText(e)}${frameOf(e, src)}${awaitHint}${hintSyntaxRecovery(src, e.message)}`);
    }
    try {
      if (isFnForm) {
        // 函数源码：直接 Function 求值（箭头函数同样成立）。返回值经
        // wrapCallable 包裹（立项③-B）：调用期 ReferenceError → 可读错误
        // （指向 define 闭包陷阱）+ 记入 rottedNames（done 带出，主线程剔除）
        const make = new Function('tools', `"use strict"; return (${js});`) as (t: ToolsFace) => unknown;
        return wrapCallable(name, make(tools));
      }
      // 程序体形态：包裹求值取 return（同步执行——库不应发起工具调用）
      const make = new Function('tools', `"use strict"; return ${js};`) as (t: ToolsFace) => unknown;
      return make(tools);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      const awaitHint = /await/.test(msg) ? '——await 仅 async 函数形态可用（具名/箭头函数源码须带 async）' : '';
      throw new Error(`lib.${name} 求值失败：${msg}${awaitHint}——库必须自包含（外部值经参数或内联常量进入）`);
    }
  }

  // 保留名（Proxy 不代理到注册表）：define/resolve 防被已注册库名遮蔽；
  // then/catch/finally 防被当 Promise 探测（await lib 误入注册表查询）。
  const LIB_RESERVED = new Set([
    'define', 'resolve', 'then', 'catch', 'finally',
    'toJSON', 'valueOf', 'toString', 'constructor',
  ]);

  /** define 收到的 value 类型简述（错误信息用） */
  function describeLibValue(value: unknown): string {
    if (value === null) return 'null';
    if (Array.isArray(value)) return `数组（${value.length} 项）`;
    if (typeof value === 'object') return '对象';
    return `${typeof value} "${String(value).slice(0, 40)}"`;
  }

  const libMethods = {
    /**
     * 取用库：resolve('名') 返回求值本体（使用路径）；无参 = 清单（立项③-A，
     * 2026-09-21 裁决：未指定执行函数则不予任何执行）——纯静态摘要，不执行
     * 任何库源码（旧形态全量求值有两宗罪：查看行为带执行副作用；单条
     * 坏库炸整次列举）。逐条 try/catch 隔离，摘要失败给 error 占位不炸整表。
     */
    resolve: (name?: string): unknown => {
      if (name === undefined) {
        const all: Record<string, unknown> = {};
        for (const [n, src] of registry.entries()) {
          try {
            all[n] = {
              kind: isFnFormSrc(src) ? 'function' : 'program',
              size: src.length,
              preview: src.length > 120 ? src.slice(0, 120) + '…' : src,
            };
          } catch {
            all[n] = { error: 'lib.' + n + ' 摘要生成失败' };
          }
        }
        return all;
      }
      const src = registry.get(name);
      if (src === undefined) throw new Error('lib.' + name + ' 未注册（可用：' + ([...registry.keys()].join('、') || '无') + '）');
      return evalLibSource(name, src);
    },
    /**
     * 注册临时库。value 为函数时取源码（fn.toString()，TS 标注原样保留）；
     * 为程序体字符串时直接存。注册即试求值自检：自由变量在干净作用域会
     * ReferenceError——库函数必须自包含（外部值经参数或内联常量进入）。
     */
    define: (name: string, value: unknown): { ok: boolean; registered: string; sizeBytes: number; warning?: string } => {
      checkAbort();
      if (typeof name !== 'string' || !/^[\w-$]{1,64}$/.test(name)) {
        throw new Error(`lib 名必须为 1-64 位标识符（收到 ${String(name)}）`);
      }
      let src: string;
      if (typeof value === 'function') src = value.toString();
      else if (typeof value === 'string' && value.trim() !== '') src = value;
      else
        throw new Error(
          `lib.define 第二参数须为函数或含 return 的程序体字符串（收到 ${describeLibValue(value)}）。` +
            (typeof value === 'object' && value !== null
              ? '对象/数组无法跨程序传递——注册读取/加工逻辑的函数（数据经参数进入、调用时现算），或把纯计算逻辑写成源码字符串；正确示例：lib.define("pick", "(obj, keys) => keys.map(k => obj[k]).join(\\" | \\")")'
              : typeof value === 'string'
                ? '空字符串不是有效源码——写函数源码或含 return 的程序体字符串'
                : '正确示例：lib.define("pick", "(obj, keys) => keys.map(k => obj[k]).join(\\" | \\")")'),
        );
      src = normalizeSource(src);
      // 试求值自检（定义期发现自由变量，而非使用期）；banned 预检同在求值门
      //（单次扫描，define / resolve / 直调三路同门）——define 路径追加失败收束提示
      evalLibSource(name, src, '——本程序将失败收束，本程序内 define 的库全部不生效；先修好源码再定义');
      // 自由变量词法告警（2026-09-21 lib DX 增强：防呆不拒绝）。函数体内的
      // 外围引用试求值抓不到（只造函数不执行体）——词法扫描在 define 期露头：
      // 注册/resolve/同程序直调原函数都成功（闭包活着），唯独跨程序 resolve
      // 后调用炸 ReferenceError——「测试时好、复用时炸」的静默陷阱。
      let warning: string | undefined;
      const freeVars = scanFreeVariables(src);
      if (freeVars.length > 0) {
        warning =
          'lib.' + name + ' 引用了外围变量 ' + freeVars.join('、') +
          '——跨程序复用时这些变量不存在（fn.toString() 只带走源码，不带闭包环境），调用将报 ReferenceError。' +
          '修复：外部值经参数进入（第二参数写 (n, LIMIT) => … 把外围值收为参数）或内联为常量。';
      }
      // 容量闸：源码总量 64KB / 条目 32
      const prev = registry.get(name);
      const total = [...registry.entries()].reduce((n, [k, v]) => n + (k === name ? 0 : v.length), 0) + src.length;
      if (total > 64 * 1024) throw new Error(`lib 注册表超容量（总量 ${total}B > 64KB）——lib 存小型工具函数而非数据本体：请把「读取+加工」逻辑包成函数（数据经参数传入、调用时现算），或精简/复用已有库`);
      if (registry.size >= 32 && prev === undefined) throw new Error('lib 条目数超限（32）');
      registry.set(name, src);
      definedInRun.add(name);
      return { ok: true, registered: name, sizeBytes: src.length, ...(warning !== undefined ? { warning } : {}) };
    },
  };

  // 直调糖（lib DX 增强）：lib.已注册名 与 lib.resolve('名') 同通道同结果
  const lib = new Proxy(libMethods, {
    get(target, prop: string | symbol) {
      if (typeof prop === 'string' && !LIB_RESERVED.has(prop)) {
        const src = registry.get(prop);
        if (src !== undefined) return evalLibSource(prop, src);
        if (prop !== 'inspect' && prop !== 'nodejs.util.inspect.custom') {
          throw new Error(
            'lib.' + prop + ' 未注册（可用：' + ([...registry.keys()].join('、') || '无') +
            '）。注册：lib.define(\'' + prop + '\', fn)；取用：lib.resolve(\'' + prop + '\') 或直调 lib.' + prop + '(...)',
          );
        }
      }
      return Reflect.get(target, prop);
    },
  }) as LibApi;
  return { lib, registry, definedInRun, rottedNames };
}
