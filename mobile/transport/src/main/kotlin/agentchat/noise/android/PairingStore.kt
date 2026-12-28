// ============================================================
// PairingStore —— Android 侧配对/连接状态（cr-2154 多宿主重构）
//
// 持久化分工：
//   · HostRegistryStore（activeHostId + hosts[]）——每宿主一条
//     corePubkey/relayUrl/tlsPin/deviceId/scopes/displayName/bridgePort；
//   · 旧 SharedPreferences("agentchat.remote") 只保留设备级偏好：
//     deviceName / biometricLockEnabled（不随宿主切换）。
//
// 兼容：旧单宿主键在首次读取时经 HostRegistryCore.migrateLegacy 一次性
// 迁入注册表（幂等）；既有属性/方法（corePubkey/relayUrl/deviceId/scopes/
// bridgePort/savePairing/saveDevice/clearPairing）语义映射到**活跃宿主**，
// 调用方（RemoteSession/MainActivity）零改动。多宿主切换/列表 API 见
// listHosts/selectHost/removeHost（切换后需重启 RemoteSession 生效）。
// ============================================================
package agentchat.noise.android

import agentchat.noise.HostRecord
import agentchat.noise.HostRegistryCore
import agentchat.noise.HostRegistryData
import agentchat.noise.LegacyPairing
import android.content.Context

class PairingStore(context: Context) {
    private val appContext = context.applicationContext
    private val prefs = appContext.getSharedPreferences(LEGACY_PREFS, Context.MODE_PRIVATE)
    private val registry = HostRegistryStore(appContext)

    init {
        ensureMigrated()
    }

    private fun ensureMigrated() {
        synchronized(LOCK) {
            val data = registry.load()
            if (data.hosts.isNotEmpty()) return
            val legacy = LegacyPairing(
                corePubkey = prefs.getString("corePubkey", null),
                relayUrl = prefs.getString("relayUrl", null),
                tlsPin = prefs.getString("tlsPin", null),
                deviceId = prefs.getString("deviceId", null),
                scopes = prefs.getStringSet("scopes", emptySet())?.toList() ?: emptyList(),
                bridgePort = prefs.getInt("bridgePort", 0),
                deviceName = prefs.getString("deviceName", null),
            )
            val migrated = HostRegistryCore.migrateLegacy(legacy, data)
            if (migrated.hosts.isNotEmpty()) {
                registry.save(migrated)
                // 清旧单宿主键（设备级偏好保留）
                prefs.edit()
                    .remove("corePubkey").remove("relayUrl").remove("tlsPin")
                    .remove("deviceId").remove("scopes").remove("bridgePort")
                    .apply()
            }
        }
    }

    private fun load(): HostRegistryData = registry.load()

    private fun active(): HostRecord? = load().active()

    private fun updateActive(block: (HostRecord) -> HostRecord): HostRegistryData? {
        val data = load()
        val cur = data.active() ?: return null
        val next = HostRegistryCore.upsert(data, block(cur))
        registry.save(next)
        return next
    }

    // ---- 兼容旧 API（映射活跃宿主） ----

    var corePubkey: String?
        get() = active()?.corePubkey
        set(v) {
            if (v.isNullOrEmpty()) return
            savePairing(v, relayUrl ?: "", tlsPin)
        }

    var relayUrl: String?
        get() = active()?.relayUrl
        set(v) { updateActive { it.copy(relayUrl = v) } }

    /**
     * relay TLS 证书 sha256 pin（hex）。配对二维码带出、此后 KK 重连复用——
     * 堵 KCI 场景「relay 真伪无从验证」缺口。null = 部署方未配置，不校验。
     */
    var tlsPin: String?
        get() = active()?.tlsPin
        set(v) { updateActive { it.copy(tlsPin = v) } }

    /** 设备名（设备级偏好，不随宿主切换） */
    var deviceName: String
        get() = prefs.getString("deviceName", null) ?: android.os.Build.MODEL
        set(v) { prefs.edit().putString("deviceName", v).apply() }

