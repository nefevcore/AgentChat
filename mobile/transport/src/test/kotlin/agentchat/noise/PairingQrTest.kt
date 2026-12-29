// ============================================================
// PairingQrTest —— 配对链接解析/过期明确报错（cr-2162）
// ============================================================
package agentchat.noise

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNull
import kotlin.test.assertTrue

class PairingQrTest {

    private val pk = b64u(ByteArray(32) { (it + 1).toByte() })

    @Test
    fun parsesValidUriAndDecodesParams() {
        val uri = "agentchat://pair?v=1&relay=" +
            java.net.URLEncoder.encode("wss://47.110.63.135:8443", "UTF-8") +
            "&room=room-abc&pk=$pk&exp=2000000000000"
        val info = PairingQr.parse(uri, nowMs = 1000000000000)
        assertEquals("wss://47.110.63.135:8443", info.relayUrl)
        assertEquals("room-abc", info.roomId)
        assertEquals(pk, info.corePubkey)
        assertEquals(2000000000000L, info.expiresAt)
        assertNull(info.tlsPin)
    }

    @Test
    fun expiredUriReportsExplicitTime() {
        val uri = "agentchat://pair?v=1&relay=wss%3A%2F%2F47.110.63.135%3A8443&room=r&pk=$pk&exp=1000"
        val err = assertFailsWith<IllegalArgumentException> { PairingQr.parse(uri, nowMs = 2000) }
        assertTrue(err.message!!.contains("已过期"))
        assertTrue(err.message!!.contains("08:00:01") || err.message!!.contains("1970-01-01"))
    }

    @Test
    fun rejectsMissingOrMalformedFields() {
        assertFailsWith<IllegalArgumentException> { PairingQr.parse("https://example.com") }
        assertFailsWith<IllegalArgumentException> { PairingQr.parse("agentchat://pair?v=1&room=r&pk=$pk") }
        assertFailsWith<IllegalArgumentException> { PairingQr.parse("agentchat://pair?v=1&relay=http://x&room=r&pk=$pk") }
        assertFailsWith<IllegalArgumentException> { PairingQr.parse("agentchat://pair?v=1&relay=ws://x&pk=$pk") }
        assertFailsWith<IllegalArgumentException> { PairingQr.parse("agentchat://pair?v=1&relay=ws://x&room=r") }
        // 无 exp = 旧版链接，仍可接受
        val noExp = PairingQr.parse("agentchat://pair?v=1&relay=ws://x&room=r&pk=$pk")
        assertNull(noExp.expiresAt)
    }
}
