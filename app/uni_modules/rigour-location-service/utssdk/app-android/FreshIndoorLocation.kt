package com.rigour.workbench.capture

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import com.amap.api.location.AMapLocation
import com.amap.api.location.AMapLocationClient
import com.amap.api.location.AMapLocationClientOption

/** Optional foreground source for visits when Android providers stop delivering indoor fixes. */
object FreshIndoorLocation {
    private const val MAX_SAMPLE_AGE_MS = 10_000L
    private val main = Handler(Looper.getMainLooper())
    private val clients = mutableMapOf<String, AMapLocationClient>()

    internal fun resolveObservedAt(
        fixTimeMs: Long,
        fixElapsedNs: Long,
        startedWallMs: Long,
        startedElapsedNs: Long,
        nowWallMs: Long,
        nowElapsedNs: Long
    ): Long? {
        // 优先使用单调时钟校验样本产生于本次请求之后且年龄 <= 10s，免疫墙钟跳变并保留真实采样年龄。
        if (fixElapsedNs > 0L) {
            if (fixElapsedNs < startedElapsedNs || fixElapsedNs > nowElapsedNs) return null
            val ageMs = (nowElapsedNs - fixElapsedNs) / 1_000_000L
            if (ageMs < 0L || ageMs > MAX_SAMPLE_AGE_MS) return null
            val observed = nowWallMs - ageMs
            return if (observed > 0L && observed <= nowWallMs) observed else null
        }
        // 高德纯 Wi-Fi/基站包未提供单调时钟时，严格校验真实 fix.time，绝不将回调时间冒充为采样时间。
        if (fixTimeMs <= 0L || fixTimeMs > nowWallMs || fixTimeMs < startedWallMs) return null
        if (nowWallMs - fixTimeMs > MAX_SAMPLE_AGE_MS) return null
        return fixTimeMs
    }

    @JvmStatic fun start(context: Context, key: String,
        point: (Number, Number, Number, Number, String, Boolean) -> Unit) {
        val startedWall = System.currentTimeMillis()
        val startedElapsedNs = SystemClock.elapsedRealtimeNanos()
        val register = Runnable {
            try {
                AMapLocationClient.updatePrivacyShow(context, true, true)
                AMapLocationClient.updatePrivacyAgree(context, true)
                val client = AMapLocationClient(context.applicationContext)
                clients[key] = client
                client.setLocationOption(AMapLocationClientOption().apply {
                    setLocationMode(AMapLocationClientOption.AMapLocationMode.Hight_Accuracy)
                    setInterval(2000L)
                    setNeedAddress(false)
                    setLocationCacheEnable(false)
                    setMockEnable(false)
                    setOnceLocation(false)
                })
                var lastError = 0
                client.setLocationListener { fix ->
                    if (clients[key] === client && fix != null && fix.errorCode != 0 && fix.errorCode != lastError) {
                        lastError = fix.errorCode
                        android.util.Log.w("VisitLocation", "AMap error code=" + lastError)
                    }
                    if (clients[key] !== client || fix == null || fix.errorCode != 0 || fix.isMock ||
                        fix.isFromMockProvider || fix.accuracy <= 0) return@setLocationListener
                    val observedAt = resolveObservedAt(
                        fix.time,
                        fix.elapsedRealtimeNanos,
                        startedWall,
                        startedElapsedNs,
                        System.currentTimeMillis(),
                        SystemClock.elapsedRealtimeNanos()
                    ) ?: return@setLocationListener
                    when (fix.locationType) {
                        AMapLocation.LOCATION_TYPE_GPS, AMapLocation.LOCATION_TYPE_WIFI,
                        AMapLocation.LOCATION_TYPE_CELL, AMapLocation.LOCATION_TYPE_AMAP,
                        AMapLocation.LOCATION_TYPE_NETWORK -> Unit
                        else -> return@setLocationListener
                    }
                    if (fix.coordType == AMapLocation.COORD_TYPE_GCJ02 || fix.coordType == AMapLocation.COORD_TYPE_WGS84) {
                        android.util.Log.d("VisitLocation", "Live AMap fix type=" + fix.locationType + " accuracy=" + fix.accuracy)
                        point(fix.longitude, fix.latitude, fix.accuracy.toDouble(), observedAt.toDouble(), fix.coordType, fix.locationType == AMapLocation.LOCATION_TYPE_GPS)
                    }
                }
                client.startLocation()
            } catch (_: Exception) {
                stop(key) // The system provider continues independently.
            }
        }
        if (Looper.myLooper() == Looper.getMainLooper()) register.run() else main.post(register)
    }

    @JvmStatic fun stop(key: String) {
        val release = Runnable { clients.remove(key)?.let { client ->
            try { client.stopLocation() } finally { client.onDestroy() }
        } }
        if (Looper.myLooper() == Looper.getMainLooper()) release.run() else main.post(release)
    }
}
