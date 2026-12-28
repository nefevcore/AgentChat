// ============================================================
// UpdateCore 测试（cr-2147）：HTTPS 清单判据 / Range 断点续传 /
// sha256 校验接线 / 失败清残片 / 幂等复用。
// 本地 JDK HttpServer 模拟下载面（无外网依赖）。
// ============================================================
package agentchat.noise

import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer
import java.io.File
import java.net.InetSocketAddress
import java.nio.file.Files
import java.security.MessageDigest
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class UpdateCoreTest {

    private var server: HttpServer? = null

    @AfterTest
    fun tearDown() {
        server?.stop(0)
        server = null
    }

    private fun sha256Hex(bytes: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

    private fun tempDir(): File = Files.createTempDirectory("ac-update-test").toFile()

    private fun withServer(
        body: ByteArray,
        supportRange: Boolean = true,
        onRequest: (HttpExchange) -> Unit = {},
        handler: (Int) -> Unit,
    ) {
        val srv = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        srv.createContext("/app.apk") { ex ->
            onRequest(ex)
            val range = ex.requestHeaders.getFirst("Range")
            if (supportRange && range != null) {
                val start = range.removePrefix("bytes=").substringBefore('-').toIntOrNull() ?: 0
                if (start >= body.size) {
                    ex.sendResponseHeaders(416, -1)
                    ex.close()
                    return@createContext
                }
                val slice = body.copyOfRange(start, body.size)
                ex.responseHeaders.add("Content-Range", "bytes $start-${body.size - 1}/${body.size}")
                ex.sendResponseHeaders(206, slice.size.toLong())
                ex.responseBody.use { it.write(slice) }
            } else {
                ex.sendResponseHeaders(200, body.size.toLong())
                ex.responseBody.use { it.write(body) }
            }
        }
        srv.start()
        server = srv
        handler(srv.address.port)
    }

    private fun info(port: Int, body: ByteArray, sha: String = sha256Hex(body)) = VersionInfo(
        platform = "android",
        version = "1.0.2",
        versionCode = 1000002L,
        url = "http://127.0.0.1:$port/app.apk",
        sha256 = sha,
        size = body.size.toLong(),
    )

    @Test
    fun trustedManifestUrlRule() {
        assertTrue(isTrustedManifestUrl("https://raw.githubusercontent.com/x/AgentChat/main/manifest.json"))
        assertTrue(isTrustedManifestUrl("http://127.0.0.1:18080/manifest.json"))
        assertTrue(isTrustedManifestUrl("http://localhost:18080/m"))
        assertTrue(isTrustedManifestUrl("http://10.0.2.2:18080/m"))
        assertFalse(isTrustedManifestUrl("http://47.110.63.135/downloads/manifest.json"))
        assertFalse(isTrustedManifestUrl("ftp://example.com/m"))
        assertFalse(isTrustedManifestUrl(""))
    }

    @Test
    fun streamAndBytesSha256Consistency() {
        val bytes = "agentchat".toByteArray()
        assertEquals(
            "882408ee85dd7192492979c09515d2bd74535645550bd15efb06fc4c6f078754",
            sha256Hex(bytes),
        )
        assertTrue(verifySha256(bytes, sha256Hex(bytes)))
        assertTrue(verifySha256(bytes.inputStream(), sha256Hex(bytes)))
        assertFalse(verifySha256(bytes.inputStream(), "deadbeef"))
    }

    @Test
    fun fullDownloadVerifiesAndPromotes() {
        val body = ByteArray(300_000) { (it % 251).toByte() }
        withServer(body) { port ->
            val dir = tempDir()
            val v = info(port, body)
            val progress = mutableListOf<UpdateProgress>()
            val apk = AppUpdater(dir).download(v, onProgress = { progress.add(it) })
            assertTrue(apk.isFile)
            assertEquals(body.size.toLong(), apk.length())
            assertTrue(verifyFileSha256(apk, v.sha256))
            assertFalse(UpdateFiles.partFile(dir, v).exists())
            assertEquals(body.size.toLong(), progress.last().downloaded)
        }
    }

    @Test
    fun rangeResumeAppendsFromExistingPart() {
        val body = ByteArray(200_000) { (it % 199).toByte() }
        var seenRange: String? = null
        withServer(body, supportRange = true, onRequest = { ex ->
            seenRange = ex.requestHeaders.getFirst("Range")
        }) { port ->
            val dir = tempDir()
            val v = info(port, body)
            val part = UpdateFiles.partFile(dir, v)
            part.parentFile.mkdirs()
            part.writeBytes(body.copyOfRange(0, 12_345))
            val apk = AppUpdater(dir).download(v)
            assertEquals("bytes=12345-", seenRange)
            assertEquals(body.size.toLong(), apk.length())
            assertTrue(verifyFileSha256(apk, v.sha256))
        }
    }

    @Test
    fun shaMismatchDeletesPartAndFails() {
        val body = ByteArray(10_000) { 7 }
        withServer(body) { port ->
            val dir = tempDir()
            val v = info(port, body, sha = "0".repeat(64))
            assertFailsWith<UpdateException> { AppUpdater(dir).download(v) }
            assertFalse(UpdateFiles.partFile(dir, v).exists())
            assertFalse(UpdateFiles.finalFile(dir, v).exists())
        }
    }

    @Test
    fun verifiedFinalIsReusedWithoutNetwork() {
        val body = ByteArray(1_000) { 1 }
        var requests = 0
        withServer(body, onRequest = { requests += 1 }) { port ->
            val dir = tempDir()
            val v = info(port, body)
            val final = UpdateFiles.finalFile(dir, v)
            final.parentFile.mkdirs()
            final.writeBytes(body)
            val apk = AppUpdater(dir).download(v)
            assertEquals(final.absolutePath, apk.absolutePath)
            assertEquals(0, requests)
        }
    }

    @Test
    fun serverIgnoringRangeFallsBackToFullBody() {
        val body = ByteArray(80_000) { (it % 97).toByte() }
        withServer(body, supportRange = false) { port ->
            val dir = tempDir()
            val v = info(port, body)
            val part = UpdateFiles.partFile(dir, v)
            part.parentFile.mkdirs()
            part.writeBytes(body.copyOfRange(0, 100)) // 脏前置字节
            val apk = AppUpdater(dir).download(v)
            assertEquals(body.size.toLong(), apk.length())
            assertTrue(verifyFileSha256(apk, v.sha256))
        }
    }
}
