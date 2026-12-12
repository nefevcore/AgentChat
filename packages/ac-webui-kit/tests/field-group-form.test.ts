// ============================================================
// field-group-form.test.ts —— 字段行分组形态的全仓对账门（cr-1699）
//
// 产品裁决：设置表单统一分组列表形态——字段行（kit FieldRow / settings
// DeclaredConfigField）一律装在 kit FieldGroup 组容器内，由组容器承担分层
// （描边 + 行间细线）；行不各自成框。FieldRow 的独立形态（描边 + 浮起影）只剩
// 组外使用一类——仓内不许可：裸行 = 分层回退成「每项一框」。本门静态扫模板：
// 行组件开标签出现时，祖先链里须有 FieldGroup。
// 行组件自身（定义处）不在扫描面——它们就是行。
// ============================================================
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = fileURLToPath(new URL('../../../', import.meta.url));

/** 行组件（须装在 FieldGroup 内）；模板统一 PascalCase，不收 kebab-case 写法 */
const ROW_TAGS = ['FieldRow', 'DeclaredConfigField'];
const ROW_OWNER = /[/\\](FieldRow|DeclaredConfigField)\.vue$/;

function vueFiles(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) vueFiles(full, out);
    else if (e.name.endsWith('.vue')) out.push(full);
  }
  return out;
}

/** 扫描根：各包 client 面 + 宿主 ui 的 client 面 */
function clientDirs(): string[] {
  const pkgs = path.join(REPO, 'packages');
  const dirs = fs.readdirSync(pkgs, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => path.join(pkgs, e.name, 'client'));
  dirs.push(path.join(REPO, 'apps', 'ui', 'client'));
  return dirs;
}

/**
 * 裸行行号：行组件开标签出现时，祖先栈里没有 FieldGroup。
 * 标签扫描跳过注释与引号内字符（属性值里的 > 不截断标签）；未闭合的 void
 * 元素（<input>）留在栈上不影响判定——它不会让后续行凭空多出 FieldGroup 祖先。
 */
function bareRowLines(src: string): number[] {
  const lines: number[] = [];
  const stack: string[] = [];
  let i = 0;
  while (i < src.length) {
    const lt = src.indexOf('<', i);
    if (lt < 0) break;
    if (src.startsWith('<!--', lt)) {
      const end = src.indexOf('-->', lt);
      i = end < 0 ? src.length : end + 3;
      continue;
    }
    const m = /^<(\/?)([A-Za-z][\w.:-]*)/.exec(src.slice(lt, lt + 64));
    if (m === null) { i = lt + 1; continue; }
    let j = lt + m[0].length;
    let quote = '';
    for (; j < src.length; j++) {
      const ch = src[j];
      if (quote !== '') { if (ch === quote) quote = ''; }
      else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === '>') break;
    }
    const tag = m[2]!;
    if (m[1] === '/') {
      const at = stack.lastIndexOf(tag);
      if (at >= 0) stack.length = at;
    } else {
      if (ROW_TAGS.includes(tag) && !stack.includes('FieldGroup')) {
        lines.push(src.slice(0, lt).split('\n').length);
      }
      if (src[j - 1] !== '/') stack.push(tag);
    }
    i = j + 1;
  }
  return lines;
}

describe('cr-1699 · 字段行一律装组（FieldGroup）', () => {
  it('仓内全部 FieldRow / DeclaredConfigField 的祖先链含 FieldGroup', () => {
    const offenders: string[] = [];
    let grouped = 0;
    for (const dir of clientDirs()) {
      for (const file of vueFiles(dir)) {
        if (ROW_OWNER.test(file)) continue;
        const src = fs.readFileSync(file, 'utf-8');
        grouped += (src.match(/<FieldGroup[\s>]/g) ?? []).length;
        for (const line of bareRowLines(src)) offenders.push(path.relative(REPO, file) + ':' + line);
      }
    }
    // 扫描面自检：组容器确有消费方（扫描根写错 = 恒空的假绿）
    expect(grouped).toBeGreaterThan(0);
    expect(offenders, '字段行裸用（不在 FieldGroup 内）：').toEqual([]);
  });

  it('扫描器自检：注释里的行组件不算、引号内的 > 不截断标签、组外的行被报出', () => {
    const ok = [
      '<template>',
      '  <!-- <FieldRow label="注释里的不算" /> -->',
      '  <FieldGroup>',
      '    <FieldRow label="甲"><B @x="() => a > b" /><C attr=">" /></FieldRow>',
      '    <DeclaredConfigField :field="f" />',
      '  </FieldGroup>',
      '</template>',
    ].join('\n');
    expect(bareRowLines(ok)).toEqual([]);
    const bad = [
      '<template>',
      '  <FieldGroup><FieldRow label="甲" /></FieldGroup>',
      '  <div><DeclaredConfigField :field="f" /></div>',
      '  <FieldRow label="乙" />',
      '</template>',
    ].join('\n');
    expect(bareRowLines(bad)).toEqual([3, 4]);
  });

  it('cr-1720 · 并排规则的两容器名同步：FieldGroup 的容器名须全部出现在 FieldRow 的并排查询里', () => {
    const read = (p: string) => fs.readFileSync(path.join(REPO, 'packages/ac-webui-kit/src/base', p), 'utf-8');
    // 容器查询的条件不收 var()——并排阈值只能以容器名区分语境（缺省 700 / 紧凑 520）；
    // 任一侧改名走散 = 紧凑组静默回落上下布局（jsdom 不求值容器查询，锁源码）
    const names = (/container-name:\s*([^;]+);/.exec(read('FieldGroup.vue'))?.[1] ?? '').split(/\s+/);
    expect(names).toContain('field-group');
    expect(names).toContain('field-group-compact');
    const query = /@container\s+([^{]+)\{/.exec(read('FieldRow.vue'))?.[1] ?? '';
    for (const name of names) expect(query).toContain(name);
  });

  it('cr-1725 · 平铺形态（flat）：行间线只在成框形态画，行内边距经 --field-pad 下发', () => {
    const read = (p: string) => fs.readFileSync(path.join(REPO, 'packages/ac-webui-kit/src/base', p), 'utf-8');
    // jsdom 不求值 scoped css，锁源码：行间线选择器缺 :not(.is-flat) 守卫 = 平铺组里行间仍有线；
    // FieldRow 的 padding 不读 --field-pad = 组无法把行内边距归零（平铺行不贴所在面）
    expect(read('FieldGroup.vue')).toMatch(/\.ui-field-group:not\(\.is-flat\) > :deep\(\*:not\(:first-child\)\)\s*\{\s*border-top/);
    expect(read('FieldGroup.vue')).toMatch(/\.ui-field-group\.is-flat\s*\{[^}]*--field-pad:\s*0px/);
    expect(read('FieldRow.vue')).toMatch(/padding:\s*var\(--field-pad,/);
  });
});

