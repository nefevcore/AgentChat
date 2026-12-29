// ============================================================
// client/face.ts —— 端「面」判定单源（cr-2201；机制见 webui-v3 §4.3.3「按端选面」）
//
// face = 渲染端装配形态：mobile（手机壳 / 显式指定）/ desktop。两类消费：
//   · 壳侧按面裁 wire 行（apps/ui/client/mobile-face.ts——行包不取、不装）；
//   · 降级行面感知：已装载的行按 mobileFace 决定注册哪些席位贡献（桌面管理面
//     的设置节 / 富视图等），与窄屏媒体查询正交——桌面窄窗只是窄，不是手机。
// 判定优先级：URL ?face=（调试覆盖）> localStorage 覆盖（「更多」里的面开关写入）
// > 壳桥在场（window.AgentChatShell——Android addJavascriptInterface）> desktop。
// 面在启动期定值（行装配前）；面开关 = 写覆盖 + 整页重载，不做热切换。
// ============================================================
import { computed, ref } from 'vue';

export type Face = 'mobile' | 'desktop';

/** localStorage 覆盖键（「更多」面开关写入；同源桌面 / 手机共享——按端覆盖请用 ?face=） */
export const FACE_STORAGE_KEY = 'agentchat.face';

export interface FaceWindow {
  /** 缺席容忍：单测常以最小桩顶替 window（无 location）——按无查询串处理 */
  location?: { search?: string };
  localStorage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
  AgentChatShell?: unknown;
}

/** 面判定（纯函数——测试传伪 window；缺省真 window；window 为最小桩时不抛） */
export function detectFace(win: FaceWindow = window as never): Face {
  const forced = new URLSearchParams(win.location?.search ?? '').get('face');
  if (forced === 'mobile' || forced === 'desktop') return forced;
  const stored = readFaceOverride(win.localStorage);
  if (stored !== null) return stored;
  const shell = win.AgentChatShell as { post?: unknown } | undefined;
  return typeof shell?.post === 'function' ? 'mobile' : 'desktop';
}

function readFaceOverride(ls: FaceWindow['localStorage']): Face | null {
  try {
    const v = ls?.getItem(FACE_STORAGE_KEY) ?? null;
    return v === 'mobile' || v === 'desktop' ? v : null;
  } catch {
    return null; // 隐私模式 / 禁用存储：视为无覆盖
  }
}

/** 写面覆盖（null = 清除，回到自动判定） */
export function persistFaceOverride(ls: FaceWindow['localStorage'], face: Face | null): void {
  try {
    if (face === null) ls?.removeItem(FACE_STORAGE_KEY);
    else ls?.setItem(FACE_STORAGE_KEY, face);
  } catch {
    /* 写不进 = 开关无效，下次仍是自动判定 */
  }
}

/** 面响应式单源（模块级单实例；启动期定值——面开关走重载，不热切） */
export const faceRef = ref<Face>(typeof window === 'undefined' ? 'desktop' : detectFace());
/** 移动面判定（行内面感知入口：降级行据此跳过桌面管理面的席位贡献） */
export const mobileFace = computed(() => faceRef.value === 'mobile');

/** 面开关（「更多」Sheet 消费）：写覆盖 + 整页重载（行集 / 席位贡献随面重装配） */
export function switchFace(target: Face): void {
  persistFaceOverride(typeof window === 'undefined' ? undefined : window.localStorage, target);
  if (typeof window !== 'undefined') window.location.reload();
}
