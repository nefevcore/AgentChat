// ============================================================
// MainActivity —— 安卓单 App 的装配点
//
// 两种启动形态（据 PairingStore 判定）：
//   · 已配对：启前台服务 → 等回环桥就绪 → WebView 加载桥（http://127.0.0.1:<port>）
//     —— 与本地开发完全同构，webui 零改动（方案 §4.4「UI」行）；
//   · 未配对：显示配对面板（粘贴/深链二维码 URI → XK 握手 → 显示 SAS → 等核心端确认）。
//
// 切后台：链路活动期保活，其余形态即断开（丢机缓解纵深）——见 onStop。
// ============================================================
package com.agentchat.mobile

import agentchat.noise.AppUpdater
import agentchat.noise.ShellBridgeProtocol
import agentchat.noise.VersionChecker
import agentchat.noise.VersionInfo
import agentchat.noise.isTrustedManifestUrl
import agentchat.noise.android.AppUpdateInstaller
import agentchat.noise.android.BiometricGate
import agentchat.noise.android.NotificationPresenter
import agentchat.noise.android.ScanActivity
import agentchat.noise.android.LinkPhase
import agentchat.noise.android.PairingStore
import agentchat.noise.android.RemoteLinkService
import agentchat.noise.android.SessionHolder
import agentchat.noise.android.ShellBridgeHost
import com.google.gson.JsonObject
import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.text.InputType
import android.util.TypedValue
import android.view.Gravity
import android.view.ViewGroup
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.view.WindowInsetsControllerCompat
import androidx.lifecycle.lifecycleScope
import com.getcapacitor.BridgeActivity
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

class MainActivity : BridgeActivity() {

    private companion object {
        const val SCAN_REQ = 7043
    }

    private val mainHandler = android.os.Handler(android.os.Looper.getMainLooper())
    /** 版本化壳桥宿主（cr-2146）：JS 接口 + 事件推送（替代三路高频轮询） */
    private var shellHost: ShellBridgeHost? = null
    /** boot 兜底轮询任务（桥缺席/旧壳 10s 低频；ready 事件到达即撤） */
    private var bootPollRunnable: Runnable? = null
    /** 更新进行中闸（防重复点击并发下载） */
    private var updateBusy = false
    private var panel: LinearLayout? = null
    private var statusView: TextView? = null
    private var sasView: TextView? = null
    private var loadedBridge = false
    /** 已加载的桥端口（0=未加载；变化即重载——桥异常重启时端口会换） */
    private var loadedPort = 0
    /** 曾 ONLINE 过（CONNECTING 防抖：短暂断线不弹全屏覆盖层——秒级自愈的闪断闪屏根因） */
    private var wasOnline = false
    private var watchJob: Job? = null
    private var updateBar: TextView? = null
    private var pairingInput: EditText? = null
    /** 连接期全屏状态覆盖层：WebView 未加载时给用户可视反馈，免黑屏盲等 */
    private var connectOverlay: android.widget.FrameLayout? = null
    /** web 主题 → 状态栏同步轮询；onStop 停、回前台/web 就绪起 */
    private var themeWatchJob: Job? = null
    /** 状态栏当前色态（幂等去重；null = 尚未涂过） */
    private var statusBarDark: Boolean? = null
    /** web 主题已知（首次轮询到 html class 即真）——未就绪期系统夜间档只作兜底底色 */
    private var webThemeKnown = false
    /** 消息通知轮询：WebView 后台被节流，壳侧轮询 webui 的通知队列 */
    private var notifyWatchJob: Job? = null
    /** POST_NOTIFICATIONS 已授（Android 13+ 运行时权限；一次性判定，拒绝不重问） */
    private var notifyPermAsked = false
    /** 权限请求 launcher（字段期注册——registerForActivityResult 必须在 onCreate 完成前，回调里临时注册会抛 IllegalStateException） */
    private val notifyPermLauncher = registerForActivityResult(
        androidx.activity.result.contract.ActivityResultContracts.RequestPermission(),
    ) { /* 授予与否都由下次冷启的系统记忆接管；拒绝不重问 */ }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // WebView CDP 调试口（debug 构建）——真机 UI 自动化/现场排障用：
        // chrome://inspect → agentchat WebView。仅 debug 生效，不进 release。
        if (BuildConfig.DEBUG) android.webkit.WebView.setWebContentsDebuggingEnabled(true)
        // 版本化壳桥（cr-2146）：注入 window.AgentChatShell（JS→native 同步调用
        // 返回应答信封）；native→web 事件经 __agentchatShellReceive 推送。
        shellHost = ShellBridgeHost(
            BuildConfig.VERSION_NAME,
            BuildConfig.VERSION_CODE.toLong(),
            object : ShellBridgeHost.Listener {
                override fun onShellReady() { onBootReadyEvent() }
                override fun onShellTheme(dark: Boolean) {
                    webThemeKnown = true
                    applyStatusBarStyle(dark)
                }
                override fun onShellNotify(title: String, body: String, tag: String) {
                    NotificationPresenter.show(this@MainActivity, title, body, tag)
                }
                override fun onShellOpenUpdate() { checkForUpdate() }
                // 按宿主隔离状态（cr-2155）：hostId = 活跃宿主（未配对回落 default）
                override fun onShellStateGet(key: String): String? =
                    agentchat.noise.NativeStateStore(filesDir)
                        .get(PairingStore(this@MainActivity).activeHostId, key)

                override fun onShellStateSet(key: String, value: String): Boolean =
                    agentchat.noise.NativeStateStore(filesDir)
                        .set(PairingStore(this@MainActivity).activeHostId, key, value)
            },
        )
        bridge?.webView?.let { shellHost?.attach(it) }
        // 异形屏状态栏对齐：不声明状态栏颜色时 AppCompat 主题缺省灰条会悬在
        // webui 深底之上。webui 虽按 edge-to-edge 设计（viewport-fit=cover +
        // --safe-top 避让），但普通窗口下 WebView 的 env(safe-area-inset-*) 恒 0，
        // 真全屏需 setDecorFitsSystemWindows(false) 并自管 IME inset——会破坏
        // adjustResize 的键盘行为。故状态栏涂 webui bg-base 同色（nebula #1a1a1a /
        // aurora #fdfdfb，对齐 tokens.css）。事实源 = web 实际主题（html.dark
        // class——system 跟随/手动切换/启动恢复一律落定于此），web 就绪后轮询同步；
        // 未就绪期以系统夜间档先涂（配对面板/连接覆盖层期的兜底色）。
        applyStatusBarStyle(isSystemNight())
        // 消息通知运行时权限：Android 13+ POST_NOTIFICATIONS 必须请求；
        // 拒绝过系统会静默 deny（notifyWatch 轮询照跑，弹不出系统通知而已——
        // 前台服务常驻通知在低版本不受影响）。33 以下系统安装即授。
        requestNotifyPermissionIfNeeded()
        val store = PairingStore(this)
        val deepLink = intent?.data?.toString()
        // 更新检查与配对状态无关：**任何**启动形态下都该知道有没有新版
        checkForUpdate()