    /**
     * 本机在活跃核心端的设备 id（dev-<rand>，配对确认时核心端下发）。
     * KK 重连房间号派生的必需输入——手机无从自算，故必须持久化。
     */
    var deviceId: String?
        get() = active()?.deviceId
        set(v) { updateActive { it.copy(deviceId = v) } }

    /** 核心端授予的权限档 */
    var scopes: List<String>
        get() = active()?.scopes ?: emptyList()
        set(v) { updateActive { it.copy(scopes = v) } }

    /**
     * 生物锁开关（默认开启 = 方案 A；用户可关闭 = 方案 B，自担丢机风险）。
     * 设备级偏好，存旧 SharedPreferences。
     */
    var biometricLockEnabled: Boolean
        get() = prefs.getBoolean("biometricLockEnabled", true)
        set(v) { prefs.edit().putBoolean("biometricLockEnabled", v).apply() }

    /**
     * 回环桥上次实际监听端口（按宿主隔离——每台电脑独立端口偏好；
     * 未配对的旧路径回落旧 prefs）。
     */
    var bridgePort: Int
        get() = active()?.bridgePort ?: prefs.getInt("bridgePort", 0)
        set(v) {
            val updated = updateActive { it.copy(bridgePort = v) }
            if (updated == null) prefs.edit().putInt("bridgePort", v).apply()
        }

    /** 配对完成标记（活跃宿主有核心端公钥即已配对） */
    val paired: Boolean get() = !active()?.corePubkey.isNullOrEmpty()

    /** 落 deviceId 与权限档（配对确认时）——写给活跃宿主 */
    fun saveDevice(deviceId: String, scopes: List<String>) {
        updateActive {
            it.copy(
                deviceId = deviceId,
                scopes = scopes,
                lastActiveAt = maxOf(it.lastActiveAt, System.currentTimeMillis()),
            )
        }
    }

    /** 新配对/重配对：按 corePubkey 派生 hostId upsert 并设为活跃宿主 */
    fun savePairing(corePubkey: String, relayUrl: String, tlsPin: String? = null) {
        val now = System.currentTimeMillis()
        registry.update { data ->
            val id = HostRegistryCore.deriveHostId(corePubkey)
            val existing = data.get(id)
            val host = HostRecord(
                id = id,
                corePubkey = corePubkey,
                relayUrl = relayUrl.takeIf { it.isNotEmpty() } ?: existing?.relayUrl,
                tlsPin = tlsPin?.takeIf { it.isNotEmpty() } ?: existing?.tlsPin,
                deviceId = existing?.deviceId,
                scopes = existing?.scopes ?: emptyList(),
                displayName = existing?.displayName ?: prefs.getString("deviceName", null),
                bridgePort = existing?.bridgePort ?: prefs.getInt("bridgePort", 0),
                lastActiveAt = now,
                createdAt = existing?.createdAt ?: now,
            )
            HostRegistryCore.upsert(data, host).copy(activeHostId = id)
        }
    }

    /** 解除当前活跃宿主（保留其他已配对宿主，活跃回落到最近活跃） */
    fun clearPairing() {
        registry.update { data ->
            val activeId = data.activeHostId
            if (activeId != null) HostRegistryCore.remove(data, activeId) else data
        }
        prefs.edit()
            .remove("corePubkey").remove("relayUrl").remove("tlsPin")
            .remove("deviceId").remove("scopes").remove("bridgePort")
            .apply()
    }

    // ---- 多宿主 API（R8） ----

    val activeHostId: String? get() = load().activeHostId

    fun listHosts(): List<HostRecord> = load().hosts

    /** 切换活跃宿主（返回是否成功；调用方需重启 RemoteSession 让新宿主生效） */
    fun selectHost(hostId: String): Boolean {
        val data = load()
        if (data.get(hostId) == null) return false
        registry.save(HostRegistryCore.select(data, hostId))
        return true
    }

    /** 移除指定宿主（活跃宿主被删时自动回落）；返回是否存在 */
    fun removeHost(hostId: String): Boolean {
        val data = load()
        if (data.get(hostId) == null) return false
        registry.save(HostRegistryCore.remove(data, hostId))
        return true
    }

    companion object {
        private const val LEGACY_PREFS = "agentchat.remote"
        private val LOCK = Any()
    }
}
