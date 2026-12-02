// ============================================================
// composer-float-menus.test.ts —— composer 下拉/提及弹层脱离栈层契约（cr-1539）
// 根因：ChatInput 五处工具栏菜单与 @ 提及弹层原是 absolute 形态，锚在 .ui-dd /
// .chat-input 内——stacking context 被锁死在 .composer-stack（z-index:10），菜单
// 自写的 z-index 60..300 只在栈内比序；消息区滚离底部后「回到底部」按钮（z-50）
// 等任何定位元素都压在它上面，栈的 overflow 祖先链又把越界部分裁掉。
// 修复 = Teleport body + fixed 视口锚定（Select cr-175/184 同款），z 经 kit
// float.ts hostZIndex（宿主层 + 1）。本测试锁死源码契约（纯源码对拍：布局量
// 不到，断了就是肉眼才发现的回归）。
// ============================================================
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const input = readFileSync(join(here, '../client/ChatInput.vue'), 'utf8');
const mention = readFileSync(join(here, '../client/InputMention.vue'), 'utf8');

describe('会话头层级（cr-1541）', () => {
  const header = readFileSync(join(here, '../client/header/ConversationHeader.vue'), 'utf8');

  it('.chat-header 显式 position:relative——z-index:100 不再依赖 flex item 特例', () => {
    const rule = header.match(/\.chat-header\s*\{[^}]*\}/)?.[0] ?? '';
    expect(rule).toMatch(/position:\s*relative/);
    expect(rule).toMatch(/z-index:\s*100/);
  });
});

describe('composer 下拉/提及弹层脱离栈层（cr-1539）', () => {
  it('五处菜单全部 Teleport 到 body（不再有栈内 absolute 残留）', () => {
    // 五处菜单根：fresh ws / fresh agent / model / toolMode / experimental
    expect(input.match(/class="ui-dd-menu composer-menu"/g)?.length).toBe(5);
    expect(input.match(/<Teleport to="body">/g)?.length).toBe(6); // 5 菜单 + 1 提及
    expect(input).not.toMatch(/class="ui-dd-menu up"/);
  });

  it('菜单 z 经 hostZIndex（宿主层 + 1），不是常量', () => {
    expect(input).toContain("hostZIndex } from '@agentchat/webui-kit'");
    expect(input).toMatch(/z: hostZIndex\(/);
    expect(input).not.toMatch(/zIndex: String\(\d+\)/);
  });

  it('菜单定位由 open 态触发按钮 rect 决定，两向显式写 top/bottom（防与 kit 配方过约束）', () => {
    expect(input).toContain(".select-btn.open");
    expect(input).toMatch(/top: p\.y \+ 'px', bottom: 'auto'/);
    expect(input).toMatch(/top: 'auto', bottom: \(window\.innerHeight - p\.y\) \+ 'px'/);
  });

  it('composer 区菜单恒向上弹（仅上方 <160px 且下方更宽裕才翻下）', () => {
    expect(input).toMatch(/const down = above < 160 && below > above;/);
  });

  it('触发器查询覆盖多根 fragment（fresh 顶行与输入卡是兄弟）', () => {
    expect(input).toContain('ref="freshRowEl"');
    expect(input).toMatch(/freshRowEl\.value\?\.querySelector<HTMLElement>\('\.select-btn\.open'\)/);
  });

  it('显示期滚动/resize 跟随重定位（rAF 单帧合并），触发器离场即关层', () => {
    expect(input).toContain("window.addEventListener('scroll', onMenuViewportChange, true)");
    expect(input).toContain('requestAnimationFrame(');
    expect(input).toMatch(/if \(!tr \|\| \(tr\.width === 0 && tr\.height === 0\)\) \{ closeMenus\(\); return; \}/);
  });

  it('宽度规则不依赖 .chat-input 祖先选择器（teleport 后失效）', () => {
    expect(input).toContain('.composer-menu.ui-dd-menu { min-width: 260px; }');
    expect(input).not.toMatch(/\.chat-input \.ui-dd-menu/);
  });

  it('@ 提及弹层：宿主 Teleport + 以输入卡为锚的 fixed 定位，InputMention 不再自定位', () => {
    expect(input).toContain(':style="mentionStyle"');
    expect(input).toMatch(/anchorY: down \? cr\.bottom : cr\.top/);
    expect(input).toMatch(/top: 'auto', bottom: \(window\.innerHeight - p\.anchorY \+ 8\) \+ 'px'/);
    const rule = mention.match(/\.im-pop\s*\{[^}]*\}/)?.[0] ?? '';
    expect(rule).not.toContain('position: absolute');
    expect(rule).not.toMatch(/^\s*bottom:/m);
  });
});
