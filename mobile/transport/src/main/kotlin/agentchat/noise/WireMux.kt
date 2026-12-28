// ============================================================
// WireMux —— 移动端逻辑流协议纯逻辑（cr-2152 分层：Mux 层 Kotlin 镜像）
//
// 与 packages/ac-wire-mux（TS）同帧形：
//   mux/ready {protocol, clientId, generation, caps}
//   mux/open  {streamId, endpoint, payload}
//   mux/item  {streamId, payload}
//   mux/end   {streamId}
//   mux/cancel{streamId, reason}
//   mux/error {streamId, code, message}
// 本文件只做纯协议/世代守卫（JVM 可测）；网络收发由 LoopbackBridge/Relay 承载。
// ============================================================
package agentchat.noise

import com.google.gson.Gson
import com.google.gson.JsonArray
import com.google.gson.JsonObject

const val MUX_PROTOCOL_VERSION = 1

data class MuxFrame(
    val type: String,
    val streamId: String? = null,
    val generation: Int? = null,
    val endpoint: String? = null,
    val payload: JsonObject? = null,
    val code: String? = null,
    val message: String? = null,
    val protocol: Int? = null,
    val clientId: String? = null,
    val caps: List<String> = emptyList(),
)

object MuxProtocol {
    private val gson = Gson()

    fun encode(frame: MuxFrame): String {
        val data = JsonObject()
        frame.streamId?.let { data.addProperty("streamId", it) }
        frame.endpoint?.let { data.addProperty("endpoint", it) }
        frame.payload?.let { data.add("payload", it) }
        frame.code?.let { data.addProperty("code", it) }
        frame.message?.let { data.addProperty("message", it) }
        frame.protocol?.let { data.addProperty("protocol", it) }
        frame.clientId?.let { data.addProperty("clientId", it) }
        if (frame.caps.isNotEmpty()) {
            data.add("caps", JsonArray().apply { frame.caps.forEach { add(it) } })
        }
        val o = JsonObject()
        o.addProperty("type", frame.type)
        o.add("data", data)
        frame.generation?.let { o.addProperty("generation", it) }
        return gson.toJson(o)
    }

    fun parse(raw: String?): MuxFrame? {
        if (raw.isNullOrBlank()) return null
        return runCatching {
            val o = gson.fromJson(raw, JsonObject::class.java) ?: return null
            val type = o.get("type")?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isString }?.asString
                ?: return null
            if (!type.startsWith("mux/")) return null
            val data = o.get("data")?.takeIf { it.isJsonObject }?.asJsonObject ?: JsonObject()
            val caps = data.get("caps")?.takeIf { it.isJsonArray }?.asJsonArray
                ?.mapNotNull { it.takeIf { c -> c.isJsonPrimitive && c.asJsonPrimitive.isString }?.asString }
                ?: emptyList()
            MuxFrame(
                type = type,
                streamId = data.str("streamId"),
                generation = o.get("generation")?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isNumber }?.asInt,
                endpoint = data.str("endpoint"),
                payload = data.get("payload")?.takeIf { it.isJsonObject }?.asJsonObject,
                code = data.str("code"),
                message = data.str("message"),
                protocol = data.get("protocol")?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isNumber }?.asInt,
                clientId = data.str("clientId"),
                caps = caps,
            )
        }.getOrNull()
    }

    fun ready(generation: Int, clientId: String, caps: List<String> = listOf("stream", "follow")): String =
        encode(MuxFrame(type = "mux/ready", protocol = MUX_PROTOCOL_VERSION, clientId = clientId, generation = generation, caps = caps))

    private fun JsonObject.str(key: String): String? =
        get(key)?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isString }?.asString?.takeIf { it.isNotEmpty() }
}

/**
 * 连接世代守卫：ready 之前只接受 mux/ready；ready 后旧世代帧一律丢弃
 * （frame.generation < current generation → false）。
 */
class MuxGenerationGuard {
    var ready: Boolean = false
        private set
    var generation: Int = 0
        private set
    var caps: List<String> = emptyList()
        private set
    var clientId: String = ""
        private set

    /** 处理一帧；返回 null = 该帧已被消费/丢弃（不应再进流路由） */
    fun accept(frame: MuxFrame): Boolean {
        if (frame.type == "mux/ready") {
            if (ready) return false
            if (frame.protocol != MUX_PROTOCOL_VERSION) return false
            generation = frame.generation ?: (generation + 1)
            clientId = frame.clientId ?: ""
            caps = frame.caps
            ready = true
            return false
        }
        if (!ready) return false
        val g = frame.generation
        if (g != null && g < generation) return false
        return true
    }

    /** 换代重连：清空 ready 状态，等新 ready 落定新世代 */
    fun supersede() {
        ready = false
    }
}

/** 逻辑流状态机（单流，接收侧 item/end/error 队列；发送侧经回调上行） */
class MuxStreamState(
    val streamId: String,
    val endpoint: String,
    private val send: (MuxFrame) -> Unit,
) {
    val items = ArrayDeque<JsonObject>()
    var ended: Boolean = false
        private set
    var error: String? = null
        private set
    private var closed = false

    fun onItem(payload: JsonObject?) {
        if (ended || error != null) return
        items.addLast(payload ?: JsonObject())
    }

    fun onEnd() { ended = true }

    fun onError(code: String?, message: String?) {
        if (error == null) error = (code ?: "protocol") + ":" + (message ?: "error")
    }

    fun sendItem(payload: JsonObject) {
        if (closed || ended) throw IllegalStateException("mux stream closed")
        send(MuxFrame(type = "mux/item", streamId = streamId, payload = payload))
    }

    fun end() {
        if (closed) return
        closed = true
        send(MuxFrame(type = "mux/end", streamId = streamId))
    }

    fun cancel(reason: String = "cancelled") {
        if (closed) return
        closed = true
        runCatching { send(MuxFrame(type = "mux/cancel", streamId = streamId, message = reason)) }
        if (error == null) error = "cancelled:" + reason
    }

    fun drain(): List<JsonObject> {
        val out = items.toList()
        items.clear()
        return out
    }
}
