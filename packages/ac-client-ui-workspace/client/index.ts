// ============================================================
// ac-client-ui-workspace/client/index.ts —— workspace 域前端行 client
// 半边（ac-client-ui-* 独立 UI 行包）
//
// ctx.workspaceBoard（服务名避让服务端 'workspace' 单数占名——Board
// 后缀与 jobBoard/singleBoard 同族）。域投影：用户工作区
// 清单 + CRUD 管理写面。数据面 = 宿主 REST 端点（/api/workspaces——
// 浏览器原生 fetch 同源直连，无 RPC/事件帧依赖）。
// 域资产：fileApi/EntryPickerModal/WorkspaceTree(/Node)/workspaceFile；
// 文件预览以 overlay 席位贡献落位、工作区树以 aside 席位选区条目落位
//（aux-sidebar 席位 = 辅助侧边栏（第四区域本身），工作区 = 众多选区之一——
// rail 收起态把手资产随条目 def 住本行，壳零域知识）。
// 可摘除性（双向）：卸本行 → ctx.workspaceBoard 不可解析 + overlay/
// aside 选区贡献消失（预览弹窗/树面板/路径选择器/收起态 rail 一并
// 退出——区域整体消失，内在于选举）；卸后端行 → REST 失败 → 拉取
// 静默降级（warn + 空清单）。
// ============================================================
import { Service, type Context } from '@agentchat/cordis';
import { clientPlugin, type ClientContext } from 'ac-client-runtime';
import { defineAsyncComponent, ref, type Ref } from 'vue';
import { mobileFace, type AuxSidebarPanelDef } from 'ac-client-ui-layout/client/api';
import FilePreviewHost from './FilePreviewHost.vue';
import WorkspaceTreeHost from './WorkspaceTreeHost.vue';
import { usePreviewTabsStore } from './previewTabs.ts';
import { jsonFetch, contextQuery } from './workspaceFile.ts';

// 多 tab 预览面板（异步：node 环境消费本模块不求值 .vue 视图链；宽度绑线
// ui.auxPaneStyle 住面板根）
const FilePreviewPanelAsync = defineAsyncComponent(() => import('./FilePreviewPanel.vue'));

/** 用户工作区条目（契约随行走） */
export interface Workspace {
  id: string;
  name: string;
  /** 文件夹绝对路径（会话沙箱白名单根） */
  path: string;
  createdAt: string;
  updatedAt: string;
  /** 工作区设置层：单元键 → 单元对象——设置取值链会话 → 工作区 → Agent → 全局 → 缺省的 W 层载体 */
  settings?: Record<string, unknown>;
}

// ---- 工作区文件树（WorkspaceTree 消费；/api/workspace/tree HTTP 面） ----

export interface WorkspaceNode {
  name: string;
  type: 'dir' | 'file';
  children?: WorkspaceNode[];
}

/** 工作区树（query：目录路径，空=根；懒加载）。ctx：
 *  agentId/conversationId 可选透传——服务端树基准随会话上下文定位
 *  （会话挂载工作区 > Agent 专用空间 > 数据根）；root.label = 基准名。 */
export function fetchWorkspaceTree(
  query: string,
  ctx?: { agentId?: string; conversationId?: string },
): Promise<{ path?: string; children?: WorkspaceNode[]; root?: { label?: string } }> {
  return jsonFetch(`/api/workspace/tree${query}${contextQuery(ctx, query ? '&' : '?')}`);
}

export function fetchWorkspaces(): Promise<{ workspaces: Workspace[] }> {
  return jsonFetch('/api/workspaces');
}

