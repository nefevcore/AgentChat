// ============================================================
// NotificationPresenter —— 系统通知统一出口（cr-2146 / cr-2148）
//
// 三个来源收敛到同一处：壳桥 shell/notify（WebView 前台/后台事件直推）、
// 核心端 remote/notify 帧（RemoteSession 原生直出，不依赖 WebView 存活）、
// 旧队列轮询兜底（10s 低频，仅兼容旧壳）。同 tag 10 分钟去重——防双路径
// （壳桥 + 核心端帧）重复弹同一条消息。
// ============================================================
package agentchat.noise.android

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.os.Build

object NotificationPresenter {
    private const val CHANNEL_ID = "agentchat.remote.messages"
    private const val DEDUPE_WINDOW_MS = 10 * 60_000L

    /** tag → 上次弹出时间（10min 同 tag 去重） */
    private val seen = HashMap<String, Long>()

    private fun ensureChannel(context: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val mgr = context.getSystemService(NotificationManager::class.java)
        if (mgr.getNotificationChannel(CHANNEL_ID) != null) return
        mgr.createNotificationChannel(
            NotificationChannel(CHANNEL_ID, "消息提醒", NotificationManager.IMPORTANCE_DEFAULT),
        )
    }

    /** 弹系统通知；同 tag 窗口内去重返回 false。通知失败静默（增益通道不炸主链路） */
    fun show(context: Context, title: String, body: String, tag: String): Boolean {
        val now = System.currentTimeMillis()
        synchronized(seen) {
            if (tag.isNotEmpty()) {
                val last = seen[tag]
                if (last != null && now - last < DEDUPE_WINDOW_MS) return false
                seen[tag] = now
            }
        }
        return runCatching {
            ensureChannel(context)
            val open = PendingIntent.getActivity(
                context,
                0,
                context.packageManager.getLaunchIntentForPackage(context.packageName),
                PendingIntent.FLAG_IMMUTABLE,
            )
            val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                Notification.Builder(context, CHANNEL_ID)
            } else {
                @Suppress("DEPRECATION") Notification.Builder(context)
            }
            val n = builder
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(Notification.BigTextStyle().bigText(body))
                .setSmallIcon(android.R.drawable.stat_notify_chat)
                .setContentIntent(open)
                .setAutoCancel(true)
                .build()
            context.getSystemService(NotificationManager::class.java)
                .notify(4700 + (tag.ifEmpty { "agentchat" }.hashCode() % 300), n)
            true
        }.getOrDefault(false)
    }
}
