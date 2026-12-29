// ============================================================
// config-face.ts —— 全局配置面词汇（契约抄主线 ac-web-api 的
// config 段：白名单键 + 掩码 sanitize + 池凭据侧信道）
//
// 三件事，两条落盘单源：
//   ① 可写键白名单 + 掩码保留（点路径首段命中即放行；等于掩码的字段绝不回写盘
//      ——写面 preserveMasked 原位换回现值，掩码 = 该字段不动）；
//   ② 池条目 api_key 侧信道：真实 key 写 credentials/（config.json 永不
//      落 key）——掩码 = 不动 / '' = 删（locked 密文保留）/ 新值 = 存；
//      凭据条目名由 credentialKey 单源铸造（__GLOBAL___POOL:<NAME>_API_KEY
//      ——与壳侧读取面同源词汇）；
//   ③ 读面回填池掩码（'' = 未设置）——前端据此显示「已设置」。
//
// 配置本体落盘归 owning service（宿主 config 行 = ctx.config——本模块只
// 拿窄接口 ConfigFace）；凭据落盘归 ac-credentials-core。
// ============================================================
import {
  credentialKey,
  credentialState,
  deriveKey,
  machineMaterial,
  readCredential,
  removeCredential,
  writeCredential,
  GLOBAL_AGENT_ID,
  type CredentialState,
} from 'ac-credentials-core';

/** 可写域集合：事实源 = 各能力包 package.json 的 ac.configDomains
 *  （读面在哪，写面就归谁注册），gen 聚合进 row-catalog.json 顶层
 *  configDomains，消费面经 readCatalog 取全集。
 *  缺席回退 = 空集（fail-closed：未注册即不可写）。 */
export type ConfigDomains = ReadonlySet<string>;

/** 掩码值（与主线 API_KEY_MASK 同款：回传即「已设置」，回写则不动） */
export const API_KEY_MASK = '••••••••';

/**
 * 池域 → 凭据 provider 前缀。credentialKey 全程大写铸造：
 * 'POOL:' + deepseek → __GLOBAL___POOL:DEEPSEEK_API_KEY（盘上既有词汇，
 * 与 ctx.credentials.setGlobal('pool:deepseek') 同形）。
 */
export const POOL_CRED_PREFIX: Record<string, string> = {
  llmProviders: 'POOL:',
  searchProviders: 'SEARCHPOOL:',
};

/** 池域 → 凭据 provider 名（'llm' 域 = pool: 前缀，主线 llm/pool-credential 方言） */
export function poolProviderKey(domain: 'llm' | 'search', name: string): string {
  return (domain === 'search' ? POOL_CRED_PREFIX.searchProviders : POOL_CRED_PREFIX.llmProviders) + name;
}

/** locked 密文删除被拒的回传文案（守卫——前端 toast） */
export function lockedCredentialWarning(name: string): string {
  return '连接 "' + name + '" 存有本机无法解密的密钥，已保留（换回原机名可恢复，或填入新 Key 覆盖）';
}

/** 配置本体写口窄接口（ctx.config 的结构子集——宿主 config 行提供） */
export interface ConfigFace {
  all(): Record<string, unknown>;
  set(key: string, value: unknown): void;
  delete(key: string): void;
}

/** 池凭据写读面（config.json 之外的侧信道） */
export interface PoolCredentialFace {
  get(provider: string): string;
  state(provider: string): CredentialState;
  set(provider: string, value: string): void;
}

/**
 * 池凭据面实现：credentialKey 单源 + 机器绑定密钥（PBKDF2 600k——首次
 * 使用才派生，进程内一次；缓存归本实例）。
 */
