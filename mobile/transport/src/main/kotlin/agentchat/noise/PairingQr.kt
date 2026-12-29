// ============================================================
// PairingQr —— 配对链接解析与 TTL 校验（cr-2162）
//
// 纯函数（JVM 可测）：解析 agentchat://pair?v=1&relay=...&room=...&pk=...&exp=...
// 缺参数 / 协议非法 / 已过期给出明确中文错误（配对面 fail-loud，而非静默挂起）。
// ============================================================
package agentchat.noise

data class PairingQrInfo(
    val relayUrl: String,
    val roomId: String,
    val corePubkey: String,
    val tlsPin: String?,
    val expiresAt: Long?,
)

object PairingQr {

    private fun parseQuery(uri: String): Map<String, String> =
        uri.substringAfter("?", "").split("&").filter { it.isNotEmpty() }.associate {
            val i = it.indexOf('=')
            if (i < 0) it to ""
            else it.take(i) to java.net.URLDecoder.decode(it.substring(i + 1), "UTF-8")
        }

    fun parse(uri: String, nowMs: Long = System.currentTimeMillis()): PairingQrInfo {
        val raw = uri.trim()
        if (!raw.startsWith("agentchat://pair")) {
            throw IllegalArgumentException("不是 AgentChat 配对链接（应以 agentchat://pair 开头）")
        }
        val kv = parseQuery(raw)
        val relayUrl = kv["relay"]?.takeIf { it.isNotBlank() }
            ?: throw IllegalArgumentException("配对链接缺 relay 参数")
        if (!relayUrl.startsWith("ws://") && !relayUrl.startsWith("wss://")) {
            throw IllegalArgumentException("配对链接 relay 地址非法（须 ws:// 或 wss://）：$relayUrl")
        }
        val roomId = kv["room"]?.takeIf { it.isNotBlank() }
            ?: throw IllegalArgumentException("配对链接缺 room 参数")
        val corePubkey = kv["pk"]?.takeIf { it.isNotBlank() }
            ?: throw IllegalArgumentException("配对链接缺 pk 参数")
        runCatching { unb64u(corePubkey) }.getOrElse {
            throw IllegalArgumentException("配对链接 pk 参数非法（base64url 解码失败）")
        }
        val expiresAt = kv["exp"]?.toLongOrNull()
        if (expiresAt != null && nowMs > expiresAt) {
            val fmt = java.text.SimpleDateFormat("yyyy-MM-dd HH:mm:ss", java.util.Locale.CHINA).apply {
                timeZone = java.util.TimeZone.getTimeZone("Asia/Shanghai")
            }
            throw IllegalArgumentException(
                "配对邀请已过期（失效时间 ${fmt.format(java.util.Date(expiresAt))}）——请重新生成二维码/链接",
            )
        }
        return PairingQrInfo(
            relayUrl = relayUrl,
            roomId = roomId,
            corePubkey = corePubkey,
            tlsPin = kv["pin"]?.takeIf { it.isNotBlank() },
            expiresAt = expiresAt,
        )
    }
}
