// ============================================================
// WireMuxTest —— 逻辑流协议纯逻辑测试（cr-2152）
// 帧编解码 / ready 世代守卫（旧世代丢弃）/ 流状态机（item/end/cancel）
// ============================================================
package agentchat.noise

import com.google.gson.JsonObject
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class WireMuxTest {

    @Test
    fun frameEncodeParseRoundtrip() {
        val raw = MuxProtocol.encode(
            MuxFrame(
                type = "mux/open",
                streamId = "s1",
                generation = 2,
                endpoint = "http/stream",
                payload = JsonObject().apply { addProperty("path", "/api/x") },
            ),
        )
        val f = MuxProtocol.parse(raw)
        assertNotNull(f)
        assertEquals("mux/open", f.type)
        assertEquals("s1", f.streamId)
        assertEquals(2, f.generation)
        assertEquals("http/stream", f.endpoint)
        assertEquals("/api/x", f.payload?.get("path")?.asString)
    }

    @Test
    fun parseIgnoresNonMuxFramesAndMalformed() {
        assertNull(MuxProtocol.parse(null))
        assertNull(MuxProtocol.parse("not json"))
        assertNull(MuxProtocol.parse("{\"type\":\"rpc/call\",\"data\":{}}"))
        assertNull(MuxProtocol.parse("{\"data\":{}}"))
    }

    @Test
    fun readyFrameAndGenerationGuard() {
        val ready = MuxProtocol.parse(MuxProtocol.ready(3, "c1", listOf("stream", "follow")))
        assertNotNull(ready)
        assertEquals("mux/ready", ready.type)
        assertEquals(MUX_PROTOCOL_VERSION, ready.protocol)
        assertEquals("c1", ready.clientId)
        assertEquals(3, ready.generation)
        assertEquals(listOf("stream", "follow"), ready.caps)

        val guard = MuxGenerationGuard()
        // ready 前数据帧一律不路由
        assertFalse(guard.accept(MuxFrame(type = "mux/item", streamId = "s1", generation = 3)))
        // ready 消费不入路由
        assertFalse(guard.accept(ready))
        assertTrue(guard.ready)
        assertEquals(3, guard.generation)
        // 当前世代路由；旧世代丢弃
        assertTrue(guard.accept(MuxFrame(type = "mux/item", streamId = "s1", generation = 3)))
        assertFalse(guard.accept(MuxFrame(type = "mux/item", streamId = "s1", generation = 2)))
        // 重复 ready 丢弃
        assertFalse(guard.accept(ready))
    }

    @Test
    fun protocolMismatchLeavesGuardUnready() {
        val guard = MuxGenerationGuard()
        val bad = MuxFrame(type = "mux/ready", protocol = 99, clientId = "c", generation = 1)
        assertFalse(guard.accept(bad))
        assertFalse(guard.ready)
        // supersede 后可重新等待新 ready
        val ok = MuxProtocol.parse(MuxProtocol.ready(1, "c2"))!!
        assertFalse(guard.accept(ok))
        assertTrue(guard.ready)
        guard.supersede()
        assertFalse(guard.ready)
    }

    @Test
    fun streamStateItemsEndCancel() {
        val sent = mutableListOf<MuxFrame>()
        val st = MuxStreamState("s1", "upload") { sent.add(it) }
        st.onItem(JsonObject().apply { addProperty("seq", 1) })
        st.onItem(JsonObject().apply { addProperty("seq", 2) })
        assertEquals(2, st.drain().size)
        assertEquals(0, st.drain().size)
        st.sendItem(JsonObject().apply { addProperty("chunk", "a") })
        st.end()
        assertEquals(listOf("mux/item", "mux/end"), sent.map { it.type })
        val st2 = MuxStreamState("s2", "download") { sent.add(it) }
        st2.cancel("user")
        assertTrue(st2.error?.startsWith("cancelled:") == true)
        assertEquals("mux/cancel", sent.last().type)
    }
}