        if (store.paired && store.deviceId != null) {
            // 「锁」行第一步：生物识别解锁**才**连 relay（顺序即语义——没解锁就没链路）
            gateAndLoad()
            // 已配对态扫了新配对码（冷启深链）：同样要开配对——否则深链被无视，
            // 用户扫完毫无反应。SAS 显示由 pairWith 内的面板保证接管。
            if (deepLink != null && deepLink.startsWith("agentchat://pair")) {
                lifecycleScope.launch { pairWith(deepLink) }
            }
        } else {
            // 未配对：**总是**建面板（深链路径也要能看到进度与 SAS——否则用户
            // 扫码后毫无反馈）。有深链则预填并自动开配。
            showPairingPanel(deepLink)
            if (deepLink != null && deepLink.startsWith("agentchat://pair")) {
                startAndLoad()
                lifecycleScope.launch { pairWith(deepLink) }
            }
        }
    }

    /**
     * Android 返回键：先问 WebView UI 是否消费——
     * 会话页 push 态/全屏覆盖层开着时由 webui 关闭之（栈式导航），
     * 未消费才退后台（moveTaskToBack——不 finish，链路不断）。
     * 配对面板期（WebView 未加载）直接退后台。
     */
    override fun onBackPressed() {
        val webView = bridge?.webView
        if (webView == null) { moveTaskToBack(true); return }
        // 双通道：WebView 加载失败/崩溃态 evaluateJavascript 永不回调（返回键
        // 失灵黑屏困死）——JS 应答 + 600ms 超时兜底，谁先到谁算；两通道都
        // 幂等（moveTaskToBack 重复无害）。
        var settled = false
        android.os.Handler(mainLooper).postDelayed({ if (!settled) { settled = true; moveTaskToBack(true) } }, 600)
        webView.evaluateJavascript("(window.__agentchatBack && window.__agentchatBack().handled) === true") { handled ->
            if (!settled) {
                settled = true
                if (handled != "true") moveTaskToBack(true)
            }
        }
    }

    /** 扫码回填：ScanActivity RESULT_OK → 回填输入框并直接开配（扫码本身即用户意图） */
    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode != SCAN_REQ || resultCode != RESULT_OK) return
        val uri = data?.getStringExtra(ScanActivity.EXTRA_RESULT_URI) ?: return
        pairingInput?.setText(uri)
        pairingStarted = false
        hideConnectOverlay()
        startAndLoad()
        lifecycleScope.launch { pairWith(uri) }
    }

    private fun scanForPairing(openAlbum: Boolean = false) {
        val intent = Intent(this, ScanActivity::class.java)
        if (openAlbum) intent.putExtra(ScanActivity.EXTRA_OPEN_ALBUM, true)
        startActivityForResult(intent, SCAN_REQ)
    }

    /** 系统扫到 agentchat://pair 再次唤起（应用已在栈中） */
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        val uri = intent.data?.toString() ?: return
        if (uri.startsWith("agentchat://pair")) {
            // 配对路径同样要过锁（扫码本身是用户在场动作，但链路不该在锁前建立）
            gateAndLoad()
            lifecycleScope.launch { pairWith(uri) }
        }
    }

    /**
     * 过生物识别门再起链路（「锁」行）。
     *
     * 降级策略在 BiometricGate 内（无硬件/未录入 → 记日志放行）——设备不可用
     * 比「锁没开」更糟，故降级是显式的、可见的。
     */
    private fun gateAndLoad() {
        // debug 构建跳过生物锁（无人在场自动化验证时反复冷启/重连不被指纹门
        // 挡住；release 构建不受影响，A/B 开关语义全部保留）
        if (BuildConfig.DEBUG) { startAndLoad(); return }
        BiometricGate.request(
            this,
            "解锁 AgentChat Remote",
            onUnlocked = { startAndLoad() },
            onDenied = { msg ->
                setStatus("已取消解锁：" + msg)
                // 面板被取消时不建链路——用户可在配对面板点「开始配对」重试
                showPairingPanel(null)
            },
            // 生物锁开关（默认开 = 方案 A；用户可在设置区关闭 = 方案 B，自担丢机风险）
            enabled = PairingStore(this).biometricLockEnabled,
        )
    }

    // ---- 在线路径 ----

    private fun startAndLoad() {
        RemoteLinkService.start(this)
        watchJob?.cancel()
        watchJob = lifecycleScope.launch {
            // 等服务把会话装起来（服务 onCreate/ensureSession 是异步的）
            var waited = 0
            while (SessionHolder.session == null && waited < 10_000) {
                delay(100)
                waited += 100
            }
            val session = SessionHolder.session ?: run {
                setStatus("服务未启动")
                return@launch
            }
            session.state.collect { st ->
                // 链路状态镜像推送壳桥（native → web 事件）：与 wire 侧 remote/link-state
                // 同义；web 端可选消费（旧路径仍经回环桥广播保留）
                val linkLabel = when (st.phase) {
                    LinkPhase.ONLINE -> "online"
                    LinkPhase.CONNECTING, LinkPhase.ERROR -> "reconnecting"
                    else -> null
                }
                if (linkLabel != null) {
                    shellHost?.pushEvent("link-state", JsonObject().apply {
                        addProperty("state", linkLabel)
                        addProperty("phase", st.phase.name)
                    })
                }
                when (st.phase) {
                    LinkPhase.ONLINE -> {
                        val port = st.bridgePort
                        // 端口变化即重载：桥真重启后端口已换，不重载 WebView 会停留在
                        // 死端口白屏。桥与链路解耦后重连不换端口——此分支只在桥重启时触发。
                        if (port != null && port != loadedPort) {
                            loadedBridge = true
                            loadedPort = port
                            wasOnline = true
                            setStatus(null)
                            hidePanel()
                            // 覆盖层撤除时机：ONLINE 只说明 relay 链路通，webui 静态
                            // 资源仍在经桥从核心端 dist 逐个拉取——此刻撤层 = WebView
                            // 白屏盲等。故文案过渡到「正在加载界面」，等 webui boot
                            // 完成挂起 __agentchatBootReady 标志再撤（超时兜底：极慢
                            // 链路下 60s 后也撤，WebView 自身的加载态接管）。
                            showConnectOverlay("正在加载界面…", showUnpair = false)
                            bridge?.webView?.let { shellHost?.attach(it) }
                            bridge?.webView?.loadUrl("http://127.0.0.1:$port/")
                            awaitBootReady()
                            startThemeWatch()
                            startNotifyWatch()
                        }
                    }
                    LinkPhase.CONNECTING -> {
                        setStatusIfPanel("连接中…")
                        // 防抖：曾 ONLINE 过的短暂断线秒级自愈——全屏覆盖层
                        // 只会闪一下眼，不弹；首次连接仍弹（用户需要反馈）。
                        if (!wasOnline) showConnectOverlay("正在连接你的电脑…")
                    }
                    LinkPhase.AWAIT_CONFIRM -> {
                        setStatusIfPanel("请在核心端确认短码")
                        // SAS 画进覆盖层：覆盖层盖住面板，面板 sasView 不可见
                        showConnectOverlay("请在电脑端核对短码", showUnpair = false, sas = st.sas)
                        showSas(st.sas)
                    }
                    LinkPhase.ERROR -> {
                        // 终态（重连超上限/对端移除/配对失败）——黑屏静默不可接受，
                        // 覆盖层给明确原因 + 重试/返回出口（cr-2162）。
                        setStatus(st.message ?: "连接失败")
                        showConnectOverlay(st.message ?: "连接失败", showRetry = true)
                    }
                    LinkPhase.IDLE -> Unit
                }
            }
        }
    }

    /**
     * 等 webui boot 完成再撤覆盖层。
     *
     * 主路径 = 壳桥事件 shell/ready（webui main.ts 装配尾主动上报，cr-2146）；
     * 兜底 = 10s 低频轮询旧全局 __agentchatBootReady（桥缺席/旧壳/页面崩溃
     * 自愈），60s 超时撤层（让 WebView 自身加载态可见）。
     */
    private fun awaitBootReady() {
        cancelBootPoll()
        val startedAt = System.currentTimeMillis()
        val poll = object : Runnable {
            override fun run() {
                bootPollRunnable = null
                if (connectOverlay == null) return
                val webView = bridge?.webView ?: return
                webView.evaluateJavascript("(window.__agentchatBootReady === true)") { ready ->
                    if (ready == "true") {
                        hideConnectOverlay()
                    } else if (System.currentTimeMillis() - startedAt < 60_000) {
                        bootPollRunnable = this
                        mainHandler.postDelayed(this, 10_000)
                    } else hideConnectOverlay()
                }
            }
        }
        bootPollRunnable = poll
        mainHandler.postDelayed(poll, 10_000)
    }

    private fun cancelBootPoll() {
        bootPollRunnable?.let { mainHandler.removeCallbacks(it) }
        bootPollRunnable = null
    }

    /** 壳桥 ready 事件到达：立即撤覆盖层（主路径） */
    private fun onBootReadyEvent() {
        cancelBootPoll()
        hideConnectOverlay()
    }

    // ---- 配对路径 ----

    private fun showPairingPanel(initialUri: String? = null) {
        val lp = LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT,
        )
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(24), dp(48), dp(24), dp(24))
            setBackgroundColor(Color.parseColor("#0B1020"))
        }
        root.addView(TextView(this).apply {
            text = "连接你的电脑"
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 22f)
        }, lp)
        root.addView(TextView(this).apply {
            text = "在电脑端 AgentChat 打开「远程设备」→ 添加设备，然后扫码（或把二维码链接粘贴到下方）。"
            setTextColor(Color.parseColor("#9AA4BF"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
            setPadding(0, dp(8), 0, dp(16))
        }, lp)

        val input = EditText(this).apply {
            hint = "agentchat://pair?... "
            setTextColor(Color.WHITE)
            setHintTextColor(Color.parseColor("#5A6480"))
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
            setBackgroundColor(Color.parseColor("#141A2E"))
            setPadding(dp(12), dp(12), dp(12), dp(12))
        }
        if (!initialUri.isNullOrEmpty()) input.setText(initialUri)
        pairingInput = input
        root.addView(input, lp)

        // 扫码按钮：App 自带扫码——扫得 URI 自动回填配对，免跳微信/系统相机
        root.addView(Button(this).apply {
            text = "扫码"
            setOnClickListener { scanForPairing(false) }
        }, lp)

        // 从相册选二维码识别（cr-2162）：解决「二维码就在本机手机里无法自扫」
        root.addView(Button(this).apply {
            text = "从相册选二维码"
            setOnClickListener { scanForPairing(true) }
        }, lp)

        root.addView(Button(this).apply {
            text = "开始配对"
            setOnClickListener {
                val uri = input.text.toString().trim()
                if (uri.isEmpty()) { setStatus("请先扫码或粘贴二维码链接"); return@setOnClickListener }
                pairingStarted = false
                hideConnectOverlay()
                startAndLoad()
                lifecycleScope.launch { pairWith(uri) }
            }
        }, lp)

        // 已配对态区块（核心端移除设备/长期连不上时的自救出口——
        // 未配对时隐藏，不留死胡同）
        val storeEarly = PairingStore(this)
        if (storeEarly.paired) {
            root.addView(Button(this).apply {
                text = "重试连接"
                setOnClickListener { startAndLoad() }
            }, lp)
            root.addView(Button(this).apply {
                text = "解除配对并重新开始"
                setOnClickListener { confirmUnpair() }
            }, lp)
        }

        sasView = TextView(this).apply {
            setTextColor(Color.parseColor("#7FD1FF"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 34f)
            gravity = Gravity.CENTER
            setPadding(0, dp(20), 0, dp(4))
            visibility = TextView.GONE
        }
        root.addView(sasView, lp)

        // 生物锁开关（默认开 = 方案 A；关 = 方案 B「跳过解锁直接连接」，自担丢机风险）
        val store = PairingStore(this)
        root.addView(android.widget.CheckBox(this).apply {
            text = "生物识别解锁（丢机保护）"
            setTextColor(Color.parseColor("#9AA4BF"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
            isChecked = store.biometricLockEnabled
            setOnCheckedChangeListener { _, checked ->
                if (!checked) {
                    android.app.AlertDialog.Builder(this@MainActivity)
                        .setTitle("关闭丢机保护？")
                        .setMessage("关闭后打开 App 将直接连接核心端，不再要求生物识别。\n\n若手机在解锁状态下被他人拿走，对方可直接查看你的全部会话。")
                        .setPositiveButton("仍然关闭") { _, _ ->
                            store.biometricLockEnabled = false
                        }
                        .setNegativeButton("保留") { _, _ -> isChecked = true }
                        .show()
                } else {
                    store.biometricLockEnabled = true
                }
            }
        }, lp)

        // ---- 宿主列表 / 切换（cr-2157 / R8）----
        // 存储与切换 API 已就绪（HostRegistryCore + PairingStore）；此处提供
        // 原生选择入口：点「切换」= selectHost → 停旧链路 → 以新宿主重启会话。
        val hosts = agentchat.noise.HostRegistryCore.orderedForUi(
            agentchat.noise.HostRegistryData(
                activeHostId = store.activeHostId,
                hosts = store.listHosts(),
            ),
        )
        if (hosts.isNotEmpty()) {
            root.addView(TextView(this).apply {
                text = "已配对宿主（${hosts.size}）"
                setTextColor(Color.parseColor("#9AA4BF"))
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
                setPadding(0, dp(16), 0, dp(4))
            }, lp)
            val activeId = store.activeHostId
            for (h in hosts) {
                val label = (h.displayName?.takeIf { it.isNotBlank() } ?: h.relayUrl ?: h.id) +
                    if (h.id == activeId) "（当前）" else ""
                val row = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
                row.addView(TextView(this).apply {
                    text = label
                    setTextColor(if (h.id == activeId) Color.parseColor("#7FD1FF") else Color.WHITE)
                    setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
                }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
                if (h.id != activeId) {
                    row.addView(Button(this).apply {
                        text = "切换"
                        setOnClickListener { switchHost(h.id) }
                    })
                }
                row.addView(Button(this).apply {
                    text = "移除"
                    setOnClickListener { confirmRemoveHost(h.id, label) }
                })
                root.addView(row, lp)
            }
        }

        statusView = TextView(this).apply {
            setTextColor(Color.parseColor("#C9D2E8"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
            setPadding(0, dp(8), 0, 0)
        }
        root.addView(statusView, lp)

        val host = FrameLayout(this)
        host.addView(root)
        panel = root
        addContentView(
            host,
            ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT),
        )
    }

    /** 配对的幂等标记：onCreate 与 onNewIntent 可能针对同一二维码各触发一次 */
    @Volatile private var pairingStarted = false

    private suspend fun pairWith(uri: String) {
        if (pairingStarted) return
        pairingStarted = true
        // 配对面板在位保证：SAS 视图归属配对面板——已配对态重新扫码时
        // onCreate/onNewIntent 走在线分支，面板从未创建，showSas 遇 null 静默丢，
        // 用户只看到「请在电脑端核对短码」却看不到本机应显示的 8 位数字。幂等：
        // 面板已建/未隐藏则原样复用（重建会丢已填的 URI 输入）。
        if (panel == null || panel?.visibility != android.view.View.VISIBLE) {
            if (panel != null) {
                (panel?.parent as? ViewGroup)?.removeView(panel)
            }
            showPairingPanel(uri)
        }
        var waited = 0
        while (SessionHolder.session == null && waited < 10_000) {
            delay(100)
            waited += 100
        }
        val session = SessionHolder.session ?: run {
            android.util.Log.e("MainActivity", "服务未启动：SessionHolder 为空")
            setStatus("服务未启动")
            return
        }
        val name = PairingStore(this).deviceName
        runCatching {
            val sas = session.startPairing(uri, name)
            showSas(sas)
            setStatus("两端短码一致后，在电脑端点「一致」")
            // 等核心端确认：确认后核心端经加密通道下发 deviceId（KK 重连的必要输入），
            // 本调用返回后 state 转 ONLINE，由 watchJob 的 collect 加载回环桥。
            val ok = session.awaitPaired()
            if (ok) setStatus("已连接，正在加载…") else setStatus("核心端未确认（超时或已拒绝）")
        }.onFailure { err ->
            android.util.Log.e("MainActivity", "配对失败", err)
            val msg = "配对失败：" + (err.message ?: "未知")
            setStatus(msg)
            showConnectOverlay(msg, showRetry = true)
            pairingStarted = false // 允许重试
        }
    }

    // ---- 多宿主切换 / 移除（cr-2157 / R8）----

    /**
     * 切换活跃宿主：selectHost 落盘 → 停旧链路 → 重置 WebView 加载态 → 以新宿主
     * resumeOnline。RemoteSession 的配对读取全走 PairingStore 活跃宿主 getter，
     * 同一实例即可接管新宿主（无需重建服务）。
     */
    private fun switchHost(hostId: String) {
        val store = PairingStore(this)
        if (!store.selectHost(hostId)) {
            setStatus("切换失败：宿主不存在")
            return
        }
        SessionHolder.session?.stop()
        resetBridgeLoadState()
        hideConnectOverlay()
        hidePanel()
        setStatus(null)
        if (!store.paired || store.deviceId == null) {
            rebuildPairingPanel()
            setStatus("宿主未完成配对——请重新扫码")
            return
        }
        startAndLoad()
        lifecycleScope.launch {
            var waited = 0
            while (SessionHolder.session == null && waited < 10_000) {
                delay(100)
                waited += 100
            }
            SessionHolder.session?.resumeOnline()
        }
    }

    /** 移除宿主：确认后删除注册表条目；活跃宿主被移除时按回落宿主重启或回配对面板 */
    private fun confirmRemoveHost(hostId: String, label: String) {
        val store = PairingStore(this)
        val wasActive = store.activeHostId == hostId
        android.app.AlertDialog.Builder(this)
            .setTitle("移除宿主？")
            .setMessage("将移除对「$label」的配对信息（其他宿主保留）。")
            .setPositiveButton("移除") { _, _ ->
                store.removeHost(hostId)
                if (!wasActive) {
                    rebuildPairingPanel()
                    return@setPositiveButton
                }
                SessionHolder.session?.stop()
                resetBridgeLoadState()
                hideConnectOverlay()
                hidePanel()
                val next = PairingStore(this)
                if (next.paired && next.deviceId != null) {
                    startAndLoad()
                    lifecycleScope.launch {
                        var waited = 0
                        while (SessionHolder.session == null && waited < 10_000) {
                            delay(100)
                            waited += 100
                        }
                        SessionHolder.session?.resumeOnline()
                    }
                } else {
                    rebuildPairingPanel()
                    setStatus("已移除宿主——请重新扫码")
                }
            }
            .setNegativeButton("取消", null)
            .show()
    }

    private fun resetBridgeLoadState() {
        loadedBridge = false
        loadedPort = 0
        wasOnline = false
    }

    private fun rebuildPairingPanel() {
        panel?.let { p -> (p.parent as? ViewGroup)?.removeView(p) }
        panel = null
        showPairingPanel(null)
    }

    // ---- 小工具 ----

    private fun showSas(sas: String?) {
        val v = sasView ?: return
        if (sas == null) { v.visibility = TextView.GONE; return }
        v.visibility = TextView.VISIBLE
        // 8 位数字分两段显示（人工比对更省力）
        v.text = if (sas.length == 8) sas.substring(0, 4) + "  " + sas.substring(4) else sas
    }

    private fun setStatus(text: String?) {
        val v = statusView ?: return
        v.text = text ?: ""
        v.visibility = if (text == null) TextView.GONE else TextView.VISIBLE
    }

    private fun setStatusIfPanel(text: String) {
        if (panel?.visibility == android.view.View.VISIBLE) setStatus(text)
    }

    private fun hidePanel() {
        panel?.visibility = android.view.View.GONE
    }

    // ---- 连接期状态覆盖层（WebView 未加载时的用户反馈面） ----

    /** 覆盖层是否带重试/返回按钮（切换状态时需要重建覆盖层） */
    private var overlayRetry = false

    private fun showConnectOverlay(
        message: String,
        showUnpair: Boolean = true,
        sas: String? = null,
        showRetry: Boolean = false,
    ) {
        if (connectOverlay != null) {
            if (showRetry == overlayRetry) {
                // 已在显示且按钮形态一致——只更新文案与 SAS 区
                (connectOverlay!!.findViewWithTag<TextView>("msg"))?.text = message
                showSasInOverlay(connectOverlay!!, sas)
                return
            }
            hideConnectOverlay()
        }
        overlayRetry = showRetry
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(dp(32), 0, dp(32), 0)
            setBackgroundColor(Color.parseColor("#0B1020"))
        }
        root.addView(TextView(this).apply {
            text = "AgentChat Remote"
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 24f)
            gravity = Gravity.CENTER
        }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        val msg = TextView(this).apply {
            tag = "msg"
            text = message
            setTextColor(Color.parseColor("#9AA4BF"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
            gravity = Gravity.CENTER
            setPadding(0, dp(16), 0, 0)
        }
        root.addView(msg, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        // SAS 短码区：AWAIT_CONFIRM 的覆盖层盖在配对面板之上，面板 sasView 被
        // 完全遮挡——数字必须画在用户正看着的这一层。
        addSasViewTo(root, sas)
        // 失败出口（cr-2162）：重试配对 / 返回配对面板 / 解除配对——不再有无法退出的死覆盖层
        if (showRetry) {
            root.addView(Button(this).apply {
                text = "重试配对"
                setOnClickListener {
                    val uri = pairingInput?.text?.toString()?.trim().orEmpty()
                    hideConnectOverlay()
                    if (uri.isEmpty()) {
                        if (panel?.visibility == android.view.View.VISIBLE) setStatus("请先粘贴或重新选择二维码")
                        else { rebuildPairingPanel(); setStatus("请先粘贴或重新选择二维码") }
                    } else {
                        pairingStarted = false
                        startAndLoad()
                        lifecycleScope.launch { pairWith(uri) }
                    }
                }
            }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                topMargin = dp(24)
                gravity = Gravity.CENTER_HORIZONTAL
            })
            root.addView(Button(this).apply {
                text = "返回配对面板"
                setOnClickListener {
                    hideConnectOverlay()
                    if (panel?.visibility != android.view.View.VISIBLE) rebuildPairingPanel()
                }
            }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                topMargin = dp(8)
                gravity = Gravity.CENTER_HORIZONTAL
            })
        }
        // 动态提示（呼吸点）——不引动画资源，文本省略号循环由系统 marquee 处理不必要，静态即可
        if (showUnpair && PairingStore(this).paired) {
            root.addView(Button(this).apply {
                text = "解除配对并重新开始"
                setOnClickListener { confirmUnpair() }
            }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                topMargin = dp(16)
                gravity = Gravity.CENTER_HORIZONTAL
            })
        }
        val host = FrameLayout(this)
        host.addView(root, FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        addContentView(host, ViewGroup.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        connectOverlay = host
    }

    /** 覆盖层内 SAS 数字区（无 sas = 移除；幂等重建避免残留旧码） */
    private fun showSasInOverlay(host: FrameLayout, sas: String?) {
        val root = host.getChildAt(0) as? LinearLayout ?: return
        val old = root.findViewWithTag<TextView>("sas")
        old?.let { (it.parent as? ViewGroup)?.removeView(it) }
        if (sas != null) addSasViewTo(root, sas)
    }

    private fun addSasViewTo(root: LinearLayout, sas: String?) {
        if (sas == null) return
        root.addView(TextView(root.context).apply {
            tag = "sas"
            setTextColor(Color.parseColor("#7FD1FF"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 34f)
            gravity = Gravity.CENTER
            setPadding(0, dp(20), 0, dp(4))
            // 8 位数字分两段显示（人工比对更省力——与配对面板同款）
            text = if (sas.length == 8) sas.substring(0, 4) + "  " + sas.substring(4) else sas
        }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
    }

    private fun hideConnectOverlay() {
        val host = connectOverlay ?: return
        (host.parent as? ViewGroup)?.removeView(host)
        connectOverlay = null
        overlayRetry = false
    }

    /** 解除配对确认（不可逆动作先确认）——清身份绑定 + 停链路 + 回扫码面 */
    private fun confirmUnpair() {
        android.app.AlertDialog.Builder(this)
            .setTitle("解除配对？")
            .setMessage("将清除本机与此电脑的配对信息。解除后需在电脑端重新扫码配对才能连接。")
            .setPositiveButton("解除") { _, _ ->
                PairingStore(this).clearPairing()
                SessionHolder.session?.stop()
                loadedBridge = false
                wasOnline = false
                // 重建面板（回到未配对形态——无解除/重试按钮）
                panel?.visibility = android.view.View.GONE
                (panel?.parent as? ViewGroup)?.removeView(panel)
                showPairingPanel(null)
                setStatus("已解除配对——请重新扫码")
            }
            .setNegativeButton("取消", null)
            .show()
    }

    // ---- 消息通知（后台/锁屏收到 Agent 消息或会话收尾弹系统通知） ----

    private fun requestNotifyPermissionIfNeeded() {
        if (android.os.Build.VERSION.SDK_INT < 33) return
        if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
            == PackageManager.PERMISSION_GRANTED) return
        if (notifyPermAsked) return
        notifyPermAsked = true
        notifyPermLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
    }

    /**
     * 通知兜底轮询（cr-2146/2148）：
     *   · 主路径 = 壳桥事件 shell/notify（webui 直接推）+ 核心端 remote/notify
     *     帧（RemoteSession 原生直出）——均经 NotificationPresenter 同 tag 去重；
     *   · 本函数只兼容**旧壳/旧 webui**：读 window.__agentchatNotifyQueue 的
     *     历史队列形态，已降频为 10s 低频兜底（原 1s 轮询争抢主线程）。
     */
    private fun startNotifyWatch() {
        if (notifyWatchJob?.isActive == true) return
        notifyWatchJob = lifecycleScope.launch {
            while (isActive) {
                val webView = bridge?.webView
                if (webView != null) {
                    webView.evaluateJavascript(
                        "(function(){var q=window.__agentchatNotifyQueue;var d=window.__agentchatNotifyDirty;" +
                            "if(d===true&&Array.isArray(q)&&q.length>0){window.__agentchatNotifyDirty=false;" +
                            "window.__agentchatNotifyQueue=[];return JSON.stringify(q)}return null})()"
                    ) { raw ->
                        // evaluateJavascript 把 JS 返回值 JSON 序列化：字符串带外层
                        // 双引号 + 内部转义——直接 parse 会得 JsonPrimitive，剥壳再解析。
                        val unquoted = raw
                            ?.takeIf { it != "null" }
                            ?.removePrefix("\"")?.removeSuffix("\"")
                            ?.replace("\\\"", "\"")
                        if (unquoted != null && unquoted.isNotEmpty()) {
                            runCatching {
                                val arr = com.google.gson.JsonParser.parseString(unquoted).asJsonArray
                                for (el in arr) {
                                    val o = el.asJsonObject
                                    val tag = o.get("tag")?.asString ?: ""
                                    val (title, body) = ShellBridgeProtocol.notifyPayload(
                                        o.get("title")?.asString ?: "AgentChat",
                                        o.get("body")?.asString ?: "",
                                    )
                                    NotificationPresenter.show(this@MainActivity, title, body, tag)
                                }
                            }.onFailure { err ->
                                android.util.Log.w("MainActivity", "通知队列解析失败", err)
                            }
                        }
                    }
                }
                delay(10_000)
            }
        }
    }

    private fun dp(v: Int): Int = ((v * resources.displayMetrics.density).toInt())

    /** 壳桥生命周期事件（native → web） */
    private fun pushLifecycle(state: String) {
        shellHost?.pushEvent("lifecycle", JsonObject().apply { addProperty("state", state) })
    }

    override fun onStop() {
        // 锁行语义：链路活动期（在线/重连中）不断链——MIUI 后台静默杀 TCP，
        // 切后台即断会让「回前台必重连」成为常态；改持 CPU 部分锁 + 前台服务
        // 通知扛省电策略（用户可见）。其余形态保持「切后台即断开」（丢机缓解纵深）。
        pushLifecycle("background")
        cancelBootPoll()
        watchJob?.cancel()
        themeWatchJob?.cancel()
        notifyWatchJob?.cancel()
        SessionHolder.session?.onAppBackground()
        super.onStop()
    }

    override fun onStart() {
        super.onStart()
        pushLifecycle("foreground")
        // 回前台：先释放保活锁（前台进程自身保 CPU）+ 通知服务，再做链路停摆兜底。
        RemoteLinkService.resume(this)
        // 回前台自愈：两处「链路停摆、无人重拉」的恢复缺口——
        //   ① ERROR 终态（重连超 10 分钟上限后 startReconnectLoop 已退出）；
        //   ② 后台非保活形态 stop() 后的 IDLE（否则 WebView 停在死桥上白屏
        //     ERR_CONNECTION_REFUSED）。
        // 用户切回前台的意图就是「连上」。CONNECTING/AWAIT_CONFIRM/ONLINE 不动
        // （正在推进或已在线——后台保活期链路未断，直接可用）；首启期 session
        // 尚未建好（null）也自然跳过。
        // resumeOnline 必须显式调：startAndLoad 起服务后 ensureSession 见 session
        // 非空直接返回，链路不会被拉起。
        if (!PairingStore(this).paired) {
            // 未配对态切后台会按「锁」语义 stop 会话（cr-2162 实锤）：配对覆盖层
            // 若还停在「正在连接你的电脑…」会永久冻住——回前台给出明确中断提示。
            if (connectOverlay != null) {
                hideConnectOverlay()
                if (panel?.visibility == android.view.View.VISIBLE) {
                    setStatus("配对已中断（应用切到了后台）——请点击「开始配对」重试")
                } else {
                    rebuildPairingPanel()
                    setStatus("配对已中断（应用切到了后台）——请点击「开始配对」重试")
                }
            }
            return
        }
        val session = SessionHolder.session ?: return
        val phase = session.state.value.phase
        // watchJob 在跑 = startAndLoad 的状态流活着（服务侧 resumeOnline 也在途），
        // 不重复拉——并发双 dial 同房会占满 2 席把 PC 关在门外（relay 房间无属主）。
        // 只兜「链路停摆且无人看护」：watchJob 已死（onStop 取消/ERROR 后退出）。
        if ((phase == LinkPhase.ERROR || phase == LinkPhase.IDLE) && watchJob?.isActive != true) {
            startAndLoad()
            lifecycleScope.launch { session.resumeOnline() }
        }
        // web 主题同步轮询随前台恢复（onStop 已停；WebView 活着才有意义）
        if (loadedBridge && themeWatchJob?.isActive != true) startThemeWatch()
        // 消息通知轮询随前台恢复（WebView 未就绪期轮询空转自然跳过）
        if (loadedBridge && notifyWatchJob?.isActive != true) startNotifyWatch()
    }

    /** 系统夜间档（web 主题未知期的兜底事实源） */
    private fun isSystemNight(): Boolean =
        (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) ==
            Configuration.UI_MODE_NIGHT_YES

    /**
     * 状态栏着色：与 webui bg-base 双主题同色——缘由见 onCreate 注释。
     * 幂等去重：同色态重复调用零副作用（轮询高频触达）。
     */
    private fun applyStatusBarStyle(dark: Boolean) {
        if (statusBarDark == dark) return
        statusBarDark = dark
        window.statusBarColor = Color.parseColor(if (dark) "#1a1a1a" else "#fdfdfb")
        // 亮底配深色图标、暗底配浅色图标（状态栏时间/电量可读性）
        WindowInsetsControllerCompat(window, window.decorView).isAppearanceLightStatusBars = !dark
    }

    /**
     * web 主题 → 状态栏同步：
     *   · 主路径 = 壳桥 shell/theme 事件（ThemeCore theme-changed → shellBridge 主动上报，
     *     零延迟、无先亮后暗闪烁，cr-2146）；
     *   · 本函数为 10s 低频兜底（桥缺席 / 旧壳 / 崩溃自愈）：轮询 html.dark class。
     */
    private fun startThemeWatch() {
        themeWatchJob?.cancel()
        themeWatchJob = lifecycleScope.launch {
            while (isActive) {
                bridge?.webView?.evaluateJavascript(
                    "document.documentElement.classList.contains('dark')"
                ) { dark ->
                    if (dark == "true" || dark == "false") {
                        webThemeKnown = true
                        applyStatusBarStyle(dark == "true")
                    }
                }
                delay(10_000)
            }
        }
    }

    /** uiMode 在 manifest configChanges 内声明（切昼夜不重建）——web 主题未知期重涂兜底色 */
    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        if (!webThemeKnown) applyStatusBarStyle(isSystemNight())
    }

    // ---- 版本更新提醒 ----

    /**
     * 拉版本清单并判定。清单是**外部输入**，任何失败都只当「没检查到更新」
     * ——更新检查绝不该阻断启动或打扰用户。
     *
     * 日志记本地 versionCode 与结论，是判定检查是否走通的锚点。
     */
    private fun checkForUpdate() {
        val url = BuildConfig.UPDATE_MANIFEST_URL
        if (url.isBlank()) return
        // 明文策略的根因修复（cr-2147）：清单必须是 HTTPS 信任锚（loopback 联调除外）。
        // 若构建注入/配置了 http 非 loopback 地址，直接显式提示——不再静默失败或
        // 只跳浏览器兜底。
        if (!isTrustedManifestUrl(url)) {
            android.util.Log.w("AgentChatUpdate", "清单地址不是 HTTPS 信任锚：$url")
            showUpdateMessage("更新检查失败：清单地址须为 HTTPS") {
                startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
            }
            return
        }
        lifecycleScope.launch {
            // 失败必须可见：更新检查静默失败会让人以为「没新版本」，而真实原因
            // 可能是清单地址错/明文被拦/网络不通——三者排查方向完全不同。
            var info: VersionInfo? = null
            var err: String? = null
            withContext(Dispatchers.IO) {
                try {
                    info = VersionChecker(url).checkUpdate(BuildConfig.VERSION_CODE.toLong())
                } catch (t: Throwable) {
                    err = t.javaClass.simpleName + ": " + t.message
                }
            }
            android.util.Log.i(
                "AgentChatUpdate",
                "本地 versionCode=" + BuildConfig.VERSION_CODE + " (" + BuildConfig.VERSION_NAME + ")" +
                    " 清单=" + url + " 结论=" +
                    when {
                        err != null -> "检查失败（" + err + "）"
                        info != null -> "有新版本 " + info!!.version + " (code " + info!!.versionCode + ")"
                        else -> "已是最新"
                    },
            )
            if (info != null) showUpdateBar(info!!)
            else if (err != null && (err!!.contains("CLEARTEXT", true) || err!!.contains("UnknownServiceException"))) {
                showUpdateMessage("更新检查被明文策略拦截 · 点击重试") { checkForUpdate() }
            }
        }
    }

    /** 更新状态条（信息/错误通用；不覆盖已有更新条时新建） */
    private fun showUpdateMessage(text: String, onClick: () -> Unit): TextView {
        val existing = updateBar
        if (existing != null) {
            existing.text = text
            existing.setOnClickListener { onClick() }
            return existing
        }
        val bar = TextView(this).apply {
            this.text = text
            setTextColor(Color.WHITE)
            setBackgroundColor(Color.parseColor("#1E5AA8"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
            setPadding(dp(16), dp(12), dp(16), dp(12))
            setOnClickListener { onClick() }
        }
        addContentView(
            bar,
            FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
                Gravity.TOP,
            ),
        )
        updateBar = bar
        return bar
    }

    /**
     * 顶部提示条：有新版本才出现；点击走**应用内更新**（cr-2147）——
     * Range 断点续传下载 → sha256 校验（verifySha256 接线）→ FileProvider 安装。
     * 失败留在提示条显示原因并可点击重试（不再只是 ACTION_VIEW 跳浏览器）。
     */
    private fun showUpdateBar(info: VersionInfo) {
        if (updateBar != null) return
        showUpdateMessage("有新版本 " + info.version + " · 点击下载") {
            startInAppUpdate(info)
        }
    }

    /** 应用内更新：下载（Range 续传 + 进度）→ 校验 → 安装 */
    private fun startInAppUpdate(info: VersionInfo) {
        if (updateBusy) return
        updateBusy = true
        val bar = updateBar ?: showUpdateMessage("正在下载 ${info.version}…") { }
        bar.text = "正在下载 ${info.version}…"
        bar.setOnClickListener { }
        lifecycleScope.launch {
            var apk: java.io.File? = null
            var err: String? = null
            withContext(Dispatchers.IO) {
                try {
                    apk = AppUpdater(filesDir).download(
                        info,
                        onProgress = { p ->
                            val pct = if (p.total > 0) ((p.downloaded * 100) / p.total).toInt() else 0
                            mainHandler.post {
                                bar.text = if (p.total > 0) "正在下载 ${info.version} · $pct%" else "正在下载 ${info.version}…"
                            }
                        },
                    )
                } catch (t: Throwable) {
                    err = t.message ?: t.javaClass.simpleName
                }
            }
            updateBusy = false
            val file = apk
            if (file == null) {
                bar.text = "更新失败：${err ?: "未知错误"} · 点击重试"
                bar.setOnClickListener { startInAppUpdate(info) }
                return@launch
            }
            bar.text = "校验通过 · 点击安装 ${info.version}"
            val installIssue = withContext(Dispatchers.Main) {
                AppUpdateInstaller.install(this@MainActivity, file)
            }
            if (installIssue != null) {
                bar.text = installIssue
                bar.setOnClickListener {
                    AppUpdateInstaller.install(this@MainActivity, file)?.let { bar.text = it }
                }
            } else {
                bar.text = "正在安装 ${info.version}"
            }
        }
    }
}
