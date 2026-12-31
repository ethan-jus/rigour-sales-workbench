package com.rigour.workbench.capture

import android.content.Context
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.os.Build
import android.os.Bundle
import android.os.CancellationSignal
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
    private var currentSignal: CancellationSignal? = null
    private var retry: Runnable? = null

    // 部分机型在室内持续监听只回放旧点。仅对仍在等待的前台请求补取一次系统位置。
    private fun requestCurrentIfSlow(context: Context, provider: String) {
        if (Build.VERSION.SDK_INT < 30) return
        retry = Runnable {
            if (!active) return@Runnable
            val signal = CancellationSignal()
            currentSignal = signal
            try {
                manager.getCurrentLocation(provider, signal, context.mainExecutor) { location ->
                    // 单次请求也可能返回数秒前的缓存点，必须经过与持续监听完全相同的过滤。
                    if (location != null && active) onLocationChanged(location)
                }
            } catch (_: RuntimeException) { /* 保留持续监听，权限或来源切换由原请求处理。 */ }
        }.also { main.postDelayed(it, 2_000L) }
    }

    override fun onLocationChanged(location: Location) {
        val sampledAt = location.elapsedRealtimeNanos
        val ageNanos = SystemClock.elapsedRealtimeNanos() - sampledAt
        if (!active || sampledAt < startedAt || ageNanos < 0 || ageNanos > 10_000_000_000L ||
            !location.hasAccuracy() || !location.accuracy.isFinite() || location.accuracy <= 0 ||
            location.isFromMockProvider || (location.longitude == 0.0 && location.latitude == 0.0)) return
        val observedAt = System.currentTimeMillis() - (ageNanos + 999_999L) / 1_000_000L
        point(location.longitude, location.latitude, location.accuracy.toDouble(), observedAt.toDouble(), location.provider == LocationManager.GPS_PROVIDER)
    }
    override fun onLocationChanged(locations: MutableList<Location>) { locations.forEach { onLocationChanged(it) } }
    override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) {}
    override fun onProviderEnabled(provider: String) {}
    override fun onProviderDisabled(provider: String) {}
    private fun stop() {
        active = false
        retry?.let { main.removeCallbacks(it) }
        currentSignal?.cancel()
        manager.removeUpdates(this)
    }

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
                    var subscribed: String? = null
                    for (provider in providers) {
                        try {
                            if (!manager.allProviders.contains(provider) || !manager.isProviderEnabled(provider)) continue
                            manager.requestLocationUpdates(provider, 1000L, 0f, request, Looper.getMainLooper())
                            subscribed = provider
                        } catch (_: SecurityException) { /* Other granted providers may still work. */ }
                          catch (_: IllegalArgumentException) { /* Provider changed during registration. */ }
                    }
                    val preferred = subscribed ?: throw IllegalStateException("no enabled authorized provider")
                    request.requestCurrentIfSlow(context.applicationContext, preferred)
                } catch (_: Exception) {
                    requests.remove(key)?.stop()
                    failed("无法获取新位置，请检查手机定位服务和精确位置权限后重试。")
                }
            }
        }
    }
}
