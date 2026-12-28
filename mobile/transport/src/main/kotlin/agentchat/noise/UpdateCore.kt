// ============================================================
// UpdateCore —— 应用内更新下载/校验纯逻辑（cr-2147）
//
// 方案 §4.6 信任锚闭环：
//   · 清单（含 sha256/size/url）从 HTTPS 可信源取（VersionCheck.kt）；
//   · 应用内下载到 filesDir/updates/<versionCode>-<version>.apk.part，
//     支持 HTTP Range 断点续传（.part 已有字节作为 Range 起点；206 追加、
//     200 整包覆盖、416 丢弃重来）；
//   · 落地前用 verifySha256 校验字节（工厂直连：verifySha256 不再是孤岛）；
//   · 「version + 文件名 + sha256」绑定为同一份 VersionInfo 传入，校验失败
//     即删 .part 防污染，下次整包重下；最终文件校验通过后幂等复用。
//
// 纯 JVM（OkHttp + java.io），不依赖 Android API——JVM 单测直跑。
// ============================================================
package agentchat.noise

import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.io.InputStream
import java.security.MessageDigest
import java.util.concurrent.TimeUnit

/** 更新下载/校验错误（retryable = 可重试；sha 失败/网络抖动可重试） */
class UpdateException(message: String, val retryable: Boolean = true) : Exception(message)

/** 下载进度（downloaded = 当前 .part 字节数；total = 期望总字节数，0 = 未知） */
data class UpdateProgress(val downloaded: Long, val total: Long)

/** 更新目录与文件命名（纯函数） */
object UpdateFiles {
    /** 更新工作目录（App 私有 filesDir/updates） */
    fun updatesDir(baseDir: File): File = File(baseDir, "updates")

    /** 文件名只取白名单字符——version 来自外部清单，不得拼路径穿越 */
    fun safeVersionTag(version: String): String =
        version.replace(Regex("[^0-9A-Za-z._-]"), "_").ifEmpty { "unknown" }

    fun partFile(baseDir: File, info: VersionInfo): File =
        File(updatesDir(baseDir), "${info.versionCode}-${safeVersionTag(info.version)}.apk.part")

    fun finalFile(baseDir: File, info: VersionInfo): File =
        File(updatesDir(baseDir), "${info.versionCode}-${safeVersionTag(info.version)}.apk")
}

/** 版本清单 URL 信任判据：HTTPS；本地联调 loopback HTTP 显式放行 */
fun isTrustedManifestUrl(url: String): Boolean {
    val u = url.trim().lowercase()
    if (u.startsWith("https://")) return true
    if (!u.startsWith("http://")) return false
    val host = u.removePrefix("http://").substringBefore('/').substringBefore(':')
    return host == "127.0.0.1" || host == "localhost" || host == "10.0.2.2"
}

/** 流式 sha256 校验（生产路径：不把整个 APK 读进内存） */
fun verifySha256(input: InputStream, expectedHex: String): Boolean {
    val md = MessageDigest.getInstance("SHA-256")
    val buf = ByteArray(64 * 1024)
    while (true) {
        val n = input.read(buf)
        if (n < 0) break
        if (n > 0) md.update(buf, 0, n)
    }
    val hex = md.digest().joinToString("") { "%02x".format(it) }
    return hex.equals(expectedHex, ignoreCase = true)
}

/** 文件 sha256 校验（委托 verifySha256 流式口径） */
fun verifyFileSha256(file: File, expectedHex: String): Boolean =
    file.isFile && file.inputStream().use { verifySha256(it, expectedHex) }

/** 校验最终文件：存在 + 尺寸匹配 + sha256 匹配（幂等复用判据） */
fun isVerifiedApk(file: File, info: VersionInfo): Boolean {
    if (!file.isFile) return false
    if (info.size > 0 && file.length() != info.size) return false
    return verifyFileSha256(file, info.sha256)
}

/**
 * 应用内更新下载器。
 *
 * @param baseDir filesDir（下载落 baseDir/updates/）
 * @param client 可注入测试 client
 */
