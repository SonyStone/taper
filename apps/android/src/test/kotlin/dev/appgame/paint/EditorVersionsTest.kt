package dev.appgame.paint

import dev.appgame.paint.EditorVersions.Source
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.FileNotFoundException
import java.security.MessageDigest

class EditorVersionsTest {
    @get:Rule
    val temporary = TemporaryFolder()

    private val apk = build("a", day = 1, "index.html" to "old page", "font.ttf" to "font", "old.js" to "old")
    private var site = build("b", day = 2, "index.html" to "new page", "font.ttf" to "font", "new.js" to "new")
    private val fetched = mutableListOf<String>()

    @Test
    fun `downloads only what changed, and serves it from the next load on`() {
        val versions = start()
        versions.update()
        assertTrue(versions.hasNewer)
        assertEquals(listOf("editor.json", "index.html", "new.js"), fetched)
        assertEquals("the page in use keeps its version", Source.Bundled("index.html"), versions.find("index.html"))
        assertEquals(Source.Bundled("old.js"), versions.find("old.js"))
        assertNull(versions.find("new.js"))

        versions.openNewest()
        assertEquals("new page", versions.text("index.html"))
        assertEquals("new", versions.text("new.js"))
        assertEquals(Source.Bundled("font.ttf"), versions.find("font.ttf"))
        assertNull(versions.find("old.js"))
        versions.update()
        assertFalse(versions.hasNewer)
    }

    @Test
    fun `starts with the version downloaded before, also without a connection`() {
        start().update()
        site = emptyMap()
        val versions = start()
        assertEquals("new page", versions.text("index.html"))
        assertThrows(FileNotFoundException::class.java) { versions.update() }
        assertFalse(versions.hasNewer)
        assertEquals("new page", versions.text("index.html"))
    }

    @Test
    fun `keeps its version until every file of the next is right, and goes on from there`() {
        val whole = site
        site = whole + ("new.js" to "<html>the site's page for a missing file</html>")
        val versions = start()
        assertThrows(IllegalStateException::class.java) { versions.update() }
        versions.openNewest()
        assertEquals(Source.Bundled("index.html"), versions.find("index.html"))
        assertEquals(Source.Bundled("index.html"), start().find("index.html"))

        site = whole
        fetched.clear()
        versions.update()
        assertTrue(versions.hasNewer)
        assertEquals(listOf("editor.json", "new.js"), fetched)
    }

    @Test
    fun `leaves a later build in place, and the same commit built again`() {
        site = build("0", day = 0, "index.html" to "older")
        val versions = start()
        versions.update()
        site = build("a", day = 3, "index.html" to "same commit")
        versions.update()
        assertFalse(versions.hasNewer)
        assertEquals(listOf("editor.json", "editor.json"), fetched)
    }

    @Test
    fun `prefers the APK installed later over the downloaded version`() {
        start().update()
        val versions = start(build("c", day = 3, "index.html" to "newer APK"))
        assertEquals(Source.Bundled("index.html"), versions.find("index.html"))
        versions.update()
        assertFalse(versions.hasNewer)
        assertEquals("files of the version before are removed", 0, stored())
    }

    @Test
    fun `falls back to the APK when a downloaded file is damaged, and downloads it again`() {
        start().update()
        temporary.root.resolve("files").listFiles()!!.forEach { it.writeText("") }
        val versions = start()
        assertEquals(Source.Bundled("index.html"), versions.find("index.html"))
        versions.update()
        assertTrue(versions.hasNewer)
        versions.openNewest()
        assertEquals("new page", versions.text("index.html"))
    }

    @Test
    fun `keeps the files of the page in use and of the newest version only`() {
        val versions = start()
        versions.update()
        versions.openNewest()
        site = build("c", day = 3, "index.html" to "newest page")
        versions.update()
        assertTrue(versions.hasNewer)
        assertEquals("new", versions.text("new.js"))
        versions.openNewest()
        versions.update()
        assertEquals(1, stored())
    }

    @Test
    fun `refuses a format it does not know`() {
        site = site + ("editor.json" to JSONObject(site.getValue("editor.json")).put("format", 2).toString())
        assertThrows(IllegalStateException::class.java) { start().update() }
    }

    private fun start(apk: Map<String, String> = this.apk) =
        EditorVersions(temporary.root, apk.getValue("editor.json")) { path ->
            fetched += path
            site[path]?.byteInputStream() ?: throw FileNotFoundException(path)
        }

    private fun stored() = temporary.root.resolve("files").list()!!.size

    private fun EditorVersions.text(path: String) = (find(path) as Source.Downloaded).file.readText()

    /** The files of a build with their `editor.json`. */
    private fun build(revision: String, day: Int, vararg files: Pair<String, String>): Map<String, String> {
        val listed = JSONObject()
        for ((path, text) in files) {
            val hash = MessageDigest.getInstance("SHA-256").digest(text.toByteArray())
            listed.put(path, JSONObject().put("sha256", hash.joinToString("") { "%02x".format(it) }).put("size", text.length))
        }
        val manifest = JSONObject().put("format", 1).put("revision", revision)
            .put("builtAt", "2026-01-0${day + 1}T00:00:00.000Z").put("files", listed)
        return mapOf(*files) + ("editor.json" to manifest.toString())
    }
}
