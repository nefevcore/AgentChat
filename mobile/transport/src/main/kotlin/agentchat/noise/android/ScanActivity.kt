package agentchat.noise.android

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.Bundle
import android.view.Gravity
import android.view.ViewGroup
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import androidx.annotation.OptIn
import androidx.camera.core.CameraSelector
import androidx.camera.core.ExperimentalGetImage
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.lifecycle.lifecycleScope
import com.google.zxing.BarcodeFormat
import com.google.zxing.BinaryBitmap
import com.google.zxing.DecodeHintType
import com.google.zxing.MultiFormatReader
import com.google.zxing.PlanarYUVLuminanceSource
import com.google.zxing.RGBLuminanceSource
import com.google.zxing.common.HybridBinarizer
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.util.concurrent.Executors

/**
 * 配对扫码面——App 自带扫码 + 从相册选二维码识别（cr-2162）。
 *
 * · 相机扫码：CameraX 预览 + ImageAnalysis 逐帧喂 zxing MultiFormatReader（QR_ONLY）；
 * · 相册选码：ACTION_OPEN_DOCUMENT 选图 → BitmapFactory 解码 → RGBLuminanceSource
 *   + zxing 识别（正/反色各试一次）——解决「二维码就在本机手机里无法自扫」；
 * · 识别到 agentchat://pair 开头 URI 即 setResult 返回 MainActivity 走既有 pairWith 路径。
 * 相机权限运行时申请（Manifest 已声明 CAMERA）；拒绝后仍可从相册选码。
 */
class ScanActivity : androidx.appcompat.app.AppCompatActivity() {

    companion object {
        const val EXTRA_RESULT_URI = "scan_result_uri"
        const val EXTRA_OPEN_ALBUM = "open_album"
        private const val REQ_CAMERA = 7043
        private const val REQ_PICK = 7044
    }

    private val analysisExecutor = Executors.newSingleThreadExecutor()
    private val reader = MultiFormatReader().apply {
        setHints(mapOf(DecodeHintType.POSSIBLE_FORMATS to listOf(BarcodeFormat.QR_CODE)))
    }

