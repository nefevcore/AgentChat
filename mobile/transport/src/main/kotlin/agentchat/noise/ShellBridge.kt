// ============================================================
// ShellBridge —— 版本化移动壳桥契约（纯协议，JVM 可测）
//
// 背景（cr-2146）：壳（MainActivity）与 WebView 前端原先靠裸 window 全局
// + 三路高频 evaluateJavascript 轮询（ready 500ms / theme 1s / notify 1s）
// 通信，无版本协商、无能力声明、低端机争抢主线程。本文件收敛成统一 JSON
// 信封契约：
//   · 统一信封 {v, id, type, data}；
//   · web → native 同步调用（JS 经 window.AgentChatShell.post 发 JSON，
//     返回值即应答信封）：shell/handshake / shell/ready / shell/notify /
//     shell/theme / shell/open-update；
//   · native → web 推送：shell/event（event ∈ ready / theme / link-state /
//     lifecycle / back / notify / network），经 evaluateJavascript 调
//     window.__agentchatShellReceive(env)；
//   · 握手协商版本与能力集；不支持版本回 shell/error。
//
// 旧路径保留：window.__agentchatBootReady / __agentchatNotifyQueue /
// __agentchatBack 仍可使用（旧壳兼容与崩溃自愈 10s 兜底）。
// Android 侧实现（JavascriptInterface）见 android/ShellBridgeHost.kt。
// ============================================================
package agentchat.noise

import com.google.gson.Gson
import com.google.gson.JsonArray
import com.google.gson.JsonObject

/** 当前壳桥协议版本。破坏性变更递增；协商取双方交集的最大版本。 */
const val SHELL_BRIDGE_VERSION = 1

/** WebView 注入的 JS 接口名（window.AgentChatShell） */
const val SHELL_BRIDGE_CHANNEL = "AgentChatShell"

/** native → web 推送入口名（window.__agentchatShellReceive） */
const val SHELL_BRIDGE_RECEIVE = "__agentchatShellReceive"

/** web → native 合法调用类型白名单 */
val SHELL_WEB_CALL_TYPES: Set<String> = setOf(
    "shell/handshake",
    "shell/ready",
    "shell/notify",
    "shell/theme",
    "shell/open-update",
    // 原生按宿主隔离状态存储（cr-2155 / R9）：轻量偏好 KV（白名单见 HostStateCore）
    "shell/state-get",
    "shell/state-set",
)

/** native → web 合法事件名白名单 */
val SHELL_NATIVE_EVENTS: Set<String> = setOf(
    "ready",
    "theme",
    "link-state",
    "lifecycle",
    "back",
    "notify",
    "network",
)

/** 当前原生实现声明的能力集（随壳版本演进单调追加） */
val SHELL_NATIVE_CAPS: List<String> = listOf(
    "ready",
    "theme",
    "notify",
    "link-state",
    "lifecycle",
    "open-update",
)

/** 解析后的 web 调用信封 */
data class ShellCall(
    val v: Int,
    val id: String?,
    val type: String,
    val data: JsonObject,
)

object ShellBridgeProtocol {

    private val gson = Gson()

    /**
     * 解析 web → native 调用。格式坏 / 缺 type 返回 null；版本不在本端支持集
     * 时仍返回 ShellCall，由调用方回 shell/error（保留 id 以关联合成器）。
     */
    fun parseCall(raw: String?): ShellCall? {
        if (raw.isNullOrBlank()) return null
        return runCatching {
            val obj = gson.fromJson(raw, JsonObject::class.java) ?: return null
            val type = obj.get("type")?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isString }?.asString
                ?: return null
            val v = obj.get("v")?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isNumber }?.asInt ?: 0
            val id = obj.get("id")?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isString }?.asString
            val data = obj.get("data")?.takeIf { it.isJsonObject }?.asJsonObject ?: JsonObject()
            ShellCall(v, id, type, data)
        }.getOrNull()
    }

    /** 版本协商：取双方交集最大版本（无交集返回 null） */
    fun negotiate(peerVersions: List<Int>, nativeVersions: List<Int> = listOf(SHELL_BRIDGE_VERSION)): Int? {
        val native = nativeVersions.toSet()
        return peerVersions.filter { it in native }.maxOrNull()
    }

    fun encode(v: Int = SHELL_BRIDGE_VERSION, id: String?, type: String, data: JsonObject?): String {
        val o = JsonObject()
        o.addProperty("v", v)
        if (id != null) o.addProperty("id", id)
        o.addProperty("type", type)
        if (data != null) o.add("data", data)
        return gson.toJson(o)
    }

    fun handshakeAck(
        id: String?,
        version: Int,
        caps: List<String> = SHELL_NATIVE_CAPS,
        platform: String = "android",
        appVersion: String? = null,
        versionCode: Long? = null,
    ): String {
        val data = JsonObject()
        data.addProperty("version", version)
        data.add("caps", JsonArray().apply { caps.forEach { add(it) } })
        data.addProperty("platform", platform)
        if (appVersion != null) data.addProperty("appVersion", appVersion)
        if (versionCode != null) data.addProperty("versionCode", versionCode)
        return encode(SHELL_BRIDGE_VERSION, id, "shell/ack", data)
    }

    fun ack(id: String?): String {
        val data = JsonObject()
        data.addProperty("ok", true)
        return encode(SHELL_BRIDGE_VERSION, id, "shell/ack", data)
    }

    /** 状态读取应答：{ok:true,key,value?}（value 缺席 = 无值/键未设置） */
    fun stateAck(id: String?, key: String, value: String?): String {
        val data = JsonObject()
        data.addProperty("ok", true)
        data.addProperty("key", key)
        if (value != null) data.addProperty("value", value)
        return encode(SHELL_BRIDGE_VERSION, id, "shell/ack", data)
    }

    fun error(id: String?, code: String, message: String): String {
        val data = JsonObject()
        data.addProperty("code", code)
        data.addProperty("message", message)
        return encode(SHELL_BRIDGE_VERSION, id, "shell/error", data)
    }

    /** native → web 推送信封（事件名不在白名单返回 null） */
    fun event(eventName: String, payload: JsonObject = JsonObject()): String? {
        if (eventName !in SHELL_NATIVE_EVENTS) return null
        val data = JsonObject()
        data.addProperty("event", eventName)
        data.add("payload", payload)
        return encode(SHELL_BRIDGE_VERSION, null, "shell/event", data)
    }

    /** 通知载荷归一（title/body 长度截断——通知是轻量摘要，不承载长篇） */
    fun notifyPayload(title: String?, body: String?): Pair<String, String> {
        val t = (title ?: "AgentChat").take(120)
        val b = (body ?: "").take(240)
        return t to b
    }
}
