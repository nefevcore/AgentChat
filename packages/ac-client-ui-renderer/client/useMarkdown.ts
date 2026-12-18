// ============================================================
// Markdown 渲染 composable（语法高亮 + 复制按钮）
//（M27.2-2：随 renderer 件迁入本包——markdown 管线 owning 资产）
// ============================================================

import MarkdownIt from 'markdown-it';
import { hljs, ensureHljsLanguage, hljsLanguageVersion } from './hljs-languages';
import { registerAbapLanguage } from './abap-hljs';
import { katexVersion } from './markdownMath';
import { logger } from './logger';

// 注册 ABAP 语言高亮
registerAbapLanguage();

// ---- 动态语法高亮主题 ----
let themeStyleEl: HTMLStyleElement | null = null;

function ensureThemeStyle(): HTMLStyleElement {
  if (!themeStyleEl) {
    themeStyleEl = document.createElement('style');
    themeStyleEl.id = 'hljs-theme';
    document.head.appendChild(themeStyleEl);
  }
  return themeStyleEl;
}

function applyTheme(isDark: boolean) {
  // 使用内联简单主题（避免额外 CSS 文件依赖）。
  // cr-130 判定：以下两份色板属指南 R1「分类色板」例外（每个语法 token 一类一色，
  // 语义 ≠ 分类——勿并入 --ok/--warn/--err 语义族），故逐字保留第三方主题值、
  // 仅作例外登记；新增/改色仍需过双主题对比度。
  const lightTheme = `
.hljs{color:#383a42;background:#fafafa}
.hljs-comment,.hljs-quote{color:#a0a1a7;font-style:italic}
.hljs-doctag,.hljs-keyword,.hljs-formula{color:#a626a4}
.hljs-section,.hljs-name,.hljs-selector-tag,.hljs-deletion,.hljs-subst{color:#e45649}
.hljs-literal{color:#0184bb}
.hljs-string,.hljs-regexp,.hljs-addition,.hljs-attribute,.hljs-meta .hljs-string{color:#50a14f}
.hljs-attr,.hljs-variable,.hljs-template-variable,.hljs-type,.hljs-selector-class,.hljs-selector-attr,.hljs-selector-pseudo,.hljs-number{color:#986801}
.hljs-symbol,.hljs-bullet,.hljs-link,.hljs-meta,.hljs-selector-id,.hljs-title{color:#4078f2}
.hljs-built_in,.hljs-title.class_,.hljs-class .hljs-title{color:#c18401}
.hljs-emphasis{font-style:italic}
.hljs-strong{font-weight:bold}
.hljs-link{text-decoration:underline}
`;
  const darkTheme = `
.hljs{color:#d6deeb;background:#011627}
.hljs-keyword{color:#c792ea;font-style:italic}
.hljs-built_in{color:#addb67;font-style:italic}
.hljs-type{color:#82aaff}
.hljs-literal{color:#ff5874}
.hljs-number{color:#f78c6c}
.hljs-regexp{color:#5ca7e4}
.hljs-string{color:#ecc48d}
.hljs-subst{color:#d3423e}
.hljs-symbol{color:#82aaff}
.hljs-class{color:#ffcb8b}
.hljs-function{color:#82aaff}
.hljs-title{color:#dcdcaa;font-style:italic}
.hljs-params{color:#7fdbca}
.hljs-comment{color:#637777;font-style:italic}
.hljs-doctag{color:#7fdbca}
.hljs-meta,.hljs-meta .hljs-keyword{color:#82aaff}
.hljs-meta .hljs-string{color:#ecc48d}
.hljs-section{color:#82b1ff}
.hljs-attr,.hljs-name,.hljs-tag{color:#7fdbca}
.hljs-attribute{color:#80cbc4}
.hljs-variable{color:#addb67}
.hljs-bullet{color:#d9f5dd}
.hljs-code{color:#80cbc4}
.hljs-emphasis{color:#c792ea;font-style:italic}
.hljs-strong{color:#addb67;font-weight:bold}
.hljs-formula{color:#c792ea}
.hljs-link{color:#ff869a}
.hljs-quote{color:#697098;font-style:italic}
.hljs-selector-tag{color:#ff6363}
.hljs-selector-id{color:#fad430}
.hljs-selector-class{color:#addb67;font-style:italic}
.hljs-selector-attr,.hljs-selector-pseudo{color:#c792ea;font-style:italic}
.hljs-template-tag{color:#c792ea}
.hljs-template-variable{color:#addb67}
.hljs-addition{color:#addb67ff;font-style:italic}
.hljs-deletion{color:#ef535090;font-style:italic}
// ABAP specific
.hljs-meta{color:#c792ea}
`;
  ensureThemeStyle().textContent = isDark ? darkTheme : lightTheme;
}

