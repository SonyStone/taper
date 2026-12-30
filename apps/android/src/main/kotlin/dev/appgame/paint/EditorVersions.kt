package dev.appgame.paint

import org.json.JSONObject
import java.io.File
import java.io.InputStream
import java.io.OutputStream
import java.security.DigestOutputStream
import java.security.MessageDigest
import java.time.Instant

/**
 * The versions of the editor on this device: the one in the APK, and a newer one [update] downloaded into [folder].
 *
 * A version is described by its `editor.json`, which `apps/studio/editorManifest.ts` writes into every build: when it
 * was built, and each file with its hash. The later build wins, so an APK installed over a downloaded version brings its
 * own editor, until the site has a later one. Downloaded files are kept by their hash, so a version takes only the
 * files that neither the APK nor the version before has, and an interrupted download goes on where it stopped. A
 * version counts only once all its files are here.
 *
 * [find] answers for one version, the opened one, until [openNewest]: a page must never get files of two versions.
 * [update] must not run twice at once; the rest may be called from any thread.
 *
 * @param bundledManifest the `editor.json` of the APK.
 * @param fetch opens a file of the site's version by its path, or throws.
 */
class EditorVersions(private val folder: File, bundledManifest: String, private val fetch: (path: String) -> InputStream) {
    private val files = File(folder, "files")
    private val manifest = File(folder, MANIFEST)
    private val bundled = Version(bundledManifest)
    private val bundledPaths = bundled.files.entries.associate { (path, file) -> file.sha256 to path }

    @Volatile
    private var newest = downloaded() ?: bundled

    @Volatile
    private var opened = newest

    /** Where a file of the opened version is. */
    sealed interface Source {
        /** In the APK's assets, under [path]. */
        data class Bundled(val path: String) : Source

        data class Downloaded(val file: File) : Source
    }

    /** The file of the opened version at [path], or `null` when it has none. */
    fun find(path: String): Source? {
        val file = opened.files[path] ?: return null
        return bundledPaths[file.sha256]?.let(Source::Bundled) ?: Source.Downloaded(stored(file))
    }

    /** Whether there is a newer version than the opened one, complete on the device. */
    val hasNewer: Boolean
        get() = newest !== opened

    /** Opens the newest version, for a page that is about to load. */
    fun openNewest() {
        opened = newest
    }

    /**
     * Downloads the site's version when it is newer than any here, and removes files no version needs. Throws when the site cannot be reached, or its files are not those
     * its `editor.json` names, as for a moment while it changes to another version.
     */
    fun update() {
        val text = fetch(MANIFEST).use { it.readBytes().decodeToString() }
        val offered = Version(text)
        if (offered.replaces(newest)) {
            files.mkdirs()
            for ((path, file) in offered.files) {
                if (file.sha256 !in bundledPaths && !isStored(file)) {
                    download(path, file)
                }
            }
            write(manifest) { it.write(text.toByteArray()) }
            newest = offered
        }

        val needed = (opened.files.values + newest.files.values).map { it.sha256 }.toSet()
        files.listFiles()?.filter { it.name !in needed }?.forEach { it.delete() }
    }

    /** The version downloaded earlier, unless the APK has a later one or a file of it is gone. */
    private fun downloaded(): Version? {
        if (!manifest.isFile) {
            return null
        }

        return Version(manifest.readText()).takeIf { version ->
            version.replaces(bundled) && version.files.values.all { it.sha256 in bundledPaths || isStored(it) }
        }
    }

    private fun download(path: String, file: VersionFile) {
        val hash = MessageDigest.getInstance("SHA-256")
        write(stored(file)) { output ->
            fetch(path).use { it.copyTo(DigestOutputStream(output, hash)) }
            val received = hash.digest().joinToString("") { "%02x".format(it) }
            check(received == file.sha256) { "The site's $path is not the file its $MANIFEST names" }
        }
    }

    /** Writes [target] whole or not at all. */
    private fun write(target: File, content: (OutputStream) -> Unit) {
        val part = File(target.parentFile, "${target.name}.part")
        try {
            part.outputStream().use {
                content(it)
                it.fd.sync()
            }
            check(part.renameTo(target)) { "Could not store ${target.name}" }
        } finally {
            part.delete()
        }
    }

    private fun stored(file: VersionFile) = File(files, file.sha256)

    private fun isStored(file: VersionFile) = stored(file).length() == file.size && stored(file).isFile

    /** One build of the editor, read from its `editor.json`. */
    private class Version(manifest: String) {
        val files: Map<String, VersionFile>
        private val revision: String?
        private val builtAt: Instant

        init {
            val json = JSONObject(manifest)
            check(json.getInt("format") == FORMAT) { "This app cannot read $MANIFEST of format ${json.getInt("format")}" }
            revision = if (json.isNull("revision")) null else json.getString("revision")
            builtAt = Instant.parse(json.getString("builtAt"))
            val entries = json.getJSONObject("files")
            files = entries.keys().asSequence().associateWith { path ->
                val file = entries.getJSONObject(path)
                VersionFile(file.getString("sha256"), file.getLong("size"))
            }
        }

        /** Built later, and from another commit: the site and the APK build the same one separately. */
        fun replaces(other: Version) = builtAt > other.builtAt && (revision == null || revision != other.revision)
    }

    private class VersionFile(val sha256: String, val size: Long) {
        init {
            // It names the file on the device.
            check(HASH.matches(sha256)) { "$MANIFEST has a malformed hash" }
        }
    }

    companion object {
        /** Describes a version, beside its files. */
        const val MANIFEST = "editor.json"

        private const val FORMAT = 1
        private val HASH = Regex("[0-9a-f]{64}")
    }
}
