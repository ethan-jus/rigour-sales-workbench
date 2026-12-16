package com.rigour.workbench.capture

import android.content.Context
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock

// Independent foreground requests must not stop the workday's location listener.
class FreshLocationRequest private constructor(
    private val manager: LocationManager,
    private val point: (Number, Number, Number, Number, Boolean) -> Unit
) : LocationListener {
    private val startedAt = SystemClock.elapsedRealtimeNanos()
    private var active = true

    override fun onLocationChanged(location: Location) {
        val sampledAt = location.elapsedRealtimeNanos
        val ageNanos = SystemClock.elapsedRealtimeNanos() - sampledAt
        if (!active || sampledAt < startedAt || ageNanos < 0 ||
            !location.hasAccuracy() || location.accuracy <= 0 || location.isFromMockProvider) return
        val observedAt = System.currentTimeMillis() - (ageNanos + 999_999L) / 1_000_000L
        point(location.longitude, location.latitude, location.accuracy.toDouble(), observedAt.toDouble(), location.provider == LocationManager.GPS_PROVIDER)
    }
    override fun onLocationChanged(locations: MutableList<Location>) { locations.forEach { onLocationChanged(it) } }
    override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) {}
    override fun onProviderEnabled(provider: String) {}
    override fun onProviderDisabled(provider: String) {}
    private fun stop() { active = false; manager.removeUpdates(this) }

    companion object {
        private val requests = mutableMapOf<String, FreshLocationRequest>()
        private val main = Handler(Looper.getMainLooper())
        private fun onMain(action: () -> Unit) {
            if (Looper.myLooper() == Looper.getMainLooper()) action() else main.post { action() }
        }
        @JvmStatic fun stop(key: String) { onMain { requests.remove(key)?.stop() } }
        @JvmStatic fun start(context: Context, key: String,
            point: (Number, Number, Number, Number, Boolean) -> Unit, failed: (String) -> Unit) {
            onMain {
                requests.remove(key)?.stop()
                val manager = context.getSystemService(Context.LOCATION_SERVICE) as LocationManager
                val request = FreshLocationRequest(manager, point)
                requests[key] = request
                try {
                    val providers = mutableListOf(LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER)
                    if (Build.VERSION.SDK_INT >= 31) providers.add(LocationManager.FUSED_PROVIDER)
                    var subscribed = false
                    for (provider in providers) {
                        if (!manager.allProviders.contains(provider) || !manager.isProviderEnabled(provider)) continue
                        try {
                            manager.requestLocationUpdates(provider, 1000L, 0f, request, Looper.getMainLooper())
                            subscribed = true
                        } catch (_: SecurityException) { /* Other granted providers may still work. */ }
                    }
                    if (!subscribed) throw IllegalStateException("no enabled authorized provider")
                } catch (_: Exception) {
                    requests.remove(key)?.stop()
                    failed("无法获取新位置，请检查手机定位服务和精确位置权限后重试。")
                }
            }
        }
    }
}
