// ============================================================
// NativeStateStore —— 按宿主隔离的原生状态存储（cr-2155 / R9）
//
// 落盘：filesDir/state/<safeHostKey(hostId)>.json（HostStateCore 编码，
// 键白名单 + 值长度上限）；写入走 tmp → rename 原子替换；坏文件回落空表。
// 与 WebView localStorage 解耦（端口回退/清数据不丢），多宿主按 hostId 分区。
// 纯 JVM（java.io.File）——JVM 单测直测隔离/原子写/白名单。
// ============================================================
package agentchat.noise

import java.io.File

class NativeStateStore(private val baseDir: File) {
    private val stateDir: File get() = File(baseDir, "state")

    private fun fileOf(hostId: String?): File =
        File(stateDir, HostStateCore.safeHostKey(hostId) + ".json")

    @Synchronized
    fun all(hostId: String?): Map<String, String> {
        val f = fileOf(hostId)
        if (!f.isFile) return emptyMap()
        return HostStateCore.decode(runCatching { f.readText() }.getOrNull())
    }

    @Synchronized
    fun get(hostId: String?, key: String): String? = HostStateCore.get(all(hostId), key)

    @Synchronized
    fun set(hostId: String?, key: String, value: String): Boolean {
        val current = all(hostId)
        val next = HostStateCore.set(current, key, value) ?: return false
        return write(hostId, next)
    }

    @Synchronized
    fun remove(hostId: String?, key: String): Boolean {
        val current = all(hostId)
        val next = HostStateCore.remove(current, key)
        if (next == current) return false
        return write(hostId, next)
    }

    @Synchronized
    fun clearHost(hostId: String?): Boolean = fileOf(hostId).delete()

    private fun write(hostId: String?, values: Map<String, String>): Boolean {
        return runCatching {
            val dir = stateDir
            if (!dir.exists()) dir.mkdirs()
            val f = fileOf(hostId)
            val tmp = File(dir, f.name + ".tmp")
            tmp.writeText(HostStateCore.encode(values))
            if (f.exists()) f.delete()
            if (!tmp.renameTo(f)) {
                tmp.copyTo(f, overwrite = true)
                tmp.delete()
            }
            true
        }.getOrDefault(false)
    }
}
