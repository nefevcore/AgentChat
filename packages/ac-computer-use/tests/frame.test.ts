// ============================================================
// ac-computer-use：坐标系单源行为锁（cr-2143）——感知 / 退化两种 frame 下
// image ↔ input ↔ physical 换算与往返一致性
// ============================================================
import { describe, it, expect } from 'vitest';
import {
  makeFrame, isDegraded, imageToInput, inputToImage, imageToPhysical, physicalToImageRect, centerOf,
} from '../src/frame.ts';

const PHYS = { width: 2560, height: 1440 };
const IMAGE = { width: 1600, height: 900 };
const VIRTUAL = { width: 1707, height: 960 };

describe('makeFrame', () => {
  it('crop = input 尺寸；image 缺省 = input；感知模式不退化', () => {
    const f = makeFrame({ physical: PHYS, input: PHYS });
    expect(f).toEqual({ physical: PHYS, input: PHYS, crop: { x: 0, y: 0, w: 2560, h: 1440 }, image: PHYS });
    expect(isDegraded(f)).toBe(false);
  });
  it('非感知：input 虚拟化 → degraded，crop = 虚拟尺寸（= 截图实际覆盖的物理区域）', () => {
    const f = makeFrame({ physical: PHYS, input: VIRTUAL, image: IMAGE });
    expect(isDegraded(f)).toBe(true);
    expect(f.crop).toEqual({ x: 0, y: 0, w: 1707, h: 960 });
  });
});

describe('感知模式（input = physical，截图 = 全屏缩放）', () => {
  const f = makeFrame({ physical: PHYS, input: PHYS, image: IMAGE });
  it('image → input 按 crop 比例', () => {
    expect(imageToInput({ x: 0, y: 0 }, f)).toEqual({ x: 0, y: 0 });
    expect(imageToInput({ x: 800, y: 450 }, f)).toEqual({ x: 1280, y: 720 });
    expect(imageToInput({ x: 1599, y: 899 }, f)).toEqual({ x: 2558, y: 1438 });
  });
  it('input ↔ image 往返一致（误差 ≤ 1 像素）', () => {
    const back = inputToImage(imageToInput({ x: 1234, y: 567 }, f), f);
    expect(Math.abs(back.x - 1234)).toBeLessThanOrEqual(1);
    expect(Math.abs(back.y - 567)).toBeLessThanOrEqual(1);
  });
  it('UIA 物理矩形 → 截图矩形（按轴比例，不裁剪）；中心点', () => {
    expect(physicalToImageRect({ x: 0, y: 0, w: 2560, h: 1440 }, f)).toEqual({ x: 0, y: 0, w: 1600, h: 900 });
    expect(physicalToImageRect({ x: 1280, y: 720, w: 256, h: 144 }, f)).toEqual({ x: 800, y: 450, w: 160, h: 90 });
    expect(physicalToImageRect(null, f)).toBeNull();
    expect(centerOf({ x: 800, y: 450, w: 160, h: 90 })).toEqual({ x: 880, y: 495 });
  });
});

describe('退化模式（非 DPI 感知：截图 = 左上角 1:1 裁切，输入坐标虚拟化）', () => {
  const f = makeFrame({ physical: PHYS, input: VIRTUAL, image: IMAGE });
  it('image → physical：落在 crop 内（1707×960 物理像素）', () => {
    expect(imageToPhysical({ x: 800, y: 450 }, f)).toEqual({ x: 853.5, y: 480 });
  });
  it('image → input：先到物理再按虚拟化比例——模型点到的位置就是光标落点（不再偏 1.5×）', () => {
    // 物理 (853.5, 480) → 虚拟化 ÷1.5 → (569, 320)
    expect(imageToInput({ x: 800, y: 450 }, f)).toEqual({ x: 569, y: 320 });
    // 裁切区右下角 → 物理 (1706, 959) → 虚拟化 ÷1.5 → (1138, 639)
    expect(imageToInput({ x: 1599, y: 899 }, f)).toEqual({ x: 1138, y: 639 });
  });
  it('UIA 矩形按 crop 比例折算；crop 外的矩形折出画面外（留给模型判断）', () => {
    expect(physicalToImageRect({ x: 1707, y: 960, w: 853, h: 480 }, f)).toEqual({ x: 1600, y: 900, w: 800, h: 450 });
  });
  it('input ↔ image 往返一致', () => {
    expect(inputToImage({ x: 569, y: 320 }, f)).toEqual({ x: 800, y: 450 });
  });
});
