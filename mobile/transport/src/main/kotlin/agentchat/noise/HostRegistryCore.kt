// ============================================================
// HostRegistryCore —— 多宿主注册表纯核心（cr-2154 / R8）
//
// 现状（P0 前）：PairingStore 只有一套 corePubkey/relayUrl/deviceId，
// 无法在多台电脑间切换，也无法按宿主隔离端口/状态。本文件把「宿主条目
// + 活跃宿主」做成纯状态机（JVM 可测）；Android 持久化住 HostRegistryStore。
//
// 关键语义：
//   · hostId 由 corePubkey 稳定派生（host-<sha256 前 12>）——同一台核心端
//     重复配对落同一条（幂等 upsert）；
//   · 旧单宿主 PairingStore 键 → migrateLegacy 一次性迁入；
//   · remove 活跃宿主 → 自动回落到最近活跃（lastActiveAt 最大）的剩余条目；
//   · bridgePort 按宿主隔离（每个宿主独立回环桥端口偏好）。
// ============================================================
package agentchat.noise

import com.google.gson.Gson
import com.google.gson.GsonBuilder
import com.google.gson.JsonArray
import com.google.gson.JsonObject
import java.security.MessageDigest

data class HostRecord(
    val id: String,
    val corePubkey: String,
    val relayUrl: String? = null,
    val tlsPin: String? = null,
    val deviceId: String? = null,
    val scopes: List<String> = emptyList(),
    val displayName: String? = null,
    val bridgePort: Int = 0,
    val lastActiveAt: Long = 0L,
    val createdAt: Long = 0L,
)

data class HostRegistryData(
    val activeHostId: String? = null,
    val hosts: List<HostRecord> = emptyList(),
) {
    fun active(): HostRecord? = hosts.firstOrNull { it.id == activeHostId }
    fun get(id: String): HostRecord? = hosts.firstOrNull { it.id == id }
}

/** 旧 PairingStore 单宿主偏好（迁移输入） */
data class LegacyPairing(
    val corePubkey: String? = null,
    val relayUrl: String? = null,
    val tlsPin: String? = null,
    val deviceId: String? = null,
    val scopes: List<String> = emptyList(),
    val bridgePort: Int = 0,
    val deviceName: String? = null,
)

object HostRegistryCore {

    private val gson: Gson = GsonBuilder().disableHtmlEscaping().create()

    /** 稳定 hostId：corePubkey 的 sha256 前 12 hex（同一核心端幂等） */
    fun deriveHostId(corePubkey: String): String {
        val md = MessageDigest.getInstance("SHA-256")
        val hex = md.digest(corePubkey.toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(it) }
        return "host-" + hex.take(12)
    }

    fun upsert(data: HostRegistryData, host: HostRecord): HostRegistryData {
        val idx = data.hosts.indexOfFirst { it.id == host.id }
        val hosts = if (idx >= 0) {
            data.hosts.toMutableList().also { it[idx] = host }
        } else {
            data.hosts + host
        }
        return data.copy(hosts = hosts)
    }

    fun select(data: HostRegistryData, hostId: String): HostRegistryData {
        if (data.get(hostId) == null) return data
        val host = data.get(hostId)!!
        return upsert(data, host.copy(lastActiveAt = maxOf(host.lastActiveAt, System.currentTimeMillis())))
            .copy(activeHostId = hostId)
    }

    fun remove(data: HostRegistryData, hostId: String): HostRegistryData {
        val hosts = data.hosts.filterNot { it.id == hostId }
        val active = if (data.activeHostId == hostId) {
            hosts.maxByOrNull { it.lastActiveAt }?.id
        } else data.activeHostId
        return HostRegistryData(activeHostId = active, hosts = hosts)
    }

