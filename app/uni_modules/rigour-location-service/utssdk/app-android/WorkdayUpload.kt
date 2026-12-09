package com.rigour.workbench.capture

import android.os.Handler
import android.os.Looper
import android.content.Context
import android.net.ConnectivityManager
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

/** Runs in the foreground service process, without an Activity or a page network callback. */
object WorkdayUpload {
    private val transfers = Executors.newSingleThreadExecutor()
    private val main = Handler(Looper.getMainLooper())
    @JvmStatic fun connected(context: Context): Boolean =
        (context.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager).activeNetworkInfo?.isConnected == true
    @JvmStatic fun send(url: String, token: String, body: String, done: (Number, String) -> Unit) {
        transfer(url, token, body, "batch", done)
    }
    @JvmStatic fun identity(url: String, token: String, form: String, done: (Number, String) -> Unit) {
        transfer(url, token, form, if (form.isEmpty()) "profile" else "refresh", done)
    }
    private fun transfer(url: String, token: String, body: String, operation: String, done: (Number, String) -> Unit) {
        transfers.execute {
            var connection: HttpURLConnection? = null
            val response = try {
                val dest = URL(url)
                require(dest.protocol == "https" || (dest.protocol == "http" && dest.host in setOf("localhost", "127.0.0.1")))
                require(when(operation) {
                    "profile" -> dest.path.endsWith("/api/v1/me")
                    "refresh" -> dest.path.endsWith("/oauth2/token")
                    else -> dest.path.endsWith("/location-points:batch")
                })
                val http = dest.openConnection() as HttpURLConnection
                connection = http
                http.instanceFollowRedirects = false
                http.connectTimeout = 15000
                http.readTimeout = 20000
                if (token.isNotEmpty()) http.setRequestProperty("Authorization", "Bearer " + token)
                if (operation != "profile") {
                    http.requestMethod = "POST"
                    http.doOutput = true
                    http.setRequestProperty("Content-Type", if (operation == "refresh") "application/x-www-form-urlencoded" else "application/json")
                    http.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
                }
                val status = http.responseCode
                val stream = if (status in 200..299) http.inputStream else http.errorStream
                status to (stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: "")
            } catch (_: Exception) { 0 to "" }
            finally { connection?.disconnect() }
            main.post { done(response.first, response.second) }
        }
    }
}
