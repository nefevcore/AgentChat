// ============================================================
// slot-arbiter.test.ts —— 宿主内跨壳连接名额仲裁（cr-2009）
//   · 额度内即准（各得 leaseId）；超额排队，释放即按 FIFO 放行队首
//   · cancel：排队者 resolve null 且不占后续名额；不在队的 waiterId no-op
//   · setLimit：调大 / 解除（undefined）即放行；调小不回收已发名额
//   · dropPeer：回收该 peer 的在途名额 + 撤销其排队 → 他人放行；他 peer 的名额不动
//   · 陈旧 / 重复 release no-op；acquire 携带的 max 刷新额度（先放行既有排队者再判本请求）
// ============================================================
import { describe, it, expect } from 'vitest';
import { SlotArbiter } from '../src/slot-arbiter.ts';

const tick = () => new Promise<void>((r) => setTimeout(r, 0));

describe('SlotArbiter（cr-2009）', () => {
  it('额度 2：前两个即准；第三个排队，释放任一即放行队首（FIFO）', async () => {
    const a = new SlotArbiter<string>();
    const l1 = await a.acquire('glm', 2, 'shell-a', 'w1');
    const l2 = await a.acquire('glm', 2, 'shell-b', 'w2');
    expect(l1).toMatch(/^slot-/);
    expect(l2).toMatch(/^slot-/);
    expect(l1).not.toBe(l2);
    const order: string[] = [];
    const p3 = a.acquire('glm', 2, 'shell-a', 'w3').then((v) => { order.push('w3'); return v; });
    const p4 = a.acquire('glm', 2, 'shell-c', 'w4').then((v) => { order.push('w4'); return v; });
    await tick();
    expect(order).toEqual([]); // 两者都排队
    a.release(l2!);
    expect(await p3).toMatch(/^slot-/); // 队首 w3 先得
    expect(order).toEqual(['w3']);
    a.release(l1!);
    expect(await p4).toMatch(/^slot-/);
    expect(order).toEqual(['w3', 'w4']);
  });

  it('cancel：排队者 resolve null、不再占名额；不在队的 waiterId no-op；释放后名额给下一个', async () => {
    const a = new SlotArbiter<string>();
    const l1 = await a.acquire('ds', 1, 'shell-a', 'w1');
    const p2 = a.acquire('ds', 1, 'shell-a', 'w2');
    await tick();
    a.cancel('nope'); // 不在队：no-op
    a.cancel('w2');
    expect(await p2).toBeNull();
    const p3 = a.acquire('ds', 1, 'shell-b', 'w3');
    a.release(l1!);
    expect(await p3).toMatch(/^slot-/); // w2 已出队，名额直接给 w3
  });

  it('setLimit：调大即放行排队者；解除（undefined）全放；调小不回收已发名额', async () => {
    const a = new SlotArbiter<string>();
    const l1 = await a.acquire('glm', 1, 'a', 'w1');
    const p2 = a.acquire('glm', 1, 'b', 'w2');
    const p3 = a.acquire('glm', 1, 'c', 'w3');
    await tick();
    a.setLimit('glm', 2);
    expect(await p2).toMatch(/^slot-/); // 2 个在途
    let done = false;
    void p3.then(() => { done = true; });
    await tick();
    expect(done).toBe(false); // 第三个仍等
    a.setLimit('glm', 1); // 调小：已发的两个不回收，只是不再放行
    await tick();
    expect(done).toBe(false);
    a.setLimit('glm', undefined); // 解除 = 全放
    expect(await p3).toMatch(/^slot-/);
    a.release(l1!);
  });

  it('dropPeer：回收该 peer 的在途名额 + 撤销其排队（null）→ 他人放行；他 peer 的名额不动', async () => {
    const a = new SlotArbiter<string>();
    const la = await a.acquire('glm', 2, 'shell-a', 'a1');
    const lb = await a.acquire('glm', 2, 'shell-b', 'b1');
    const pa2 = a.acquire('glm', 2, 'shell-a', 'a2'); // a 排队
    const pc = a.acquire('glm', 2, 'shell-c', 'c1').then((v) => v);
    await tick();
    a.dropPeer('shell-a'); // a 的在途回收（在途 2→1）、a 的排队撤销
    expect(await pa2).toBeNull();
    expect(await pc).toMatch(/^slot-/); // 空出的名额给 c
    a.release(lb!); // b 的名额仍在账：正常释放
    a.release(la!); // a 的名额已随 peer 回收：no-op
    const pd = a.acquire('glm', 2, 'shell-d', 'd1');
    expect(await pd).toMatch(/^slot-/);
  });

  it('陈旧 / 重复 release no-op；acquire 携带的 max 刷新额度——先放行既有排队者再判本请求；非法 max 不改额度；不同连接各自计', async () => {
    const a = new SlotArbiter<string>();
    a.release('slot-stale'); // 宿主换代后的陈旧名额
    const l1 = await a.acquire('glm', 1, 'a', 'w1');
    a.release(l1!);
    a.release(l1!); // 重复：no-op（在途不为负）
    const p2 = a.acquire('glm', 1, 'b', 'w2');
    const p3 = a.acquire('glm', 1, 'c', 'w3');
    await tick();
    const p4 = a.acquire('glm', 3, 'd', 'w4'); // 携带新额度 3：先放行 w2 / w3，再判自己
    expect(await p2).toMatch(/^slot-/);
    expect(await p3).toMatch(/^slot-/);
    expect(await p4).toMatch(/^slot-/);
    const p5 = a.acquire('glm', 0, 'e', 'w5'); // 非法 max：不改额度（在途已满 3）→ 排队
    let w5 = false;
    void p5.then(() => { w5 = true; });
    await tick();
    expect(w5).toBe(false);
    const other = await a.acquire('other', 1, 'a', 'o1');
    expect(other).toMatch(/^slot-/); // 另一条连接独立计数
  });
});