    /** 旧单宿主 → 注册表（已有宿主时 no-op；无 corePubkey 时 no-op） */
    fun migrateLegacy(legacy: LegacyPairing, existing: HostRegistryData = HostRegistryData(), now: Long = System.currentTimeMillis()): HostRegistryData {
        if (existing.hosts.isNotEmpty()) return existing
        val pub = legacy.corePubkey?.takeIf { it.isNotEmpty() } ?: return existing
        val id = deriveHostId(pub)
        val host = HostRecord(
            id = id,
            corePubkey = pub,
            relayUrl = legacy.relayUrl?.takeIf { it.isNotEmpty() },
            tlsPin = legacy.tlsPin?.takeIf { it.isNotEmpty() },
            deviceId = legacy.deviceId?.takeIf { it.isNotEmpty() },
            scopes = legacy.scopes,
            displayName = legacy.deviceName?.takeIf { it.isNotEmpty() },
            bridgePort = legacy.bridgePort,
            lastActiveAt = now,
            createdAt = now,
        )
        return HostRegistryData(activeHostId = id, hosts = listOf(host))
    }

    /** 宿主列表展示序（最近活跃在前；cr-2157 原生宿主选择 UI 消费） */
    fun orderedForUi(data: HostRegistryData): List<HostRecord> =
        data.hosts.sortedByDescending { it.lastActiveAt }

    /** 测试/诊断用快照说明 */
    fun summary(data: HostRegistryData): String {
        val active = data.activeHostId ?: "(none)"
        return "hosts=${data.hosts.size} active=$active"
    }

    fun encode(data: HostRegistryData): String {
        val o = JsonObject()
        data.activeHostId?.let { o.addProperty("activeHostId", it) }
        val arr = JsonArray()
        for (h in data.hosts) {
            val ho = JsonObject()
            ho.addProperty("id", h.id)
            ho.addProperty("corePubkey", h.corePubkey)
            h.relayUrl?.let { ho.addProperty("relayUrl", it) }
            h.tlsPin?.let { ho.addProperty("tlsPin", it) }
            h.deviceId?.let { ho.addProperty("deviceId", it) }
            ho.add("scopes", JsonArray().apply { h.scopes.forEach { add(it) } })
            h.displayName?.let { ho.addProperty("displayName", it) }
            ho.addProperty("bridgePort", h.bridgePort)
            ho.addProperty("lastActiveAt", h.lastActiveAt)
            ho.addProperty("createdAt", h.createdAt)
            arr.add(ho)
        }
        o.add("hosts", arr)
        return gson.toJson(o)
    }

    /** 解码：坏条目跳过、字段缺失回落缺省（外部/旧版本存储宽容） */
    fun decode(raw: String?): HostRegistryData {
        if (raw.isNullOrBlank()) return HostRegistryData()
        val o = runCatching { gson.fromJson(raw, JsonObject::class.java) }.getOrNull() ?: return HostRegistryData()
        val active = o.get("activeHostId")?.takeIf { it.isJsonPrimitive }?.asString
        val hosts = ArrayList<HostRecord>()
        val arr = o.get("hosts")?.takeIf { it.isJsonArray }?.asJsonArray
        if (arr != null) {
            for (el in arr) {
                val ho = el.takeIf { it.isJsonObject }?.asJsonObject ?: continue
                val id = ho.get("id")?.takeIf { it.isJsonPrimitive }?.asString ?: continue
                val pub = ho.get("corePubkey")?.takeIf { it.isJsonPrimitive }?.asString ?: continue
                val scopes = ho.get("scopes")?.takeIf { it.isJsonArray }?.asJsonArray
                    ?.mapNotNull { s -> s.takeIf { it.isJsonPrimitive }?.asString } ?: emptyList()
                hosts.add(
                    HostRecord(
                        id = id,
                        corePubkey = pub,
                        relayUrl = ho.get("relayUrl")?.takeIf { it.isJsonPrimitive }?.asString,
                        tlsPin = ho.get("tlsPin")?.takeIf { it.isJsonPrimitive }?.asString,
                        deviceId = ho.get("deviceId")?.takeIf { it.isJsonPrimitive }?.asString,
                        scopes = scopes,
                        displayName = ho.get("displayName")?.takeIf { it.isJsonPrimitive }?.asString,
                        bridgePort = ho.get("bridgePort")?.takeIf { it.isJsonPrimitive }?.asInt ?: 0,
                        lastActiveAt = ho.get("lastActiveAt")?.takeIf { it.isJsonPrimitive }?.asLong ?: 0L,
                        createdAt = ho.get("createdAt")?.takeIf { it.isJsonPrimitive }?.asLong ?: 0L,
                    ),
                )
            }
        }
        return HostRegistryData(activeHostId = active, hosts = hosts)
    }
}
