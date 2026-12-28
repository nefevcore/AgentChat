// ============================================================
// HostRegistryStateTest —— 多宿主注册表（cr-2154）与按宿主隔离状态
// （cr-2155）纯核心测试。
// ============================================================
package agentchat.noise

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class HostRegistryStateTest {

    private fun host(id: String, pub: String, port: Int = 0, last: Long = 0L) = HostRecord(
        id = id,
        corePubkey = pub,
        relayUrl = "wss://relay/$id",
        tlsPin = "pin-" + id,
        deviceId = "dev-" + id,
        scopes = listOf("read", "chat"),
        displayName = "PC-" + id,
        bridgePort = port,
        lastActiveAt = last,
        createdAt = 100L,
    )

    @Test
    fun deriveHostIdStableAndDistinct() {
        val a1 = HostRegistryCore.deriveHostId("pubkey-A")
        val a2 = HostRegistryCore.deriveHostId("pubkey-A")
        val b = HostRegistryCore.deriveHostId("pubkey-B")
        assertEquals(a1, a2)
        assertNotEquals(a1, b)
        assertTrue(a1.startsWith("host-"))
        assertEquals(17, a1.length)
    }

    @Test
    fun migrateLegacyOnceAndIdempotent() {
        val legacy = LegacyPairing(
            corePubkey = "core-pub-1",
            relayUrl = "wss://relay.example",
            tlsPin = "abc",
            deviceId = "dev-1",
            scopes = listOf("read"),
            bridgePort = 27182,
            deviceName = "MyPC",
        )
        val migrated = HostRegistryCore.migrateLegacy(legacy, HostRegistryData(), now = 1000L)
        assertEquals(1, migrated.hosts.size)
        assertEquals(migrated.hosts[0].id, migrated.activeHostId)
        assertEquals("dev-1", migrated.active()?.deviceId)
        assertEquals(27182, migrated.active()?.bridgePort)
        // 已有宿主 → 不重复迁入
        val again = HostRegistryCore.migrateLegacy(legacy.copy(corePubkey = "other"), migrated, now = 2000L)
        assertEquals(1, again.hosts.size)
        assertEquals(migrated.activeHostId, again.activeHostId)
        // 无 corePubkey → no-op
        assertEquals(0, HostRegistryCore.migrateLegacy(LegacyPairing(), HostRegistryData()).hosts.size)
    }

    @Test
    fun multiHostUpsertSelectRemoveFallback() {
        var data = HostRegistryData()
        val h1 = host("h1", "pub1", port = 27182, last = 100)
        val h2 = host("h2", "pub2", port = 27183, last = 200)
        data = HostRegistryCore.upsert(data, h1)
        data = HostRegistryCore.upsert(data, h2)
        assertEquals(2, data.hosts.size)
        // upsert 同 id 覆盖（幂等）
        data = HostRegistryCore.upsert(data, h1.copy(bridgePort = 30001))
        assertEquals(2, data.hosts.size)
        assertEquals(30001, data.get("h1")?.bridgePort)
        // select 更新 lastActiveAt 并切活跃
        data = HostRegistryCore.select(data, "h1")
        assertEquals("h1", data.activeHostId)
        assertTrue((data.get("h1")?.lastActiveAt ?: 0L) > 100L)
        // 不存在的 select 不变
        assertEquals(data, HostRegistryCore.select(data, "nope"))
        // 删除活跃 → 回落剩余最近活跃；删光 → active null
        data = HostRegistryCore.remove(data, "h1")
        assertEquals("h2", data.activeHostId)
        data = HostRegistryCore.remove(data, "h2")
        assertNull(data.activeHostId)
        assertTrue(data.hosts.isEmpty())
    }

    @Test
    fun uiOrderedByLastActiveDesc() {
        val data = HostRegistryData(
            activeHostId = "h1",
            hosts = listOf(host("h1", "p1", last = 100), host("h2", "p2", last = 300), host("h3", "p3", last = 200)),
        )
        assertEquals(listOf("h2", "h3", "h1"), HostRegistryCore.orderedForUi(data).map { it.id })
    }

    @Test
    fun encodeDecodeRoundtripAndTolerance() {
        val data = HostRegistryData(
            activeHostId = "h1",
            hosts = listOf(host("h1", "pub1", 27182, 500), host("h2", "pub2", 27183, 400)),
        )
        val json = HostRegistryCore.encode(data)
        val back = HostRegistryCore.decode(json)
        assertEquals(data, back)
        // 坏 JSON / 坏条目容忍
        assertEquals(HostRegistryData(), HostRegistryCore.decode("not json"))
        val partial = HostRegistryCore.decode("{\"hosts\":[{\"id\":\"h\",\"corePubkey\":\"p\"},{\"id\":\"bad\"}]}")
        assertEquals(1, partial.hosts.size)
        assertEquals(0, partial.hosts[0].bridgePort)
    }

    @Test
    fun hostStateWhitelistAndIsolation() {
        var v = emptyMap<String, String>()
        v = HostStateCore.set(v, "theme", "dark")!!
        v = HostStateCore.set(v, "lastConversationId", "pair:alpha|user")!!
        assertEquals("dark", HostStateCore.get(v, "theme"))
        // 未在白名单 / 超长值拒绝
        assertNull(HostStateCore.set(v, "apiKey", "secret"))
        assertNull(HostStateCore.set(v, "theme", "x".repeat(HostStateCore.MAX_VALUE_CHARS + 1)))
        assertNull(HostStateCore.get(v, "apiKey"))
        // 编码宽容：未登记键/坏值不入盘
        val encoded = HostStateCore.encode(mapOf("theme" to "light", "token" to "secret", "lastAgentId" to "a1"))
        assertFalse(encoded.contains("secret"))
        assertEquals(mapOf("theme" to "light", "lastAgentId" to "a1"), HostStateCore.decode(encoded))
        // remove
        assertEquals(mapOf("theme" to "dark"), HostStateCore.remove(v, "lastConversationId"))
        // 宿主隔离文件 key（路径穿越清洗）
        assertEquals("default", HostStateCore.safeHostKey(null))
        assertEquals("host-__", HostStateCore.safeHostKey("host-.."))
        assertEquals("host-___x", HostStateCore.safeHostKey("host-../x"))
        assertNotNull(HostStateCore.safeHostKey("host-abc_123"))
    }

    @Test
    fun nativeStateStoreIsolatesHostsAndPersists() {
        val dir = java.nio.file.Files.createTempDirectory("ac-state-test").toFile()
        try {
            val store = NativeStateStore(dir)
            assertTrue(store.set("host-a", "theme", "dark"))
            assertTrue(store.set("host-a", "lastConversationId", "pair:alpha|user"))
            assertTrue(store.set("host-b", "theme", "light"))
            // 按宿主隔离
            assertEquals("dark", store.get("host-a", "theme"))
            assertEquals("light", store.get("host-b", "theme"))
            assertNull(store.get("host-b", "lastConversationId"))
            // 重开实例仍可读（落盘）
            val store2 = NativeStateStore(dir)
            assertEquals("dark", store2.get("host-a", "theme"))
            assertEquals("pair:alpha|user", store2.get("host-a", "lastConversationId"))
            // 白名单拒绝
            assertFalse(store.set("host-a", "apiKey", "secret"))
            // 路径穿越宿主 id 落到安全文件
            assertTrue(store.set("../evil", "theme", "dark"))
            assertEquals("dark", store.get("../evil", "theme"))
            // remove / clearHost
            assertTrue(store.remove("host-a", "theme"))
            assertNull(store.get("host-a", "theme"))
            assertTrue(store.clearHost("host-a"))
            assertTrue(store.all("host-a").isEmpty())
        } finally {
            dir.deleteRecursively()
        }
    }
}