export function createPoolCredentials(dataRoot: string): PoolCredentialFace {
  let key: Buffer | null = null;
  const encKey = (): Buffer => (key ??= deriveKey(machineMaterial()));
  const nameOf = (provider: string): string => credentialKey(GLOBAL_AGENT_ID, provider);
  return {
    get(provider) {
      return readCredential(dataRoot, encKey(), nameOf(provider)) ?? '';
    },
    state(provider) {
      return credentialState(dataRoot, encKey(), nameOf(provider));
    },
    set(provider, value) {
      const name = nameOf(provider);
      if (value === '') removeCredential(dataRoot, name);
      else writeCredential(dataRoot, encKey(), name, value);
    },
  };
}

/** 白名单校验：点路径首段须在可写域集合内（未知键 fail-closed——
 * 域集合 = 注册聚合产物，缺席 = 空集全拒） */
export function assertConfigKey(domains: ConfigDomains, key: string): void {
  const first = key.split('.')[0];
  if (!first || !domains.has(first)) {
    throw new Error('config 键 "' + key + '" 不在可写域集合（' + [...domains].join('/') + '）');
  }
}

/**
 * 读面深度脱敏：以 api_key / apiKey / token / secret / password 结尾的字符串字段一律
 * 打码（后缀匹配——inbound.channels[].credentials.clientSecret 这类驼峰凭据键此前漏网，
 * 整段 channels 经 config/get 原样进浏览器，cr-2168）。写面 preserveMasked 原位换回现值。
 */
export function maskSecrets(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(maskSecrets);
  if (value === null || typeof value !== 'object') return value;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (/(api_?key|token|secret|password)$/i.test(k) && typeof v === 'string' && v !== '') { out[k] = API_KEY_MASK; continue; }
    out[k] = maskSecrets(v);
  }
  return out;
}

const isEntry = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * 掩码保留合并：incoming 深处的掩码值（读面 maskSecrets 打码的凭据——面板看不到
 * 真值、只能原样回传）原位换成 current 同路径的现值；现值也缺 = 无可保留，不落键
 * （掩码字面量绝不写盘）。「掩码 = 不动」对非池域的嵌套对象同样成立：整值写回若
 * 按剥除处理，inbound.channels[].token 这类第三方适配器自定义凭据键会在一次保存
 * 里静默丢失（cr-2168）。池条目 api_key 不经此处——extractPoolCredentials 已先消费。
 *
 * 数组元素按身份配对：带 id / name 的元素在 current 全数组里找同身份者（删改重排
 * 后同下标已是别的对象——按下标配对会把 A 的密钥串给 B）；无身份键才退回同下标。
 */
export function preserveMasked(current: unknown, incoming: unknown): unknown {
  if (incoming === API_KEY_MASK) return current;
  if (Array.isArray(incoming)) {
    const curList: unknown[] = Array.isArray(current) ? current : [];
    const identityOf = (v: unknown): string | undefined => {
      if (!isEntry(v)) return undefined;
      const id = v.id ?? v.name;
      return typeof id === 'string' ? id : undefined;
    };
    return incoming.map((v, i) => {
      const id = identityOf(v);
      const cur = id === undefined ? curList[i] : curList.find((c) => identityOf(c) === id);
      return preserveMasked(cur, v) ?? null;
    });
  }
  if (!isEntry(incoming)) return incoming;
  const cur: Record<string, unknown> = isEntry(current) ? current : {};
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(incoming)) {
    const merged = preserveMasked(cur[k], v);
    if (merged !== undefined) out[k] = merged;
  }
  return out;
}

/**
 * 提取池条目 api_key 进凭据库并从返回值剥离（返回同形状值，可直接进
 * config.set）。current = 写前全量配置快照（改名迁移的旧名来源）。
 *
 * 改名迁移：条目以掩码回传（= 保持凭据不变）但该名下无凭据、
 * 且池中消失的旧名有凭据 → 搬迁旧名 → 新名。匹配规则 = 同字段同值（连接
 * 指纹）；指纹失配但消失的有凭据旧名唯一时同样迁移（单条目编辑弹窗一次
 * 只改一个名）；其余不迁移（fail-safe——删除条目走 llm/pool-credential
 * 显式清理，不在此隐删）。
 */