export function createWorkspace(payload: { path: string; name?: string }): Promise<{ workspace: Workspace }> {
  return jsonFetch('/api/workspaces', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

/** 改登记条目；settings：单元 → 对象 = 替换单元、null = 删单元（服务端形状闸 fail-loud） */
export function updateWorkspace(id: string, payload: { name?: string; path?: string; settings?: Record<string, unknown | null> }): Promise<{ workspace: Workspace }> {
  return jsonFetch(`/api/workspaces/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export function deleteWorkspace(id: string): Promise<{ deleted: boolean }> {
  return jsonFetch(`/api/workspaces/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export class WorkspaceBoardService extends Service {
  /** 用户工作区清单（会话树分组的文件夹白名单） */
  readonly workspaces: Ref<Workspace[]> = ref([]);
  readonly loaded: Ref<boolean> = ref(false);

  constructor(ctx: Context) {
    super(ctx, 'workspaceBoard');
  }

  async refresh(): Promise<void> {
    try {
      const d = await fetchWorkspaces();
      this.workspaces.value = d.workspaces;
      this.loaded.value = true;
    } catch (err: unknown) {
      console.warn('[WorkspaceBoard] 拉取用户工作区失败:', (err as { message?: string }).message ?? String(err));
    }
  }

  async create(payload: { path: string; name?: string }): Promise<Workspace> {
    const d = await createWorkspace(payload);
    await this.refresh();
    return d.workspace;
  }

  async rename(id: string, name: string): Promise<void> {
    await updateWorkspace(id, { name });
    await this.refresh();
  }

  /** 工作区设置层写入：按单元 patch 后重拉清单 */
  async updateSettings(id: string, settings: Record<string, unknown | null>): Promise<void> {
    await updateWorkspace(id, { settings });
    await this.refresh();
  }

  async remove(id: string): Promise<void> {
    await deleteWorkspace(id);
    await this.refresh();
  }
}

declare module 'ac-client-runtime' {
  interface ClientContext {
    /** workspace 域投影（ac-client-ui-workspace client 半边提供）：用户工作区清单 + CRUD */
    workspaceBoard: WorkspaceBoardService;
  }
}

/** workspace 域 client 半边插件（boot graph 装载；宿主半边见 src/index.ts） */
export const workspaceClientPlugin = clientPlugin({
  name: 'ac-client-ui-workspace.client',
  inject: ['slots'],
  async apply(ctx: ClientContext) {
    // 文件预览弹窗（overlay 席位贡献；order 90 = 内联序首位——DOM 序不变）
    ctx.slots.register('overlay', {
      id: 'webui-domain-workspace.file-preview',
      component: FilePreviewHost,
      order: 90,
    });
    // 工作区选区（aside 席位 keyed 选举条目：aside 席位 = 第四区域本身，
    // 工作区 = 众多选区之一）：def id 'workspace' + 自带辅助活动栏按钮资产
    //（icon/标题——域行供，壳零域文案知识；icon = folder-tree：工作区 =
    // 目录树面板的象形）；缺省 volatile——区域收起即卸载（树体轻）
    ctx.slots.register('aux-sidebar', {
      id: 'webui-domain-workspace.tree',
      component: WorkspaceTreeHost,
      meta: {
        def: {
          id: 'workspace',
          order: 40, // rail 序：上下文参考组首位（恒真兜底——available 谓词选举的末位候选）
          active: () => true,
          component: WorkspaceTreeHost,
          rail: { icon: 'folder-tree', title: '工作区' },
        } satisfies AuxSidebarPanelDef,
      },
    });
    // 文件预览选区（aux 第三选区：多 tab 预览面板——active =
    // previewTabs.panelOpen 域内意愿〔意图通道 openPreview → openTab
    // 置真〕；rail activate = 重开上次 tab 清单；tab 状态住 pinia
    // store，选区卸载不丢——重开恢复。volatile 卸载 + store 常驻 =
    // 轻体回载）。树点击/消息文件链路写意图（uiStore.previewIntent），
    // FilePreviewHost（overlay 宿主）watch 开 tab + 显式选区 + 展开。
    ctx.slots.register('aux-sidebar', {
      id: 'webui-domain-workspace.preview',
      component: FilePreviewPanelAsync,
      meta: {
        def: {
          id: 'preview',
          order: 42, // rail 序：上下文参考组（有 tab 才露出，不占常驻组头部）；显式选区路径不受 order 影响
          comfyWidth: 'half', // 舒适宽：半屏（代码/文档对照——意图与 rail 切换统一铺开）
          active: () => {
            try { return usePreviewTabsStore().panelOpen; } catch { return false; }
          },
          component: FilePreviewPanelAsync,
          rail: {
            icon: 'file-text',
            title: '文件预览',
            activate: () => {
              const tabs = usePreviewTabsStore();
              if (tabs.count === 0) return; // 空 tab 无内容可开——按钮无效（不展开空面板）
              tabs.openPanel();
            },
          },
          available: () => {
            try { return usePreviewTabsStore().count > 0; } catch { return false; }
          },
        } satisfies AuxSidebarPanelDef,
      },
    });
    // 工作区设置节（settings:section 选举席贡献）：设置链 W 层的编辑面——
    // 同一份 agentConfig 声明第三个 scope（DeclaredUnitFields scope=workspace），
    // 左树数据化：meta.label 叶词条 + order 11（Agent 设置之后、默认会话设置之前）。
    // 不贡献 meta.description（与 Agent 设置同款——自带头部 + 节根 height:100% 的
    // 「清单 + 表单」双栏节）：壳层 .sp-main 是 block 滚动面，画了节头则节根 100%
    // 叠在节头之下溢出 → 整面板跟着滚。取值序说明住节内横幅。
    // 移动面不进（cr-2201）：工作区设置 = 桌面管理面（目录降级行「只留预览面」）
    if (!mobileFace.value) ctx.slots.inject('settings:section', () =>
      ctx.slots.register('settings:section', {
        id: 'webui-domain-workspace.settings',
        component: defineAsyncComponent(() => import('./WorkspaceSettingsHost.vue')),
        order: 11,
        meta: { section: 'workspaceSettings', label: '工作区设置', group: 'main' },
      }),
    );
    await ctx.plugin(WorkspaceBoardService);
  },
});

export default workspaceClientPlugin;
