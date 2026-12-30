package dev.appgame.paint

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.webkit.MimeTypeMap
import android.webkit.WebResourceResponse
import androidx.webkit.WebViewAssetLoader
import org.json.JSONObject
import java.io.File
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

/**
 * Serves the editor to the page, and keeps it up to date from the site without a new APK; see [EditorVersions].
 *
 * `updateEditor {}` looks for a newer version, downloads it and answers `{"ready"}`: whether the next load of the page
 * brings a newer one. It fails only when the site gave no answer and none was downloaded before. The page asks, as it knows when nobody is disturbed by a reload. The shell also looks once as it
 * starts, so that a version whose page does not start is replaced by the next.
 */
class EditorFiles(private val context: Context, bridge: ShellBridge) : WebViewAssetLoader.PathHandler {
    private val versions = versions(context.applicationContext)
    private val main = Handler(Looper.getMainLooper())

    init {
        bridge.command("updateEditor") { _, reply ->
            io.execute {
                val failure = update().exceptionOrNull()
                val ready = versions.hasNewer
                main.post {
                    if (failure == null || ready) {
                        reply.result(JSONObject().put("ready", ready))
                    } else {
                        reply.error("failed", failure.message ?: failure.toString())
                    }
                }
            }
        }
        io.execute { update() }
    }

    /** To be called before a page of [ShellBridge.BUNDLED_ORIGIN] loads: it gets the newest version. */
    fun openNewest() = versions.openNewest()

    override fun handle(path: String): WebResourceResponse {
        val content = when (val source = versions.find(path)) {
            is EditorVersions.Source.Bundled -> context.assets.open(source.path)
            is EditorVersions.Source.Downloaded -> source.file.inputStream()
            // A response without content is a failed request; without a response the WebView would ask the network.
            null -> return WebResourceResponse(null, null, null)
        }
        val mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(path.substringAfterLast('.')) ?: "text/plain"
        return WebResourceResponse(mime, null, content)
    }

    private fun update() = runCatching { versions.update() }
        .onSuccess { Log.i(TAG, if (versions.hasNewer) "a newer editor is ready" else "the editor is up to date") }
        .onFailure { Log.w(TAG, "could not update the editor: $it") }

    private companion object {
        const val TAG = "PaintShell"
        const val TIMEOUT_MS = 30_000

        /** One at a time, also when the activity was started again meanwhile. */
        val io = Executors.newSingleThreadExecutor()
        private var versions: EditorVersions? = null

        /** Those of the process, which outlives an activity. */
        @Synchronized
        fun versions(context: Context) = versions ?: EditorVersions(
            File(context.noBackupFilesDir, "editor"),
            context.assets.open(EditorVersions.MANIFEST).use { it.readBytes().decodeToString() },
            ::fetch
        ).also { versions = it }

        fun fetch(path: String): InputStream {
            val connection = URL("${BuildConfig.EDITOR_SITE}/$path").openConnection() as HttpURLConnection
            connection.connectTimeout = TIMEOUT_MS
            connection.readTimeout = TIMEOUT_MS
            connection.useCaches = false
            connection.instanceFollowRedirects = false
            if (connection.responseCode != HttpURLConnection.HTTP_OK) {
                connection.disconnect()
                error("The site answered ${connection.responseCode} for $path")
            }

            return connection.inputStream
        }
    }
}
