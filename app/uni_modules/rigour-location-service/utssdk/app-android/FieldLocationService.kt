package com.rigour.workbench.capture

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.hardware.SensorManager
import android.os.Build
import android.os.IBinder
import android.os.Handler
import android.os.Looper
import android.location.LocationManager
import android.net.ConnectivityManager
import android.net.Network
import android.util.AtomicFile
import java.io.File
import java.io.FileNotFoundException
import java.io.IOException
import org.json.JSONException
import org.json.JSONObject

/** Implemented in UTS, compiled to Kotlin. The service can construct it without an Activity. */
interface WorkdayDriver {
    fun start(lease: String)
    fun tick()
    fun stop(reason: String)
    fun network(available: Boolean)
    fun taskRemoved()
}

/** Keeps the current authorized fieldwork subscription in the foreground. */
class FieldLocationService : Service() {
    companion object {
        private const val CHANNEL = "rigour_field_location"
        private const val NOTIFICATION = 2102
        private var requested = false
        private var requestId = 0L
        private const val REQUEST = "field_location_request"
        private var motionEnabled = false
        private var instance: FieldLocationService? = null
        private var installed: WorkdayDriver? = null
        private fun file(c: Context) = AtomicFile(File(c.noBackupFilesDir, "workday-location.json"))
        private fun read(c: Context): JSONObject? = try { JSONObject(String(file(c).readFully(), Charsets.UTF_8)) }
            catch (_: FileNotFoundException) { null }
            catch (_: IOException) { null }
            catch (_: JSONException) { null }
        @JvmStatic fun arm(c: Context, lease: String, driver: WorkdayDriver) {
            val value = JSONObject(lease)
            require(value.getLong("until") > System.currentTimeMillis() && authorizationScope(c) == "always")
            value.put("driverClass", driver.javaClass.name)
            val disk = file(c)
            val stream = disk.startWrite()
            try { stream.write(value.toString().toByteArray(Charsets.UTF_8)); disk.finishWrite(stream) }
            catch (e: Exception) { disk.failWrite(stream); throw e }
            installed = driver
            try { launch(c) } catch (e: RuntimeException) { disk.delete(); throw e }
        }
        @JvmStatic fun disarm(c: Context) {
            file(c).delete()
            instance?.endWork("STOPPED")
            if (!requested) c.stopService(Intent(c, FieldLocationService::class.java))
        }
        @JvmStatic fun resume(c: Context) {
            val lease = read(c) ?: return
            if (lease.optLong("until") <= System.currentTimeMillis() || authorizationScope(c) != "always") { disarm(c); return }
            if (instance?.worker == null) launch(c)
        }
        private fun launch(c: Context) {
            val intent = Intent(c, FieldLocationService::class.java).putExtra(REQUEST, ++requestId)
            if (Build.VERSION.SDK_INT >= 26) c.startForegroundService(intent) else c.startService(intent)
        }
        @JvmStatic fun authorizationScope(context: Context): String {
            fun granted(permission: String) = context.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED
            if (!granted(Manifest.permission.ACCESS_FINE_LOCATION) && !granted(Manifest.permission.ACCESS_COARSE_LOCATION)) return "none"
            return if (Build.VERSION.SDK_INT < 29 || granted(Manifest.permission.ACCESS_BACKGROUND_LOCATION)) "always" else "foreground"
        }
        @JvmStatic fun enableMotion(enabled: Boolean) {
            motionEnabled = enabled
            instance?.updateMotion()
        }
        @JvmStatic fun motionState(): Int = instance?.motion?.state() ?: -1
        @JvmStatic fun installedBuild(context: Context): Int =
            context.packageManager.getPackageInfo(context.packageName, 0).versionCode
        @JvmStatic fun start(context: Context) {
            if (requested) return
            requested = true
            try { launch(context) } catch (failure: RuntimeException) { requested = false; throw failure }
        }
        @JvmStatic fun stop(context: Context) {
            if (!requested) return
            requested = false
            if (read(context) == null) context.stopService(Intent(context, FieldLocationService::class.java))
        }
    }
    private var motion: FieldMotionMonitor? = null
    private var startedRequest = 0L
    private var worker: WorkdayDriver? = null
    private var runningLease: String? = null
    private var foregroundReady = false
    private var until = 0L
    private val handler = Handler(Looper.getMainLooper())
    private val connectivity by lazy { getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager }
    private val networkChanged = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) { handler.post { reportNetwork() } }
        override fun onLost(network: Network) { handler.post { reportNetwork() } }
    }
    private fun reportNetwork() { worker?.network(connectivity.activeNetworkInfo?.isConnected == true) }

    private fun allowed(): Boolean {
        val manager = getSystemService(Context.LOCATION_SERVICE) as LocationManager
        val enabled = if (Build.VERSION.SDK_INT >= 28) manager.isLocationEnabled
            else manager.isProviderEnabled(LocationManager.GPS_PROVIDER) || manager.isProviderEnabled(LocationManager.NETWORK_PROVIDER)
        return enabled && authorizationScope(this) == "always"
    }
    private fun endWork(reason: String) {
        handler.removeCallbacks(pulse)
        worker?.stop(reason)
        worker = null
        runningLease = null
    }
    private val pulse = object : Runnable {
        override fun run() {
            if (worker == null) return
            val reason = if (System.currentTimeMillis() >= until) "EXPIRED" else if (!allowed()) "PERMISSION" else null
            if (reason != null) {
                file(this@FieldLocationService).delete()
                endWork(reason)
                if (!requested) stopSelf()
                return
            }
            if (Build.VERSION.SDK_INT < 24) reportNetwork()
            worker?.tick()
            handler.postDelayed(this, 5000)
        }
    }

    private fun updateMotion() {
        if ((worker != null || motionEnabled) && motion == null) {
            val sensors = getSystemService(Context.SENSOR_SERVICE) as? SensorManager ?: return
            motion = FieldMotionMonitor(sensors).also { it.start() }
        } else if (worker == null && !motionEnabled) {
            motion?.stop()
            motion = null
        }
    }
    override fun onCreate() {
        super.onCreate()
        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= 26) manager.createNotificationChannel(
            NotificationChannel(CHANNEL, "外勤定位", NotificationManager.IMPORTANCE_LOW))
        val builder = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(this, CHANNEL) else Notification.Builder(this)
        builder.setSmallIcon(applicationInfo.icon).setContentTitle("外勤定位进行中")
            .setContentText("按当前作业规则记录行程，签退后停止").setOngoing(true).setOnlyAlertOnce(true)
            .setCategory(Notification.CATEGORY_SERVICE)
        packageManager.getLaunchIntentForPackage(packageName)?.let {
            builder.setContentIntent(PendingIntent.getActivity(this, 0, it, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
        }
        try {
            if (Build.VERSION.SDK_INT >= 29) startForeground(NOTIFICATION, builder.build(), ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION)
            else startForeground(NOTIFICATION, builder.build())
        } catch (_: SecurityException) {
            // Location permission can be revoked while Android is recreating this service.
            file(this).delete()
            stopSelf()
            return
        }
        foregroundReady = true
        instance = this
        if (Build.VERSION.SDK_INT >= 24) connectivity.registerDefaultNetworkCallback(networkChanged)
    }
    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        startedRequest = requestId
        if (!foregroundReady) { stopSelfResult(startId); return START_NOT_STICKY }
        val lease = read(this)
        if (lease != null && lease.getLong("until") > System.currentTimeMillis() && allowed()) {
            val raw = lease.toString()
            if (raw != runningLease) {
                endWork("REPLACED")
                try {
                    val driver = installed ?: Class.forName(lease.getString("driverClass"))
                        .asSubclass(WorkdayDriver::class.java).getDeclaredConstructor().newInstance()
                    worker = driver
                    runningLease = raw
                    until = lease.getLong("until")
                    driver.start(raw)
                    reportNetwork()
                    handler.post(pulse)
                } catch (e: Exception) {
                    endWork(if (allowed()) "LOCATION" else "PERMISSION")
                    if (!requested) stopSelfResult(startId)
                    return START_NOT_STICKY
                }
            }
            updateMotion()
            return START_STICKY
        }
        if (lease != null) file(this).delete()
        endWork(if (allowed()) "STOPPED" else "PERMISSION")
        if (requested) updateMotion() else stopSelfResult(startId)
        return START_NOT_STICKY
    }
    override fun onTaskRemoved(rootIntent: Intent?) { worker?.taskRemoved(); super.onTaskRemoved(rootIntent) }
    override fun onBind(intent: Intent?): IBinder? = null
    override fun onDestroy() {
        if (foregroundReady && Build.VERSION.SDK_INT >= 24) connectivity.unregisterNetworkCallback(networkChanged)
        endWork("DESTROYED")
        motion?.stop()
        if (instance === this) instance = null
        // A new authorized session can start while Android destroys the previous instance.
        if (startedRequest == requestId) requested = false
        super.onDestroy()
    }
}
