package uts.sdk.modules.uniMapAmap.polyline

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.RectF
import com.amap.api.maps.AMap
import com.amap.api.maps.model.BitmapDescriptor
import com.amap.api.maps.model.BitmapDescriptorFactory
import com.amap.api.maps.model.LatLng
import com.amap.api.maps.model.Polyline
import com.amap.api.maps.model.PolylineOptions
import uts.sdk.modules.uniMapAmap.FrescoImageLoader
import java.io.File

class PolylineManager(private val aMap: AMap, private val context: Context) {
    private class PolylineOverlay(val content: Polyline, val border: Polyline?) {
        var arrows: Polyline? = null
        var arrowDescriptor: BitmapDescriptor? = null
        var arrowBitmap: Bitmap? = null
        var arrowHandle: FrescoImageLoader.LoadHandle? = null
    }

    private val overlays = mutableListOf<PolylineOverlay>()

    fun setPolyline(polylineModels: List<PolylineModel>) {
        clear()
        polylineModels.forEach { model -> buildOverlay(model) }
    }

    private fun buildOverlay(model: PolylineModel) {
        if (model.points.size < 2) {
            return
        }
        val points = model.points.map { point -> LatLng(point.latitude, point.longitude) }
        val contentWidth = (model.width ?: 5f).coerceAtLeast(0f)
        val contentColor = model.color ?: DEFAULT_COLOR
        val colorValues = model.colorList?.takeIf { it.size >= 2 }
        val dotted = model.dottedLine

        // 边框：内容为虚线时边框保持实线，避免边框与内容虚线交叠产生脏效果
        val border = if (model.borderColor != null && (model.borderWidth ?: 0f) > 0f) {
            val borderWidth = model.borderWidth!!.coerceAtLeast(0f)
            aMap.addPolyline(
                PolylineOptions()
                    .addAll(points)
                    .color(model.borderColor!!)
                    .width(contentWidth + 2f * borderWidth)
                    .zIndex(-3f)
                    .setDottedLine(false)
            )
        } else {
            null
        }

        val contentOptions = PolylineOptions()
            .addAll(points)
            .width(contentWidth)
            .zIndex(-2f)
            .setDottedLine(dotted)
        if (colorValues != null) {
            contentOptions.colorValues(colorValues).useGradient(true)
        } else {
            contentOptions.color(contentColor)
        }
        val content = aMap.addPolyline(contentOptions)

        val overlay = PolylineOverlay(content, border)
        overlays.add(overlay)

        if (!model.arrowLine) {
            return
        }
        val iconPath = model.arrowIconPath
        if (iconPath.isNullOrEmpty()) {
            return
        }

        overlay.arrowHandle = loadArrowBitmap(iconPath) { bitmap ->
            if (!overlays.contains(overlay)) {
                bitmap?.recycle()
                return@loadArrowBitmap
            }
            if (bitmap == null) return@loadArrowBitmap
            val descriptor = BitmapDescriptorFactory.fromBitmap(bitmap)
            overlay.arrowBitmap = bitmap
            overlay.arrowDescriptor = descriptor
            overlay.arrows = aMap.addPolyline(PolylineOptions().addAll(points)
                .width(contentWidth).setCustomTexture(descriptor).setUseTexture(true).zIndex(-1f))
        }
    }

    fun destroy() {
        clear()
    }

    private fun clear() {
        overlays.forEach { overlay ->
            overlay.content.remove()
            overlay.border?.remove()
            overlay.arrows?.remove()
            // 描述符/位图可能仍被地图引用，等所有叠加物移除后再释放
            overlay.arrowDescriptor?.recycle()
            overlay.arrowDescriptor = null
            if (overlay.arrowBitmap != null && !overlay.arrowBitmap!!.isRecycled) {
                overlay.arrowBitmap!!.recycle()
            }
            overlay.arrowBitmap = null
            // 取消未完成的箭头图标加载请求
            overlay.arrowHandle?.cancel()
            overlay.arrowHandle = null
        }
        overlays.clear()
    }

    private fun loadArrowBitmap(iconPath: String, onReady: (Bitmap?) -> Unit): FrescoImageLoader.LoadHandle? {
        val assetPrefix = "file:///android_asset/"
        if (iconPath.startsWith(assetPrefix) || File(iconPath).isFile) {
            val source = try {
                if (iconPath.startsWith(assetPrefix)) {
                    context.assets.open(iconPath.removePrefix(assetPrefix)).use { BitmapFactory.decodeStream(it) }
                } else BitmapFactory.decodeFile(iconPath)
            } catch (_: java.io.IOException) { null }
            onReady(arrowTexture(source))
            return null
        }
        return FrescoImageLoader.loadBitmap(context, iconPath, null, null,
            { source -> onReady(arrowTexture(source)) }, { onReady(null) })
    }

    // The SDK repeats a power-of-two texture along the line at every zoom level.
    private fun arrowTexture(source: Bitmap?): Bitmap? {
        if (source == null) return null
        val tile = Bitmap.createBitmap(16, 128, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(tile)
        canvas.translate(8f, 64f)
        canvas.rotate(-90f)
        val halfWidth = 8f * source.width / source.height
        canvas.drawBitmap(source, null, RectF(-halfWidth, -8f, halfWidth, 8f), Paint(Paint.FILTER_BITMAP_FLAG))
        source.recycle()
        return tile
    }

    private companion object {
        const val DEFAULT_COLOR: Int = 0xFF2DD7FF.toInt()
    }
}