// 初始化主题 + DOM 事件监听：惰性装配（crash-hardening 批）——模块顶层
// 访问 document/window 会在 node 求值环境（vitest 默认 env / 行包宿主半）
// 直接 ReferenceError；视图链静态导入后 node 消费面真实存在（singles
// draft/title 测试即此前车）。首次 useMarkdown()/render 求值时装配，幂等。
let domWired = false;
function getIsDark(): boolean {
  const html = document.documentElement;
  if (html.classList.contains('dark')) return true;
  if (html.classList.contains('light')) return false;
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

function wireThemeDom(): void {
  if (domWired || typeof document === 'undefined') return;
  domWired = true;
  applyTheme(getIsDark());
  // 监听系统偏好变化
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', (e) => {
    // 仅在未手动设置主题时跟随系统
    const html = document.documentElement;
    if (!html.classList.contains('dark') && !html.classList.contains('light')) {
      applyTheme(e.matches);
    }
  });
  // 监听手动主题切换事件
  window.addEventListener('theme-changed', ((e: CustomEvent) => {
    applyTheme(e.detail.theme === 'dark');
  }) as EventListener);
  // 代码块复制按钮：document 级事件委托（同批惰性化——模块顶层
  // document 访问同罪）。复制按钮由 fence 渲染规则注入 v-html（模板
  // 上无法挂 @click），消费方又众多（聊天消息/文件预览/工具卡/版本
  // 对话框……）——在渲染方统一委托处理：任何以 v-html 渲染本管线输出
  // 的容器，复制按钮即点即用；消费方不各自挂监听（重复挂载会双触发
  // writeText）。
  document.addEventListener('click', (e: Event) => {
    const copyBtn = (e.target as HTMLElement).closest(
      '.md-code-block-btn[data-action="copy"]',
    ) as HTMLElement | null;
    if (!copyBtn) return;

    const block = copyBtn.closest('.md-code-block');
    const codeEl = block?.querySelector('pre code');
    if (!codeEl) return;

    const text = codeEl.textContent || '';
    navigator.clipboard.writeText(text).then(() => {
      copyBtn.classList.add('copied');
      const textSpan = copyBtn.querySelector('.md-code-block-btn-text');
      if (textSpan) textSpan.textContent = '已复制';
      setTimeout(() => {
        copyBtn.classList.remove('copied');
        if (textSpan) textSpan.textContent = '复制';
      }, 2000);
    }).catch(() => {
      const textSpan = copyBtn.querySelector('.md-code-block-btn-text');
      if (textSpan) textSpan.textContent = '失败';
      setTimeout(() => {
        if (textSpan) textSpan.textContent = '复制';
      }, 1500);
    });
  });
}

// ---- YAML frontmatter（文档首部 --- 围合的元数据块）----
// 背景：markdown-it 无 frontmatter 概念，首行 --- 落入 hr/setext 规则——
//   `---\nname: x\n---` 渲染成 hr + h2(name: x) + hr，元数据被错误
//   结构化（SKILL.md/文档预览、消息引用文件头时版面错乱）。
// 处置：块级规则在文档最首识别围合块，整体渲染为键值网格；
//   保守回落：非文档首部 / 未闭合 / 内容无任何键值行 → 不匹配，
//   保持默认行为（中段 --- 分隔线、setext 标题不受影响）。

/** HTML 文本转义（frontmatter 键/值来自 LLM 输出与用户文件，不可信） */
function escapeFrontmatterText(s: string): string {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** frontmatter 值的引号包裹剥除（"v" / 'v' → v；不配对则原样） */
function unquoteFrontmatterValue(value: string): string {
    if (value.length >= 2) {
        const head = value[0];
        const tail = value[value.length - 1];
        if ((head === '"' && tail === '"') || (head === "'" && tail === "'")) return value.slice(1, -1);
    }
    return value;
}

/**
 * 浅解析 frontmatter 键值行：`key: value` 一行一条。
 * 键 = 标识符形（首字符非数字），冒号后须跟空白或行尾（YAML 惯例——
 * `http://x` 这类裸标量不会被误判为键）；# 注释行、列表/嵌套映射等
 * 复杂形态不展开（项行非键值行，跳过；宿主键值缺省空串）。
 */
export function parseFrontmatterEntries(yamlText: string): Array<{ key: string; value: string }> {
    const entries: Array<{ key: string; value: string }> = [];
    for (const rawLine of yamlText.split('\n')) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#')) continue;
        const m = /^([A-Za-z_$][\w$@.\-]*)[ \t]*:(?:[ \t]+(.*))?$/.exec(line);
        if (!m) continue;
        const raw2 = m[2] as string | undefined;
        entries.push({ key: m[1], value: unquoteFrontmatterValue((raw2 ?? '').trim()) });
    }
    return entries;
}

