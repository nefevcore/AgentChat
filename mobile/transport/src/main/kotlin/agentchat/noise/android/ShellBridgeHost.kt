// ============================================================
// ShellBridgeHost —— 壳桥 Android 侧实现（cr-2146）
//
// WebView 通过 addJavascriptInterface 暴露 window.AgentChatShell.post(raw)：
// JS 同步调用返回应答信封（握手 / ack / error）；native → web 事件经
// evaluateJavascript 调 window.__agentchatShellReceive(env)。
// 协议纯逻辑住 agentchat.noise.ShellBridge.kt（JVM 可测），本类只做 Android
// 胶水：注入、线程切换、回调分发。
// ============================================================
package agentchat.noise.android

import agentchat.noise.SHELL_BRIDGE_CHANNEL
import agentchat.noise.SHELL_BRIDGE_RECEIVE
import agentchat.noise.SHELL_BRIDGE_VERSION
import agentchat.noise.SHELL_NATIVE_CAPS
import agentchat.noise.SHELL_WEB_CALL_TYPES
import agentchat.noise.ShellBridgeProtocol
import android.os.Handler
import android.os.Looper
import android.webkit.JavascriptInterface
import android.webkit.WebView
import com.google.gson.JsonObject

class ShellBridgeHost(
    private val appVersion: String,
    private val versionCode: Long,
    private val listener: Listener,
) {
    interface Listener {
        fun onShellReady()
        fun onShellTheme(dark: Boolean)
        fun onShellNotify(title: String, body: String, tag: String)
        fun onShellOpenUpdate()
        /** 按宿主隔离状态读取（cr-2155；白名单键，返回 null = 未设置） */
        fun onShellStateGet(key: String): String? = null
        /** 按宿主隔离状态写入（白名单/长度校验失败返回 false） */
        fun onShellStateSet(key: String, value: String): Boolean = false
    }

    @Volatile var negotiated: Boolean = false
        private set

    private val main = Handler(Looper.getMainLooper())
    private var webView: WebView? = null
    private var attached = false

    /** 绑定 WebView（幂等——addJavascriptInterface 只做一次） */
    fun attach(view: WebView) {
        webView = view
        if (attached) return
        attached = true
        view.addJavascriptInterface(this, SHELL_BRIDGE_CHANNEL)
    }

    /** JS → native 同步入口（JavascriptInterface 在 JavaBridge 线程回调） */
    @JavascriptInterface
    fun post(raw: String?): String {
        val call = ShellBridgeProtocol.parseCall(raw)
            ?: return ShellBridgeProtocol.error(null, "bad-request", "无法解析壳桥信封")
        if (call.v != SHELL_BRIDGE_VERSION) {
            return ShellBridgeProtocol.error(
                call.id,
                "unsupported-version",
                "壳桥协议版本不受支持：${call.v}（本端 $SHELL_BRIDGE_VERSION）",
            )
        }
        if (call.type !in SHELL_WEB_CALL_TYPES) {
            return ShellBridgeProtocol.error(call.id, "unknown-type", "未知壳桥调用：${call.type}")
        }
        return when (call.type) {
            "shell/handshake" -> handleHandshake(call)
            "shell/ready" -> {
                main.post { listener.onShellReady() }
                ShellBridgeProtocol.ack(call.id)
            }
            "shell/theme" -> {
                val dark = call.data.get("dark")?.takeIf { it.isJsonPrimitive }?.asBoolean ?: false
                main.post { listener.onShellTheme(dark) }
                ShellBridgeProtocol.ack(call.id)
            }
            "shell/notify" -> {
                val title = call.data.get("title")?.takeIf { it.isJsonPrimitive }?.asString
                val body = call.data.get("body")?.takeIf { it.isJsonPrimitive }?.asString
                val tag = call.data.get("tag")?.takeIf { it.isJsonPrimitive }?.asString ?: ""
                val (t, b) = ShellBridgeProtocol.notifyPayload(title, body)
                main.post { listener.onShellNotify(t, b, tag) }
                ShellBridgeProtocol.ack(call.id)
            }
            "shell/open-update" -> {
                main.post { listener.onShellOpenUpdate() }
                ShellBridgeProtocol.ack(call.id)
            }
            "shell/state-get" -> {
                val key = call.data.get("key")?.takeIf { it.isJsonPrimitive }?.asString ?: ""
                val value = listener.onShellStateGet(key)
                ShellBridgeProtocol.stateAck(call.id, key, value)
            }
            "shell/state-set" -> {
                val key = call.data.get("key")?.takeIf { it.isJsonPrimitive }?.asString ?: ""
                val value = call.data.get("value")?.takeIf { it.isJsonPrimitive }?.asString ?: ""
                if (listener.onShellStateSet(key, value)) ShellBridgeProtocol.ack(call.id)
                else ShellBridgeProtocol.error(call.id, "state-rejected", "状态键不在白名单或写入失败")
            }
            else -> ShellBridgeProtocol.error(call.id, "unknown-type", "未知壳桥调用：${call.type}")
        }
    }

    private fun handleHandshake(call: agentchat.noise.ShellCall): String {
        val arr = call.data.get("versions")?.takeIf { it.isJsonArray }?.asJsonArray
        val versions = arr?.mapNotNull { el ->
            el.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isNumber }?.asInt
        } ?: emptyList()
        val negotiatedVersion = ShellBridgeProtocol.negotiate(versions)
            ?: return ShellBridgeProtocol.error(
                call.id,
                "unsupported-version",
                "无共同壳桥协议版本：peer=$versions native=$SHELL_BRIDGE_VERSION",
            )
        negotiated = true
        return ShellBridgeProtocol.handshakeAck(
            call.id,
            negotiatedVersion,
            caps = SHELL_NATIVE_CAPS,
            platform = "android",
            appVersion = appVersion,
            versionCode = versionCode,
        )
    }

    /** native → web 事件推送（主线程调用；未绑定 WebView 时丢弃，桥重建后按需重发） */
    fun pushEvent(eventName: String, payload: JsonObject = JsonObject()) {
        val env = ShellBridgeProtocol.event(eventName, payload) ?: return
        val view = webView ?: return
        val js = "window.$SHELL_BRIDGE_RECEIVE && window.$SHELL_BRIDGE_RECEIVE($env)"
        if (Looper.myLooper() == Looper.getMainLooper()) {
            view.evaluateJavascript(js, null)
        } else {
            main.post { runCatching { view.evaluateJavascript(js, null) } }
        }
    }
}