export function extractPoolCredentials(
  current: Record<string, unknown>,
  creds: PoolCredentialFace,
  key: string,
  value: unknown,
  warnings: string[] = [],
): unknown {
  const prefix = POOL_CRED_PREFIX[key];
  if (!prefix || !isEntry(value)) return value;
  // 消失的旧名候选（有凭据者）——掩码条目无凭据时用于改名迁移匹配
  const dropped: Array<[string, Record<string, unknown>]> = [];
  const oldPool = current[key];
  if (isEntry(oldPool)) {
    const nextNames = new Set(Object.entries(value).filter(([, e]) => isEntry(e)).map(([n]) => n));
    for (const [name, entry] of Object.entries(oldPool)) {
      if (!nextNames.has(name) && !name.startsWith('$') && isEntry(entry) && creds.get(prefix + name) !== '') {
        dropped.push([name, entry]);
      }
    }
  }
  const out: Record<string, unknown> = {};
  for (const [name, entry] of Object.entries(value)) {
    if (!isEntry(entry) || name.startsWith('$')) {
      out[name] = entry;
      continue;
    }
    const e = { ...entry };
    const apiKey = e.api_key;
    const provider = prefix + name;
    if (typeof apiKey === 'string' && apiKey !== API_KEY_MASK && apiKey !== '') {
      creds.set(provider, apiKey); // 新值 = 存
    } else if (apiKey === '' && creds.state(provider) === 'locked') {
      // 空串删除指令命中 locked 密文（换机后掩码回填 '' 的误删路径）——
      // 密文在盘可恢复，保留不删：填新值保存即可覆盖自愈
      warnings.push(lockedCredentialWarning(name));
    } else if (typeof apiKey === 'string' && apiKey !== API_KEY_MASK) {
      creds.set(provider, ''); // 空串 = 删（locked 已在上面拦截）
    } else if (apiKey === API_KEY_MASK && creds.get(provider) === '') {
      // 掩码但凭据缺席 → 改名候选（同连接指纹优先；失配时消失旧名唯一才迁）
      const byFingerprint = dropped.find(
        ([, old]) => JSON.stringify({ ...old, api_key: undefined }) === JSON.stringify({ ...e, api_key: undefined }),
      );
      const oldName = byFingerprint?.[0] ?? (dropped.length === 1 ? dropped[0][0] : undefined);
      if (oldName !== undefined) {
        creds.set(provider, creds.get(prefix + oldName));
        creds.set(prefix + oldName, '');
      }
    }
    delete e.api_key;
    out[name] = e;
  }
  return out;
}

/** 读面回填池条目 api_key 掩码（'' = 未设置）——就地变异传入的全量快照 */
export function backfillPoolMasks(creds: PoolCredentialFace, config: Record<string, unknown>): void {
  for (const [key, prefix] of Object.entries(POOL_CRED_PREFIX)) {
    const pool = config[key];
    if (!isEntry(pool)) continue;
    for (const [name, entry] of Object.entries(pool)) {
      if (!isEntry(entry)) continue;
      entry.api_key = creds.get(prefix + name) === '' ? '' : API_KEY_MASK;
    }
  }
}

/**
 * config/set 单键写面：白名单 → 池凭据侧信道 → 掩码 sanitize → 落盘
 * （config.json）。返回 warnings（locked 守卫——前端 toast）。
 */
export function writeConfigKey(
  face: ConfigFace,
  creds: PoolCredentialFace,
  domains: ConfigDomains,
  key: string,
  value: unknown,
): string[] {
  assertConfigKey(domains, key);
  if (value === undefined) throw new Error('参数 value 缺失');
  const warnings: string[] = [];
  const current = face.all();
  face.set(key, preserveMasked(pathOf(current, key), extractPoolCredentials(current, creds, key, value, warnings)));
  return warnings;
}