/** frontmatter 块级识别（注册于 block 规则链最前，先于 hr/setext 抢占） */
function frontmatterBlockRule(state: any, startLine: number, _endLine: number, silent: boolean): boolean {
    const lineText = (line: number) => state.getLines(line, line + 1, 0, false);
    // 本块必须是纯 --- 围栏行（3+ 连字符，允许尾随空白）
    if (!/^-{3,}[ \t]*$/.test(lineText(startLine))) return false;
    // 仅文档最首（此前只允许空白行；中段 --- 仍是分隔线/setext 下划线）
    if (startLine > 0 && state.getLines(0, startLine, 0, false).trim() !== '') return false;
    // 找闭合 --- 行
    let closeLine = -1;
    for (let line = startLine + 1; line < state.lineMax; line++) {
        if (/^-{3,}[ \t]*$/.test(lineText(line))) { closeLine = line; break; }
    }
    if (closeLine < 0) return false; // 未闭合（流式中间态）→ 默认渲染
    const yamlText = state.getLines(startLine + 1, closeLine, 0, false);
    // 无任何键值行（空块/纯文本）→ 不按 frontmatter 处理，回落默认
    if (parseFrontmatterEntries(yamlText).length === 0) return false;
    if (!silent) {
        const token = state.push('frontmatter', '', 0);
        token.meta = { yaml: yamlText };
        token.map = [startLine, closeLine + 1];
        state.line = closeLine + 1;
    }
    return true;
}

/** 渲染 frontmatter 为元数据表（table 两栏：键列自适应对齐，值列可换行） */
function renderFrontmatterBlock(yamlText: string): string {
    const rows = parseFrontmatterEntries(yamlText).map(({ key, value }) =>
        `<tr><td class="md-frontmatter-key">${escapeFrontmatterText(key)}</td>` +
        `<td class="md-frontmatter-value">${escapeFrontmatterText(value)}</td></tr>`,
    );
    return `<table class="md-frontmatter"><tbody>${rows.join('')}</tbody></table>`;
}

/** cr-1210：超长不可断 token 判定（≥25 连续「类 ASCII 词」字符——URL/哈希/路径）。
 *  CJK/全角不在字符类内：中文每字皆可断行，不构成不可断 token——中文夹
 *  标识符的散文句不会整句误命中（cr-1183 的 [^\s]{25,} 对中文系统性过敏） */
