// cr-1456 强杀实验共用装配（真实 InboundService + fake 适配器/邮局）
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Context } from '@agentchat/cordis';
import { ConfigService } from 'ac-config';
import { writeAgentConfig } from 'ac-agents-core';
import { InboundService } from '../../src/service.ts';

const REPO = path.resolve('.');

export async function boot(root) {
  fs.mkdirSync(root, { recursive: true });
  fs.copyFileSync(path.join(REPO, 'apps/catalog/row-catalog.json'), path.join(root, 'row-catalog.json'));
  writeAgentConfig(root, { id: 'admin', model: 'mock', rows: { include: ['host-face-client'] } });
  const adapter = {
    id: 'fake',
    onMessage: null,
    async start(opts) { this.onMessage = opts.onMessage; },
    stop() {},
    async send() { return { ok: true }; },
  };
  const dispatched = [];
  const po = { async dispatch(env) { dispatched.push(env); return { ok: true }; } };
  const ctx = new Context();
  const f1 = ctx.plugin(class extends ConfigService { constructor(c) { super(c, { root }); } });
  const f2 = ctx.plugin(class extends InboundService {
    constructor(c) {
      super(c, { dataRoot: root, postOffice: po, adapterFactories: { fake: () => adapter },
        desk: { async handle() { return { ok: true }; } },
      });
    }
  });
  await Promise.all([f1, f2]);
  const svc = ctx.get('inbound');
  ctx.get('config').set('inbound', {
    channels: [{
      id: 'qq', adapter: 'fake', receptionAgentId: 'admin', allowFrom: ['u1'],
      receptionTimeoutMs: 60_000, mergeWindowMs: 1200, mergeMax: 5,
      route: { allowedTargets: '*', templates: {} },
    }],
  });
  await new Promise((r) => setTimeout(r, 80));
  return { ctx, svc, adapter, dispatched };
}

export const MSG = (id, text) => ({ channel: 'qq', from: { id: 'u1', name: '小明' }, text, msgId: id, at: Date.now() });
