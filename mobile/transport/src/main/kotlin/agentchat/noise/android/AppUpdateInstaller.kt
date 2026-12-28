// ============================================================
// AppUpdateInstaller —— 校验通过 APK 的安装拉起（cr-2147）
//
// 流程：未知来源安装权限检查（Android 8+ 需用户授权 REQUEST_INSTALL_PACKAGES）
// → FileProvider content URI → ACTION_VIEW(application/vnd.android.package-archive)
// + FLAG_GRANT_READ_URI_PERMISSION。系统仍校验 APK 签名（调试包不可覆盖发布包）。
// ============================================================
package agentchat.noise.android

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import java.io.File

object AppUpdateInstaller {
    /** 返回 null = 已拉起安装器；非 null = 需提示用户的操作（权限引导等） */
    fun install(context: Context, apk: File): String? {
        if (!apk.isFile) return "安装包文件不存在"
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
            !context.packageManager.canRequestPackageInstalls()
        ) {
            val intent = Intent(
                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:${context.packageName}"),
            ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            runCatching { context.startActivity(intent) }
            return "请在系统设置中允许本应用安装未知来源应用，然后重试安装"
        }
        return try {
            val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", apk)
            val intent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(uri, "application/vnd.android.package-archive")
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(intent)
            null
        } catch (e: Exception) {
            "无法拉起安装器：" + (e.message ?: e.javaClass.simpleName)
        }
    }
}
