// ============================================================
// HostStateCore —— 移动端关键状态按宿主隔离纯核心（cr-2155 / R9）
//
// 现状：主题/最近会话等用户状态留在 WebView localStorage（按 origin=端口
// 分区，端口回退/清数据即丢，且多宿主混住）。本文件定义按宿主 key 隔离的
// 结构化 KV 状态（宿主 key = HostRegistry 的 hostId）：纯 JSON 编解码、
// 键白名单、值长度上限；Android 持久化住 NativeStateStore（filesDir/state/
// <hostId>.json，原子写），经壳桥 state-get / state-set 暴露给前端。
//
// 键白名单：只收移动壳需要跨宿主保留的轻量偏好/定位——不落会话正文、token
// 等敏感或大宗内容（隐私红线）。
// ============================================================
package agentchat.noise

import com.google.gson.Gson
import com.google.gson.JsonObject

object HostStateCore {
    /** 允许落盘的键（白名单；未列出的 key 拒绝） */
    val ALLOWED_KEYS: Set<String> = setOf(
        "theme",              // system | light | dark
        "themeId",            // 色板主题 id
        "lastConversationId", // 最近选中会话
        "lastAgentId",        // 最近选中 Agent
        "notifyEnabled",      // 通知总开关
        "notifyHideContent",  // 锁屏隐藏内容
    )

    const val MAX_VALUE_CHARS = 2048

    private val gson = Gson()
    private val SAFE = Regex("[^0-9A-Za-z_-]")

    /** 宿主 id → 安全文件名片段（防路径穿越） */
    fun safeHostKey(hostId: String?): String {
        val raw = (hostId ?: "").ifEmpty { "default" }
        val clean = raw.replace(SAFE, "_").take(64)
        return clean.ifEmpty { "default" }
    }

    fun validateKey(key: String): Boolean = key in ALLOWED_KEYS

    fun validateValue(value: String): Boolean = value.length <= MAX_VALUE_CHARS

    fun get(values: Map<String, String>, key: String): String? =
        if (!validateKey(key)) null else values[key]

    /** 写入（未通过白名单/长度校验返回 null 并保持原值） */
    fun set(values: Map<String, String>, key: String, value: String): Map<String, String>? {
        if (!validateKey(key) || !validateValue(value)) return null
        return values + (key to value)
    }

    fun remove(values: Map<String, String>, key: String): Map<String, String> {
        if (!validateKey(key)) return values
        return values - key
    }

    fun encode(values: Map<String, String>): String {
        val o = JsonObject()
        for ((k, v) in values) {
            if (validateKey(k) && validateValue(v)) o.addProperty(k, v)
        }
        return gson.toJson(o)
    }

    fun decode(raw: String?): Map<String, String> {
        if (raw.isNullOrBlank()) return emptyMap()
        val o = runCatching { gson.fromJson(raw, JsonObject::class.java) }.getOrNull() ?: return emptyMap()
        val out = LinkedHashMap<String, String>()
        for ((k, v) in o.entrySet()) {
            if (!validateKey(k)) continue
            if (!v.isJsonPrimitive) continue
            val s = v.asString
            if (validateValue(s)) out[k] = s
        }
        return out
    }
}
