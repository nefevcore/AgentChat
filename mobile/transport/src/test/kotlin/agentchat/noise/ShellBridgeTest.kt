// ============================================================
// ShellBridge 契约测试（cr-2146）：版本化信封 / 版本协商 / 事件白名单 /
// 握手握手应答 / 通知载荷截断。
// ============================================================
package agentchat.noise

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class ShellBridgeTest {

    @Test
    fun parseAndEncodeRoundtrip() {
        val raw = ShellBridgeProtocol.encode(
            id = "web-1",
            type = "shell/notify",
            data = com.google.gson.JsonObject().apply {
                addProperty("title", "甲")
                addProperty("body", "乙")
                addProperty("tag", "pair:alpha|user")
            },
        )
        val call = ShellBridgeProtocol.parseCall(raw)
        assertNotNull(call)
        assertEquals(SHELL_BRIDGE_VERSION, call.v)
        assertEquals("web-1", call.id)
        assertEquals("shell/notify", call.type)
        assertEquals("甲", call.data.get("title").asString)
    }

    @Test
    fun parseRejectsMalformed() {
        assertNull(ShellBridgeProtocol.parseCall(null))
        assertNull(ShellBridgeProtocol.parseCall(""))
        assertNull(ShellBridgeProtocol.parseCall("not json"))
        assertNull(ShellBridgeProtocol.parseCall("{}"))
        assertNull(ShellBridgeProtocol.parseCall("{\"v\":1}"))
        // 损坏信封仍返回 null；缺 v 按 0 处理（协议版本不匹配由 host 回 error）
        val missingV = ShellBridgeProtocol.parseCall("{\"type\":\"shell/ready\"}")
        assertNotNull(missingV)
        assertEquals(0, missingV.v)
    }

    @Test
    fun versionNegotiation() {
        assertEquals(1, ShellBridgeProtocol.negotiate(listOf(1)))
        assertEquals(1, ShellBridgeProtocol.negotiate(listOf(0, 1, 2)))
        assertNull(ShellBridgeProtocol.negotiate(listOf(2, 3)))
        assertNull(ShellBridgeProtocol.negotiate(emptyList()))
    }

    @Test
    fun handshakeAckShape() {
        val raw = ShellBridgeProtocol.handshakeAck(
            id = "h1",
            version = 1,
            caps = SHELL_NATIVE_CAPS,
            appVersion = "0.1.0",
            versionCode = 1000L,
        )
        val call = ShellBridgeProtocol.parseCall(raw)
        assertNotNull(call)
        assertEquals("shell/ack", call.type)
        assertEquals("h1", call.id)
        assertEquals(1, call.data.get("version").asInt)
        assertTrue(call.data.getAsJsonArray("caps").map { it.asString }.contains("notify"))
        assertEquals("0.1.0", call.data.get("appVersion").asString)
        assertEquals(1000L, call.data.get("versionCode").asLong)
    }

    @Test
    fun errorEnvelope() {
        val call = ShellBridgeProtocol.parseCall(ShellBridgeProtocol.error("x1", "unsupported-version", "bad"))
        assertNotNull(call)
        assertEquals("shell/error", call.type)
        assertEquals("x1", call.id)
        assertEquals("unsupported-version", call.data.get("code").asString)
    }

    @Test
    fun nativeEventWhitelist() {
        assertNotNull(ShellBridgeProtocol.event("ready"))
        assertNotNull(ShellBridgeProtocol.event("link-state"))
        assertNotNull(ShellBridgeProtocol.event("lifecycle"))
        assertNull(ShellBridgeProtocol.event("not-allowed"))
        val parsed = ShellBridgeProtocol.parseCall(
            ShellBridgeProtocol.event("theme", com.google.gson.JsonObject().apply { addProperty("dark", true) })!!
        )
        assertEquals("shell/event", parsed!!.type)
        assertEquals("theme", parsed.data.get("event").asString)
        assertTrue(parsed.data.getAsJsonObject("payload").get("dark").asBoolean)
    }

    @Test
    fun stateCallsAndStateAck() {
        assertTrue("shell/state-get" in SHELL_WEB_CALL_TYPES)
        assertTrue("shell/state-set" in SHELL_WEB_CALL_TYPES)
        val ack = ShellBridgeProtocol.parseCall(ShellBridgeProtocol.stateAck("s1", "theme", "dark"))
        assertNotNull(ack)
        assertEquals("shell/ack", ack.type)
        assertEquals("theme", ack.data.get("key").asString)
        assertEquals("dark", ack.data.get("value").asString)
        val missing = ShellBridgeProtocol.parseCall(ShellBridgeProtocol.stateAck("s2", "x", null))
        assertNotNull(missing)
        assertTrue(!missing.data.has("value"))
    }

    @Test
    fun notifyPayloadClipsLength() {
        val (t, b) = ShellBridgeProtocol.notifyPayload("x".repeat(200), "y".repeat(400))
        assertEquals(120, t.length)
        assertEquals(240, b.length)
        val (dt, db) = ShellBridgeProtocol.notifyPayload(null, null)
        assertEquals("AgentChat", dt)
        assertEquals("", db)
    }
}
