// ============================================================
// HostRegistryStore —— 多宿主注册表 Android 持久化（cr-2154 / R8）
// SharedPreferences 单键 JSON（HostRegistryCore 编解码）；读写经全局锁串行。
// ============================================================
package agentchat.noise.android

import agentchat.noise.HostRegistryCore
import agentchat.noise.HostRegistryData
import android.content.Context

class HostRegistryStore(context: Context) {
    private val prefs = context.getSharedPreferences("agentchat.remote.registry", Context.MODE_PRIVATE)

    fun load(): HostRegistryData = synchronized(LOCK) {
        HostRegistryCore.decode(prefs.getString(KEY, null))
    }

    fun save(data: HostRegistryData) {
        synchronized(LOCK) {
            prefs.edit().putString(KEY, HostRegistryCore.encode(data)).apply()
        }
    }

    fun update(block: (HostRegistryData) -> HostRegistryData): HostRegistryData = synchronized(LOCK) {
        val next = block(load())
        prefs.edit().putString(KEY, HostRegistryCore.encode(next)).apply()
        next
    }

    companion object {
        private const val KEY = "data"
        private val LOCK = Any()
    }
}
