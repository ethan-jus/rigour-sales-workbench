package com.rigour.workbench.capture

import android.content.Context
import android.os.Handler
import android.os.Looper
import com.amap.api.location.AMapLocation
import com.amap.api.location.AMapLocationClient
import com.amap.api.location.AMapLocationClientOption

/** Optional foreground source for visits when Android providers stop delivering indoor fixes. */
object FreshIndoorLocation {
    private val main = Handler(Looper.getMainLooper())
    private val clients = mutableMapOf<String, AMapLocationClient>()

    @JvmStatic fun start(context: Context, key: String,
        point: (Number, Number, Number, Number, String, Boolean) -> Unit) {
        val started = System.currentTimeMillis()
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
                    setOnceLocationLatest(true)
                })
                var lastError = 0
                client.setLocationListener { fix ->
                    if (clients[key] === client && fix != null && fix.errorCode != 0 && fix.errorCode != lastError) {
                        lastError = fix.errorCode
                        android.util.Log.w("VisitLocation", "AMap error code=" + lastError)
                    }
                    if (clients[key] !== client || fix == null || fix.errorCode != 0 || fix.isMock ||
                        fix.isFromMockProvider || fix.time < started || fix.accuracy <= 0) return@setLocationListener
                    when (fix.locationType) {
                        AMapLocation.LOCATION_TYPE_GPS, AMapLocation.LOCATION_TYPE_WIFI,
                        AMapLocation.LOCATION_TYPE_CELL, AMapLocation.LOCATION_TYPE_AMAP,
                        AMapLocation.LOCATION_TYPE_NETWORK -> Unit
                        else -> return@setLocationListener
                    }
                    if (fix.coordType == AMapLocation.COORD_TYPE_GCJ02 || fix.coordType == AMapLocation.COORD_TYPE_WGS84) {
                        android.util.Log.d("VisitLocation", "Live AMap fix type=" + fix.locationType + " accuracy=" + fix.accuracy)
                        point(fix.longitude, fix.latitude, fix.accuracy.toDouble(), fix.time.toDouble(), fix.coordType, fix.locationType == AMapLocation.LOCATION_TYPE_GPS)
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
