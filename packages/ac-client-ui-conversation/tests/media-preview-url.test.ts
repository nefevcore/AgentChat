// ============================================================
// media.ts previewUrlPath：filePreviewUrl 逆运算——正文图片点击开预览
// 面板的前提（renderer 重写的 raw 直链能解回文件路径）。
// ============================================================
import { describe, it, expect } from 'vitest';
import { filePreviewUrl, previewUrlPath } from '../client/media.ts';

describe('previewUrlPath（raw 直链 → 文件路径）', () => {
  it('往返：filePreviewUrl 构造 → 解析回原路径（含空格 / 中文 / 读面上下文）', () => {
    const p = 'workspace/home/screenshots/入向 判定.png';
    const url = filePreviewUrl(p, { agentId: '__creator__', conversationId: 'c-1' });
    expect(previewUrlPath(url)).toBe(p);
  });

  it('绝对形（LLM 直输出的 http://host/api/workspace/raw?…）同样解出', () => {
    expect(previewUrlPath('http://127.0.0.1:3830/api/workspace/raw?path=files%2Fa.jpg')).toBe('files/a.jpg');
  });

  it('path 自身含 ? / &（已编码）不被截断', () => {
    const p = 'dir/a?b&c.png';
    expect(previewUrlPath(filePreviewUrl(p))).toBe(p);
  });

  it('非 raw 直链 / 无 path → null（外站图、data:、裸端点）', () => {
    expect(previewUrlPath('https://cdn.example.com/a.png')).toBeNull();
    expect(previewUrlPath('data:image/png;base64,zz')).toBeNull();
    expect(previewUrlPath('blob:https://x/uuid')).toBeNull();
    expect(previewUrlPath('/api/workspace/raw')).toBeNull();
    expect(previewUrlPath('/api/workspace/raw?agentId=a')).toBeNull();
    expect(previewUrlPath('')).toBeNull();
  });
});