/** 点路径取值（中途非对象 → undefined；与 ConfigService.get 点路径同语义——单键写的现值按同一路径取） */
function pathOf(root: unknown, key: string): unknown {
  let cur: unknown = root;
  for (const part of key.split('.')) {
    if (!isEntry(cur)) return undefined;
    cur = cur[part];
  }
  return cur;
}

/**
 * 删键后清理由此变空的祖先对象——路径建对象的逆操作：config/set 写深键时
 * 中途建 {}（ConfigService.set），删叶后不留空壳。空壳不是无害噪音：
 * 「已启用单元」类读面按 settings 下键集判定（Object.keys(config.settings)），
 * 空单元对象会被当成在场（面板「恢复缺省」会留下
 * settings.fileSnapshots = {}）。顶层域本身不删（域是在册可写域）；
 * 祖先仍有兄弟键即停。
 */
function pruneEmptyAncestors(face: ConfigFace, key: string): void {
  const parts = key.split('.');
  while (parts.length > 2) {
    parts.pop();
    let cur: unknown = face.all();
    for (const p of parts) {
      cur = cur !== null && typeof cur === 'object' ? (cur as Record<string, unknown>)[p] : undefined;
    }
    if (cur === null || typeof cur !== 'object' || Array.isArray(cur) || Object.keys(cur).length > 0) return;
    face.delete(parts.join('.'));
  }
}

/** config/delete 单键写面（白名单同源；非池域键无凭据动作；空祖先随删清理） */
export function removeConfigKey(face: ConfigFace, domains: ConfigDomains, key: string): void {
  assertConfigKey(domains, key);
  face.delete(key);
  pruneEmptyAncestors(face, key);
}

/**
 * config/save 全量写面：白名单域内 replace 语义——payload 有的键覆盖写入、
 * payload 缺的键删除；白名单外键一律不动（app 内部键归各域服务所有）。
 * 池域条目 api_key 先经侧信道（掩码 = 不动 / '' = 删 / 新值 = 存），
 * config.json 永不落 key。
 */
export function saveConfigDomains(face: ConfigFace, creds: PoolCredentialFace, domains: ConfigDomains, next: unknown): string[] {
  if (!isEntry(next)) throw new Error('参数 config 须为对象');
  // 掩码字段经 preserveMasked 原位换回现值（= 保持不变）；池条目 api_key 的掩码
  // 在 extractPoolCredentials 里消费——不动凭据库
  const payload = next as Record<string, unknown>;
  const current = face.all();
  const warnings: string[] = [];
  for (const key of [...domains].sort()) {
    if (key in payload) {
      face.set(key, preserveMasked(current[key], extractPoolCredentials(current, creds, key, payload[key], warnings)));
    } else if (key in current) {
      face.delete(key);
    }
  }
  return warnings;
}

/**
 * config/merge patch 写面：
 * 只写 payload 在场的白名单域，**未涉及的域一律幸存**（与 config/save 的
 * 「缺键即删」互补）。探针/局部改配置的正路：读现值 → 改一个域 → merge，
 * 绝无「半个 config.json 顶掉全量」的事故面。域内语义仍是整域替换
 * （浅合并顶层——深合并的语义惊讶比 replace 更隐蔽，不做）。
 */
export function mergeConfigDomains(face: ConfigFace, creds: PoolCredentialFace, domains: ConfigDomains, patch: unknown): string[] {
  if (!isEntry(patch)) throw new Error('参数 config 须为对象');
  for (const key of Object.keys(patch)) assertConfigKey(domains, key);
  const current = face.all();
  const warnings: string[] = [];
  for (const [key, value] of Object.entries(patch as Record<string, unknown>)) {
    face.set(key, preserveMasked(current[key], extractPoolCredentials(current, creds, key, value, warnings)));
  }
  return warnings;
}