const TABLE_LONG_TOKEN_RE = /[\w$@./:#?&=%+~,-]{25,}/;

/** 单元格 inline children 的长 token 统计：返回 [长 token 字符数, 总字符数]。
 *  text/code_inline 均查；softbreak 已把跨行串切成段，天然不误判跨行长文 */
function cellLongTokenStats(children?: any[]): [number, number] {
    let longChars = 0;
    let totalChars = 0;
    for (const c of children ?? []) {
        if (c.type === 'text' || c.type === 'code_inline') {
            totalChars += c.content.length;
            for (const m of c.content.match(TABLE_LONG_TOKEN_RE) ?? []) longChars += m.length;
        }
    }
    return [longChars, totalChars];
}

/** cr-1183/1210 列级分类：前瞻本表 token 树。clamp = 列内长 token 字符占
 *  总字符 ≥60%（真贪婪列：URL/SHA 列浓度 90~100%，散文列 <45%）；任一
 *  长 token 就整列封顶会误伤中文散文列（cr-1210 实测教训）。auto 布局按
 *  max-content 比例分宽，真贪婪列吃光表宽饿死其他列，须封顶 */
const TABLE_CLAMP_DENSITY = 0.6;

function detectClampColumns(tokens: any[], tableOpenIdx: number): boolean[] {
    const longOf: number[] = [];
    const totalOf: number[] = [];
    let col = 0;
    for (let i = tableOpenIdx + 1; i < tokens.length; i++) {
        const t = tokens[i];
        if (t.type === 'table_close') break;
        if (t.type === 'tr_open') { col = 0; continue; }
        if (t.type === 'th_open' || t.type === 'td_open') {
            const inlineTok = tokens[i + 1];
            if (inlineTok?.type === 'inline') {
                const [longChars, totalChars] = cellLongTokenStats(inlineTok.children);
                longOf[col] = (longOf[col] ?? 0) + longChars;
                totalOf[col] = (totalOf[col] ?? 0) + totalChars;
            }
            col++;
        }
    }
    return longOf.map((v, i) => totalOf[i] > 0 && v / totalOf[i] >= TABLE_CLAMP_DENSITY);
}

/**
 * 本地图片 src 词表（image 重写安全门）：files/ 前缀（数据根上传/Agent
 * 专用空间约定形）或 Windows 盘符/UNC/POSIX 根锚定的绝对路径。裸相对
 * 路径（images/pic.png）与 http(s)/data: 等其余 src 一律不重写——外站
 * 图与站内路由路径不得误伤。
 */
const LOCAL_IMAGE_SRC_RE = /^(?:files\/|[A-Za-z]:[\\/]|\\\\|\/)/;

/**
 * 二次包裹守卫：带 query/锚点的 src（/api/workspace/raw?path=… 端点形）
 * 已是可渲染 URL——再包一层 raw 直链会把工作 URL 弄坏。/api/ 前缀同理
 *（站内 API 路由不是文件路径）。
 */
const RAW_LINK_SKIP_RE = /(?:[?#]|^\/api\/)/;

// ---- 创建实例工厂 ----
let mdInstance: MarkdownIt | null = null;
let mdPlainInstance: MarkdownIt | null = null;

/** 创建共享的 markdown-it 基础配置 + 自定义规则
 *  trusted：放行 raw HTML（文件预览 Markdown 视图——渲染进沙箱 iframe，
 *  不进应用 DOM，安全由消费方容器承担；聊天实例恒 false） */
function createBaseInstance(trusted = false): MarkdownIt {
    const md = new MarkdownIt({
        html: trusted,
        linkify: true,
        breaks: true,
        highlight(str: string, lang: string): string {

            // 未注册语言异步拉取（本次回落转义纯文本；注册完成后

            // hljsLanguageVersion 递增 → 消费方重渲染补齐高亮）

            if (lang) void ensureHljsLanguage(lang);

            if (lang && hljs.getLanguage(lang)) {
                try {
                    return hljs.highlight(str, { language: lang }).value;
                } catch (e) { /* fallthrough */ }
            }
            return md.utils.escapeHtml(str);
        },
    });

    // 禁用模糊链接匹配，避免将 "TODO.md" 等文件名误识别为链接（.md 是摩尔多瓦 ccTLD）
    md.linkify.set({ fuzzyLink: false });

    // 链接统一新开页：应用是 SPA，markdown 链接整页跳转会丢失会话状态——
    // 所有实例（聊天/思考/文件预览）的 <a> 一律补 target=_blank + noopener
    const defaultLinkOpen = md.renderer.rules.link_open
        ?? ((tokens: any[], idx: number, options: any, env: any, self: any) =>
            self.renderToken(tokens, idx, options));
    md.renderer.rules.link_open = (tokens: any[], idx: number, options: any, env: any, self: any) => {
        const token = tokens[idx];
        if (!token.attrGet('target')) {
            token.attrSet('target', '_blank');
            token.attrSet('rel', 'noopener noreferrer');
        }
        return defaultLinkOpen(tokens, idx, options, env, self);
    };

    // 本地图片 src 重写（cr-1005，多模态下行表达力）：LLM 正文以 markdown
    // 引用工作区图片（![图](files/x/_tmp/a.jpg)，或 cr-22 绝对路径主形态）
    // 时，浏览器按页面相对路径解析必 404 裂图——重写为 workspace raw 直链
    //（与 UserMessage 缩略图 filePreviewUrl 同一端点单源）。绝对路径的
    // 数据根包含判定由服务端 resolveWorkspaceFile 承担（根外 404，与文件
    // 预览同语义）。词表安全门 LOCAL_IMAGE_SRC_RE。默认规则保留（alt 由
    // children 内联文本渲染——renderToken 通用路径不覆盖它）。
    const defaultImage = md.renderer.rules.image
        ?? ((tokens: any[], idx: number, options: any, env: any, self: any) =>
            self.renderToken(tokens[idx], idx, options));
    md.renderer.rules.image = (tokens: any[], idx: number, options: any, env: any, self: any) => {
        const token = tokens[idx];
        const srcIndex = token.attrIndex('src');
        if (srcIndex >= 0) {
            const raw = String(token.attrs[srcIndex][1] ?? '');
            if (!RAW_LINK_SKIP_RE.test(raw)) {
                try {
                    // src 经 markdown-it normalizeLink 已百分号编码（反斜杠
                    // → %5C 等）——解码后按词表判定，重写时整体重编码
                    const decoded = decodeURIComponent(raw);
                    if (LOCAL_IMAGE_SRC_RE.test(decoded)) {
                        token.attrs[srcIndex][1] = '/api/workspace/raw?path=' + encodeURIComponent(decoded);
                    }
                } catch { /* 畸形 % 序列——保持原样 */ }
            }
        }
        return defaultImage(tokens, idx, options, env, self);
    };

    // 自定义表格渲染 —— 包裹滚动容器 + 贪婪列分类（cr-1183）
    // clampCols/cellCol 是渲染期闭包态：md.render 同步执行不重入，跨渲染不串扰
    let clampCols: boolean[] = [];
    let cellCol = 0;
    md.renderer.rules.table_open = (tokens: any[], idx: number) => {
        clampCols = detectClampColumns(tokens, idx);
        return '<div class="md-table-wrapper"><table>';
    };
    md.renderer.rules.table_close = () => '</table></div>';
    md.renderer.rules.tr_open = () => { cellCol = 0; return '<tr>'; };
    // th/td open 改写：clamp 列 attrJoin('class')（合并既有 attrs），随后走
    // 默认链——markdown-it 未给这些键注册专属 rules（缺席时 render 内部回落
    // renderToken，类型层标为必有是误报），捕获在覆写前与 link_open/image 同款
    const renderOpenDefault = (ts: any[], i: number, o: any, _e: any, s: any) => s.renderToken(ts, i, o);
    const rulesMap: Record<string, any> = md.renderer.rules;
    const thOpenDefault = rulesMap.th_open ?? renderOpenDefault;
    const tdOpenDefault = rulesMap.td_open ?? renderOpenDefault;
    md.renderer.rules.th_open = (tokens: any[], idx: number, options: any, env: any, self: any) => {
        if (clampCols[cellCol]) tokens[idx].attrJoin('class', 'md-col-clamp');
        cellCol++;
        return thOpenDefault(tokens, idx, options, env, self);
    };
    md.renderer.rules.td_open = (tokens: any[], idx: number, options: any, env: any, self: any) => {
        if (clampCols[cellCol]) tokens[idx].attrJoin('class', 'md-col-clamp');
        cellCol++;
        return tdOpenDefault(tokens, idx, options, env, self);
    };

    // 自定义 YAML frontmatter —— 文档首部 --- 元数据块 → 键值网格
    //（规则与浅解析见文件头部 frontmatter 段）
    md.block.ruler.before('table', 'frontmatter', frontmatterBlockRule);
    md.renderer.rules.frontmatter = (tokens: any[], idx: number) =>
        renderFrontmatterBlock(String(tokens[idx]?.meta?.yaml ?? ''));

    // 自定义代码块渲染 —— 添加语言标签 + 复制按钮
    const defaultRender = md.renderer.rules.fence!;
    md.renderer.rules.fence = (tokens: any[], idx: number, options: any, env: any, self: any) => {
        const token = tokens[idx];
        // lang 取首词并转义：token.info 来自 LLM 输出（不可信，如 skill_read 读到的
        // 文件内容），未转义直接进 v-html 可注入 onerror 等事件载荷
        const rawLang = (token.info || 'text').trim().split(/\s+/)[0] || 'text';
        const lang = md.utils.escapeHtml(rawLang);
        const highlighted = defaultRender(tokens, idx, options, env, self);
        const copyIcon = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`;
        const checkIcon = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`;
        return `
<div class="md-code-block">
  <div class="md-code-block-banner">
    <span class="md-code-block-lang">${lang}</span>
    <div class="md-code-block-actions">
      <button class="md-code-block-btn" data-action="copy">
        <span class="md-code-block-btn-icon md-code-block-btn-icon-copy">${copyIcon}</span>
        <span class="md-code-block-btn-icon md-code-block-btn-icon-check" style="display:none">${checkIcon}</span>
        <span class="md-code-block-btn-text">复制</span>
      </button>
    </div>
  </div>
  ${highlighted}
</div>`;
    };

    return md;
}

/** 完整渲染实例（基础配置；KaTeX 数学规则由 ensureKatex 首次遇公式时装配） */
function getMarkdownInstance(): MarkdownIt {
    if (mdInstance) return mdInstance;
    mdInstance = createBaseInstance();
    return mdInstance;
}

// KaTeX 就绪信号 katexVersion 住 markdownMath.ts（无 DOM 依赖，分块渲染
// 在 node 测试环境直连导入）——useMarkdown 仅消费不转出（cr-448）。

/** 数学分隔符特征（$…$ / $$…$$）：命中才值得拉取 KaTeX */
const MATH_HINT = /\$\$?[^\n$]+\$\$?/;

let katexReady = false;
let katexLoading: Promise<void> | null = null;

/**
 * `${` 不作行内公式开定界符（cr-1710）。
 *
 * texmath 的 dollars 行内规则以单个 `$` 起始、与同一行最近的非空格前导 `$`
 * 配对，中间内容整体交给 KaTeX。模板占位符 `${字段}` 的 `$` 同样满足起始
 * 条件——两个占位符之间的整段正文被配成一条公式。本规则插在 math_inline
 * 之前：`$` 后紧跟 `{` 即按字面文本消费这两个字符，占位符的 `$` 不再参与
 * 公式配对。
 *
 * 代价：以裸花括号组开头的行内公式（`${a}+b$`）不再识别，需改写表达式或
 * 改用 `$$…$$`。行内代码 / 围栏代码内的 `${…}` 不经行内规则，本就字面。
 */
function exemptTemplatePlaceholder(md: MarkdownIt): void {
    md.inline.ruler.before('math_inline', 'dollar_brace', (state: any, silent: boolean) => {
        if (state.src[state.pos] !== '$' || state.src[state.pos + 1] !== '{') return false;
        if (!silent) state.pending += '${';
        state.pos += 2;
        return true;
    });
}


/**
 * 按需装配 KaTeX 数学渲染（首次遇到公式时调用，幂等）。
 * 变更前 katex + markdown-it-texmath 是静态 import：无公式的会话也要付
 * ~270KB(min) 的下载/解析/执行成本，且随渲染管线一起落在首屏。此处移到
 * 懒路径，连带两份样式表（katex.min.css 声明字体引用）一并懒注入。
 */
function ensureKatex(): Promise<void> {
    if (katexReady) return Promise.resolve();
    if (!katexLoading) {
        katexLoading = Promise.all([
            import('katex'),
            import('markdown-it-texmath'),
            import('katex/dist/katex.min.css'),
            import('markdown-it-texmath/css/texmath.css'),
        ])
            .then(([katexMod, texmathMod]) => {
                const engine = (katexMod as { default?: unknown }).default ?? katexMod;
                const texmath = (texmathMod as { default?: unknown }).default ?? texmathMod;
                getMarkdownInstance().use(texmath as never, {
                    engine,
                    delimiters: 'dollars',
                    katexOptions: {
                        throwOnError: false,
                        // cr-130：R1 语义色迁移——公式错误墨色 hex → 令牌
                        // （KaTeX 以内联 style="color:…" 输出，应用内解析 var）
                        errorColor: 'var(--err)',
                        strict: 'ignore',
                    },
                } as never);
                // cr-1710：模板占位符 `${字段}` 的 $ 不作公式开定界符——须在
                // texmath 装配之后插（锚点 math_inline 由 texmath 注册）
                exemptTemplatePlaceholder(getMarkdownInstance());
                katexReady = true;
                katexVersion.value++;
            })
            .catch(() => undefined); // 装配失败：公式回落原文（不影响其余渲染）
    }
    return katexLoading;
}

/** 轻量渲染实例（不含数学公式，用于思考内容等性能敏感场景） */
function getMarkdownPlainInstance(): MarkdownIt {
    if (mdPlainInstance) return mdPlainInstance;
    mdPlainInstance = createBaseInstance();
    return mdPlainInstance;
}

// ---- 受信渲染实例（文件预览 Markdown 视图专用）----
// raw HTML 放行（html:true）——README 等 Markdown 文档常带 <div align>/
// <img>/<details> 原生标签，聊天实例（html:false）会转义成字面文本。
// 惰性创建：与另两实例同款懒初始化。KaTeX 不在受信实例装配（预览场景
// 罕见公式，避免动态 import 管线分叉）。
let mdTrustedInstance: MarkdownIt | null = null;

function getMarkdownTrustedInstance(): MarkdownIt {
    if (mdTrustedInstance) return mdTrustedInstance;
    mdTrustedInstance = createBaseInstance(true);
    return mdTrustedInstance;
}

// ---- 文件路径检测 ----
// 匹配工作区文件路径：./path/file.ext、/path/file.ext、path/to/file.ext，
// 以及 Windows 反斜杠形（src\path\file.ext、C:\path\file.ext；分隔符可混用）
// 需要包含路径分隔符 + 已知文件扩展名
const KNOWN_EXTS = [
    'html', 'htm', 'css', 'js', 'mjs', 'ts', 'tsx', 'jsx', 'json', 'txt', 'md',
    'py', 'java', 'xml', 'yaml', 'yml', 'toml', 'ini', 'cfg', 'env', 'sh', 'bash',
    'ps1', 'sql', 'abap', 'vue', 'svelte', 'rs', 'go', 'rb', 'php', 'swift', 'kt',
    'scala', 'c', 'cpp', 'cxx', 'h', 'hpp', 'cs', 'bat', 'cmd', 'log', 'csv',
    'svg', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'ico',
];

/** 扩展名前哨（廉价且严格宽松于 FILE_PATH_PATTERN：后者要求以 KNOWN_EXTS
 *  成员结尾，故真匹配必先通过本测试）。无 g 标志——test 不带 lastIndex 副作用。 */
const EXT_HINT = new RegExp(`\\.(?:${KNOWN_EXTS.join('|')})\\b`, 'i');

const FILE_PATH_PATTERN = (() => {
    const extGroup = KNOWN_EXTS.join('|');
    // 匹配: ./path/file.ext、path/to/file.ext、/path/file.ext，以及
    // Windows 反斜杠形 src\path\file.ext、C:\path\file.ext（分隔符可混用
    // src\a/b.ts——LLM 输出常见混形，服务端 path.resolve 双分隔符同权）。
    // 「段+分隔符」至少一组必选——纯文件名（无分隔符）不匹配；
    // 盘符（C:）整段捕获，避免点击时只剩相对段导致服务端定位错层
    return new RegExp(
        `(?:[A-Za-z]:)?(?:\\.{0,2}[\\/\\\\])?(?:[\\w\\-.]+[\\/\\\\])+[\\w\\-.]+?\\.(${extGroup})\\b`,
        'gi'
    );
})();

// ---- <file> 标签解析 ----
// <file> 标签由 LLM 输出，前端解析为可点击的文件链接。
// <msg> 标签仅存在于 LLM 上下文（loadGroupHistory 格式化），前端无需解析。
//
// 占位符使用 __MD_X_<随机>_<序号> 格式，不含任何 HTML 特殊字符，
// 确保安全穿过 markdown-it 渲染管线。

interface ParsedTag {
  placeholder: string;
  replacement: string;
}

/** 每次渲染生成唯一占位符，不含任何 markdown 特殊字符 */
function makePlaceholder(index: number): string {
  const rnd = Math.random().toString(36).slice(2, 10);
  return `MDFT_${rnd}_${index}`;
}

/** 解析 <file path="...">name</file> 标签，替换为安全占位符 */
function parseFileTags(content: string): { text: string; tags: ParsedTag[] } {
  const tags: ParsedTag[] = [];
  const filePattern = /<file\s+path=(['"])(.*?)\1\s*>(.*?)<\/file>/gi;

  const text = content.replace(filePattern, (match, _quote, filePath, displayName) => {
    const escapedPath = filePath.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const escapedName = displayName.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const placeholder = makePlaceholder(tags.length);
    tags.push({
      placeholder,
      replacement: `<span class="file-tag" data-file-path="${escapedPath}" title="点击预览文件">${escapedName}</span>`,
    });
    return placeholder;
  });

  return { text, tags };
}

/** 在 markdown 渲染后还原占位符为 HTML */
function restoreTags(html: string, tags: ParsedTag[]): string {
  let result = html;
  for (const tag of tags) {
    result = result.split(tag.placeholder).join(tag.replacement);
  }
  return result;
}

/** HTML 属性值转义（路径可含 & " < >；与 parseFileTags 同款转义序列） */
function escapeAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * 在渲染后的 HTML 中检测并标记可点击的文件路径。
 * 使用占位符保护已有 HTML 标签，然后对纯文本进行路径替换。
 */
function linkifyFilePaths(html: string): string {

    // 廉价前哨：无任何已知扩展名特征的内容（长代码块/纯散文消息的常见

    // 形态）整体跳过下方四步正则（含两个大交替表）。

    if (!EXT_HINT.test(html)) return html;

    // Step 1: 保护已有的 HTML 标签（<a>, <code>, <pre>, <img> 等），替换为占位符
    // code 在列——行内代码是字面语义，内容不参与 Step 2 的路径检测；
    // 整段恰为路径的 code 由 Step 4 升级为可点击链接（单一效果）
    // 第三分支（未闭合标签到结尾，流式截断场景）的反向引用必须是 \3——
    // 此前误写 \1（该分支内未参与匹配 → 匹配空字符串的负向前瞻恒真，
    // 等效贪婪 .* 到结尾，长 HTML 上回溯接近 O(n²)）
    const protectedTags: string[] = [];
    const protectedHtml = html.replace(
        /<(a|pre|code|img|button|svg|path|rect|polyline|circle|line|span|div)[^>]*>.*?<\/\1>|<(a|pre|code|img|button|svg|path|rect|polyline|circle|line|span|div)[^>]*\/?>|<(a|pre|code|img|button|svg|path|rect|polyline|circle|line|span|div)[^>]*>(?:(?!<\/\3>).)*$/gs,
        (match) => {
            protectedTags.push(match);
            return `\x00PROTECTED_${protectedTags.length - 1}\x00`;
        }
    );

    // Step 2: 在受保护的 HTML 中查找文件路径
    const result = protectedHtml.replace(FILE_PATH_PATTERN, (match) => {
        // 跳过看起来像 URL 的
        if (/^https?:\/\//i.test(match)) return match;
        // 跳过太短或太长的路径
        if (match.length < 4 || match.length > 200) return match;
        return `<span class="file-path-link" data-file-path="${match}" title="点击预览此文件">${match}</span>`;
    });

    // Step 3: 还原受保护的 HTML 标签
    const restored = result.replace(/\x00PROTECTED_(\d+)\x00/g, (_, i) => {
        const idx = parseInt(i, 10);
        return protectedTags[idx] || '';
    });

    // Step 4: 行内代码升级——`<code>src/a/b.ts</code>` 整段恰好是文件路径时，
    // 把 code 本身升级为文件链接。LLM 按系统提示用行内代码引用产出路径，
    // 若不升级则灰底 code 芯片内嵌主色链接芯片（Step 2 曾因此对 code 内容
    // 误检测）= 同一路径双重渲染。升级后只保留可点击链接一种效果。
    // 仅升级「整段 code = 路径」；code 内混杂其他文字（如 `改了 a.ts`）保持
    // 字面语义——此类 code 里的路径本就不该被检出为链接
    return restored.replace(
        /<code>([^<]*)<\/code>/g,
        (match, body: string) => {
            const candidate = body.replace(/&amp;/g, '&');
            // g 标志 exec 带 lastIndex 副作用——手动推进一次拿全串匹配，
            // 并要求整段就是路径（m[0] === candidate），中英混排不升级
            const m = FILE_PATH_PATTERN.exec(candidate);
            FILE_PATH_PATTERN.lastIndex = 0;
            if (!m || m[0] !== candidate) return match;
            return `<code class="file-path-link" data-file-path="${escapeAttr(candidate)}" title="点击预览此文件">${body}</code>`;
        }
    );
}

/** hljs 主题样式装配（幂等）：不经 markdown 管线直接渲染 hljs 输出的消费方
 *  （DiffView 逐行高亮，cr-1832）在 setup 调一次——主题 <style> 原只随
 *  useMarkdown 惰性装配，纯 diff 面板可能从未走过 markdown 渲染 */
export function ensureHljsTheme(): void {
    wireThemeDom();
}

export function useMarkdown() {
    wireThemeDom(); // 惰性 DOM 装配（node 求值安全——见 wireThemeDom 注）
    const md = getMarkdownInstance();
    const mdPlain = getMarkdownPlainInstance();
    const mdTrusted = getMarkdownTrustedInstance();

    function render(content: string): string {



        void hljsLanguageVersion.value; // 响应式依赖：语言补齐后消费方自动重算

        void katexVersion.value;        // 同上：数学引擎就绪后重算

        if (!content) return '';
        const trimmed = content.trimEnd();
        if (!trimmed) return '';
        try {
            // 1. 预处理：解析 <file> 标签 → 占位符
            const { text: afterTags, tags: fileTags } = parseFileTags(trimmed);

            // 2. Markdown 渲染（首次遇公式懒装配 KaTeX：本次回落原文，
            //    引擎就绪后 katexVersion 递增 → 消费方重渲染补齐公式）
            if (MATH_HINT.test(afterTags)) void ensureKatex();
            const rendered = md.render(afterTags).trimEnd();

            // 3. 后处理：还原占位符 → HTML + 正则兜底文件路径
            const withTags = restoreTags(rendered, fileTags);
            return linkifyFilePaths(withTags);
        } catch (error) {
            logger.error('Markdown 渲染失败:', error);
            return md.utils.escapeHtml(content);
        }
    }

    /** 轻量渲染（不含 KaTeX 数学公式），用于思考内容等性能敏感场景 */
    function renderPlain(content: string): string {

        void hljsLanguageVersion.value; // 响应式依赖：语言补齐后消费方自动重算

        if (!content) return '';
        const trimmed = content.trimEnd();
        if (!trimmed) return '';
        try {
            // 1. 预处理：解析 <file> 标签 → 占位符
            const { text: afterTags, tags: fileTags } = parseFileTags(trimmed);

            // 2. Markdown 渲染
            const rendered = mdPlain.render(afterTags).trimEnd();

            // 3. 后处理：还原占位符 → HTML + 正则兜底文件路径
            const withTags = restoreTags(rendered, fileTags);
            return linkifyFilePaths(withTags);
        } catch (error) {
            logger.error('Markdown 渲染失败:', error);
            return mdPlain.utils.escapeHtml(content);
        }
    }

    /** 受信渲染（raw HTML 放行）——文件预览 Markdown 视图专用；输出须
     *  渲染进沙箱 iframe（不进应用 DOM——不可信文件内容） */
    function renderTrusted(content: string): string {
        if (!content) return '';
        const trimmed = content.trimEnd();
        if (!trimmed) return '';
        try {
            const { text: afterTags, tags: fileTags } = parseFileTags(trimmed);
            const rendered = mdTrusted.render(afterTags).trimEnd();
            const withTags = restoreTags(rendered, fileTags);
            return linkifyFilePaths(withTags);
        } catch (error) {
            logger.error('Markdown 渲染失败:', error);
            return mdTrusted.utils.escapeHtml(content);
        }
    }

    return { render, renderPlain, renderTrusted };
}