    @Volatile private var decoded = false
    private var surfaceView: FrameLayout? = null
    private var cameraStarted = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(android.graphics.Color.parseColor("#0B1020"))
        }
        val surface = FrameLayout(this)
        surfaceView = surface
        root.addView(surface, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        root.addView(TextView(this).apply {
            text = "对准电脑端「远程设备」页的二维码，或从相册选择二维码图片"
            setTextColor(android.graphics.Color.parseColor("#9AA4BF"))
            gravity = Gravity.CENTER
            setPadding(0, dp(14), 0, dp(14))
        }, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        root.addView(Button(this).apply {
            text = "从相册选二维码"
            setOnClickListener { openAlbumPicker() }
        }, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
            setMargins(dp(16), 0, dp(16), dp(8))
        })
        root.addView(Button(this).apply {
            text = "取消"
            setOnClickListener { finish() }
        }, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
            setMargins(dp(16), 0, dp(16), dp(16))
        })
        setContentView(root)

        val openAlbum = intent?.getBooleanExtra(EXTRA_OPEN_ALBUM, false) == true
        if (openAlbum) {
            // 入口直达相册选码：不先弹相机权限，选图返回仍可点相机继续
            openAlbumPicker()
        } else {
            ensureCamera()
        }
    }

    private fun ensureCamera() {
        val surface = surfaceView ?: return
        if (cameraStarted) return
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA)
            == PackageManager.PERMISSION_GRANTED) {
            startCamera(surface)
        } else {
            ActivityCompat.requestPermissions(this, arrayOf(Manifest.permission.CAMERA), REQ_CAMERA)
        }
    }

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<out String>,
        grantResults: IntArray,
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode != REQ_CAMERA) return
        if (grantResults.firstOrNull() == PackageManager.PERMISSION_GRANTED) {
            ensureCamera()
        } else {
            // 拒绝相机权限：保留相册入口，不直接关闭
            android.widget.Toast.makeText(this, "未授予相机权限——可从相册选二维码图片", android.widget.Toast.LENGTH_LONG).show()
        }
    }

    private fun openAlbumPicker() {
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "image/*"
        }
        runCatching { startActivityForResult(intent, REQ_PICK) }.onFailure {
            android.widget.Toast.makeText(this, "无法打开相册：" + (it.message ?: "未知"), android.widget.Toast.LENGTH_LONG).show()
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode != REQ_PICK || resultCode != RESULT_OK) return
        val uri: Uri = data?.data ?: return
        lifecycleScope.launch {
            val text = withContext(Dispatchers.IO) { decodeQrFromUri(uri) }
            if (!text.isNullOrEmpty() && text.startsWith("agentchat://pair")) {
                deliverResult(text)
            } else {
                android.widget.Toast.makeText(
                    this@ScanActivity,
                    "未识别到 AgentChat 配对二维码——请换一张更清晰的二维码图片",
                    android.widget.Toast.LENGTH_LONG,
                ).show()
            }
        }
    }

    /** 从本地图片解码二维码文本（rxing/zxing：ARGB 像素 → RGBLuminanceSource；正/反色各试） */
    private fun decodeQrFromUri(uri: Uri): String? {
        return try {
            val bmp: Bitmap = contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it) }
                ?: return null
            val maxSide = 2000
            val scaled = if (maxOf(bmp.width, bmp.height) > maxSide) {
                val s = maxSide.toFloat() / maxOf(bmp.width, bmp.height)
                Bitmap.createScaledBitmap(bmp, (bmp.width * s).toInt().coerceAtLeast(1), (bmp.height * s).toInt().coerceAtLeast(1), true)
            } else bmp
            val w = scaled.width
            val h = scaled.height
            val pixels = IntArray(w * h)
            scaled.getPixels(pixels, 0, w, 0, 0, w, h)
            val localReader = MultiFormatReader().apply {
                setHints(mapOf(
                    DecodeHintType.POSSIBLE_FORMATS to listOf(BarcodeFormat.QR_CODE),
                    DecodeHintType.TRY_HARDER to true,
                ))
            }
            fun tryDecode(px: IntArray): String? = runCatching {
                localReader.reset()
                localReader.decodeWithState(
                    BinaryBitmap(HybridBinarizer(RGBLuminanceSource(w, h, px))),
                ).text
            }.getOrNull()
            var text = tryDecode(pixels)
            if (text == null) {
                // 反色再试（深色模式截图/白字黑底二维码）
                val inverted = IntArray(pixels.size) { i ->
                    val c = pixels[i]
                    0xFF000000.toInt() or (0xFFFFFF xor (c and 0xFFFFFF))
                }
                text = tryDecode(inverted)
            }
            if (scaled !== bmp) scaled.recycle()
            bmp.recycle()
            text
        } catch (e: Exception) {
            android.util.Log.w("ScanActivity", "相册二维码解码失败: " + e.message)
            null
        }
    }

    private fun deliverResult(text: String) {
        if (decoded) return
        decoded = true
        val intent = Intent().putExtra(EXTRA_RESULT_URI, text)
        setResult(RESULT_OK, intent)
        finish()
    }

    private fun startCamera(surface: FrameLayout) {
        cameraStarted = true
        val future = ProcessCameraProvider.getInstance(this)
        future.addListener({
            val provider = future.get()
            // PreviewView 承载预览（裸 SurfaceProvider 需手管分辨率，不必）
            val previewView = androidx.camera.view.PreviewView(this)
            val preview = Preview.Builder().build()
            surface.addView(previewView, FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
            preview.setSurfaceProvider(previewView.surfaceProvider)

            val analysis = ImageAnalysis.Builder()
                .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                .build()
            analysis.setAnalyzer(analysisExecutor, ::analyzeFrame)

            try {
                provider.unbindAll()
                provider.bindToLifecycle(this, CameraSelector.DEFAULT_BACK_CAMERA, preview, analysis)
            } catch (e: Exception) {
                android.util.Log.e("ScanActivity", "相机绑定失败", e)
                cameraStarted = false
            }
        }, ContextCompat.getMainExecutor(this))
    }

    @OptIn(ExperimentalGetImage::class)
    private fun analyzeFrame(proxy: ImageProxy) {
        if (decoded) { proxy.close(); return }
        try {
            val data = proxy.planes[0].buffer
            val bytes = ByteArray(data.remaining())
            data.get(bytes)
            val source = PlanarYUVLuminanceSource(
                bytes, proxy.width, proxy.height,
                0, 0, proxy.width, proxy.height, false)
            val result = reader.decodeWithState(
                BinaryBitmap(HybridBinarizer(source)))
            val text = result.text ?: return
            if (text.startsWith("agentchat://pair")) {
                lifecycleScope.launch(Dispatchers.Main) { deliverResult(text) }
            }
        } catch (_: Exception) {
            // 未命中二维码是常态（每帧尝试）——静默
        } finally {
            reader.reset()
            proxy.close()
        }
    }

    override fun onDestroy() {
        super.onDestroy()
        analysisExecutor.shutdown()
    }

    private fun dp(v: Int): Int = (v * resources.displayMetrics.density).toInt()
}