class AppUpdater(
    private val baseDir: File,
    private val client: OkHttpClient = defaultClient(),
) {
    /**
     * 下载并校验。返回已校验的 APK 文件；失败抛 UpdateException。
     * 幂等：最终文件已存在且校验通过则跳过下载直接返回。
     */
    fun download(
        info: VersionInfo,
        onProgress: (UpdateProgress) -> Unit = {},
        isCancelled: () -> Boolean = { false },
    ): File {
        if (info.sha256.isBlank()) throw UpdateException("清单缺少 sha256，拒绝下载", retryable = false)
        if (!isTrustedManifestUrl(info.url) && !info.url.startsWith("https://")) {
            // 下载面允许 HTTP（字节由清单 sha256 锁定——HTTPS 信任锚 + HTTP 下载面）
            // 但仅限已显式放行的明文域；此处只拒绝无法解析的 scheme。
            if (!info.url.startsWith("http://")) throw UpdateException("下载地址协议不受支持: ${info.url}", retryable = false)
        }
        UpdateFiles.updatesDir(baseDir).mkdirs()
        val finalFile = UpdateFiles.finalFile(baseDir, info)
        if (isVerifiedApk(finalFile, info)) return finalFile
        val part = UpdateFiles.partFile(baseDir, info)

        var lastError: Throwable? = null
        for (attempt in 1..2) {
            lastError = null
            try {
                val result = downloadOnce(info, part, finalFile, onProgress, isCancelled)
                if (result != null) return result
                // result == null = 需要整包重下（例如 416 / 尺寸异常）；loop 重试
            } catch (e: UpdateException) {
                if (!e.retryable) throw e
                lastError = e
                // sha256 失败已删 .part；网络抖动保留 .part 走下次续传
            } catch (e: Exception) {
                if (isCancelled()) throw UpdateException("已取消", retryable = true)
                lastError = e
            }
        }
        throw UpdateException(
            "更新下载失败：" + (lastError?.message ?: "未知错误"),
            retryable = true,
        )
    }

    /** 单次下载（返回 null = 调用方应整包重来；否则返回校验通过的最终文件） */
    private fun downloadOnce(
        info: VersionInfo,
        part: File,
        finalFile: File,
        onProgress: (UpdateProgress) -> Unit,
        isCancelled: () -> Boolean,
    ): File? {
        // 清理不可能续传的残片（超过期望大小 / 期望大小未知时 >0 也可续传）
        var existing = if (part.isFile) part.length() else 0L
        if (existing > 0 && info.size > 0 && existing > info.size) {
            part.delete()
            existing = 0
        }
        if (existing > 0 && info.size > 0 && existing == info.size) {
            // .part 已经是整包大小：直接校验，通过即提升为最终文件
            if (verifyFileSha256(part, info.sha256)) return promote(part, finalFile)
            part.delete()
            existing = 0
        }

        val req = Request.Builder().url(info.url).get()
        if (existing > 0) req.header("Range", "bytes=$existing-")
        client.newCall(req.build()).execute().use { resp ->
            if (isCancelled()) throw UpdateException("已取消")
            if (resp.code == 416 && existing > 0) {
                part.delete()
                return null // 范围不可满足——整包重来
            }
            if (!resp.isSuccessful) {
                throw UpdateException("下载失败: HTTP ${resp.code}", retryable = resp.code >= 500 || resp.code == 429)
            }
            val append = resp.code == 206 && existing > 0
            val startAt = if (append) existing else 0L
            if (!append && existing > 0) part.delete()
            val body = resp.body ?: throw UpdateException("下载响应为空")
            val total = when {
                info.size > 0 -> info.size
                body.contentLength() > 0 -> startAt + body.contentLength()
                else -> 0L
            }
            var written = startAt
            var lastReport = 0L
            body.byteStream().use { input ->
                java.io.FileOutputStream(part, append).use { out ->
                    val buf = ByteArray(64 * 1024)
                    while (true) {
                        if (isCancelled()) throw UpdateException("已取消")
                        val n = input.read(buf)
                        if (n < 0) break
                        if (n == 0) continue
                        out.write(buf, 0, n)
                        written += n
                        if (written - lastReport >= 256 * 1024 || written == total) {
                            lastReport = written
                            onProgress(UpdateProgress(written, total))
                        }
                    }
                    out.flush()
                }
            }
            onProgress(UpdateProgress(written, total))
            if (total > 0 && written != total) {
                throw UpdateException("下载不完整：$written/$total 字节", retryable = true)
            }
        }

        // 校验阶段（verifySha256 接线点）：流式读文件
        if (!verifyFileSha256(part, info.sha256)) {
            part.delete() // 防污染：错误字节不得留在 .part 续传
            throw UpdateException("sha256 校验失败——已丢弃下载文件", retryable = true)
        }
        return promote(part, finalFile)
    }

    private fun promote(part: File, finalFile: File): File {
        if (finalFile.exists()) finalFile.delete()
        val parent = finalFile.parentFile
        if (parent != null && !parent.exists()) parent.mkdirs()
        if (!part.renameTo(finalFile)) {
            part.copyTo(finalFile, overwrite = true)
            part.delete()
        }
        return finalFile
    }

    companion object {
        fun defaultClient(): OkHttpClient = OkHttpClient.Builder()
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(60, TimeUnit.SECONDS)
            .followRedirects(true)
            .build()
    }
}
