#!/usr/bin/env node
/**
 * rg-define.mjs —— bundle 构建期注入 ripgrep 二进制路径（cr-1810）
 *
 * 为什么需要：esbuild bundle 把 @vscode/ripgrep 主包 lib/index.js 内联，而该模块
 * 靠 createRequire(import.meta.url).resolve('@vscode/ripgrep-<plat>-<arch>/bin/rg')
 * 定位二进制——内联后 import.meta.url 漂移到 dist/*.mjs，pnpm 严格布局下平台子包
 * 从 dist/ 向上不可解析（只在 packages/ac-fs-search/node_modules 下可解析）。
 * cr-1205 修好了源码直载形态（经主包 rgPath、从 rg-core.ts 自身目录解析），bundle
 * 把同一问题原样打了回来——曾靠用户主目录散装副本偶遇命中，干净机器静默降级
 * Node 回退（cr-1807 清除副本并补诊断日志）。
 *
 * 做法：构建期从 ac-fs-search 包目录解析（与源码形态同一基准——pnpm-safe），经
 * esbuild define 把 rg-core.ts 里的 `__AC_RG_PATH__` 替换为字符串字面量。
 * 源码直载形态该标识符只是 declare const（strip-only 下擦除、运行时 undefined）
 * → resolveRgPath 回落 import 解析，行为不变。
 *
 * 适用范围（cr-1810 裁决）：**仅 dev 壳 bundle**（build-shell-bundle.mjs，本仓库
 * 自用、构建机即运行机）。发布链 build-bundle.mjs 不注入——自包含产物不携带
 * node_modules，绝对路径会绑死构建机（publish.yml 在 ubuntu-latest 构建）；发布
 * 形态维持既有回落（import 失败 → Node 回退），rg 随发布装配是另一议题。
 *
 * 解析失败即抛（构建期 fail-loud）：dev 壳 bundle 里 rg 不可用是缺陷，不带病出货。
 */
import { createRequire } from 'node:module';
import path from 'node:path';

/**
 * @param {string} root 仓库根（绝对路径）
 * @returns {{ __AC_RG_PATH__: string }} esbuild define 片段（展开进 build options）
 */
export function rgDefine(root) {
  const req = createRequire(path.join(root, 'packages', 'ac-fs-search', 'package.json'));
  let rgPath;
  try {
    rgPath = req('@vscode/ripgrep').rgPath;
  } catch (err) {
    throw new Error('[rg-define] 无法从 packages/ac-fs-search 解析 @vscode/ripgrep——请先 pnpm install（平台子包 optionalDependencies 随主包装配）: ' + err.message);
  }
  if (typeof rgPath !== 'string' || !rgPath) {
    throw new Error('[rg-define] @vscode/ripgrep 主包导出的 rgPath 非法: ' + JSON.stringify(rgPath));
  }
  // JSON.stringify 产出带引号的 JS 字符串字面量（反斜杠等已转义）——esbuild define 要求值是表达式文本
  return { __AC_RG_PATH__: JSON.stringify(rgPath) };
}
