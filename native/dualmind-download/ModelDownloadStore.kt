package com.danemadsen.maid.download

import android.app.DownloadManager
import android.content.Context
import android.net.Uri
import android.os.Environment
import java.io.File

/** System-owned transfers survive screen and JS runtime destruction. */
class ModelDownloadStore(private val context: Context) {
    private val manager = context.getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
    private val prefs = context.getSharedPreferences("dualmind_downloads", Context.MODE_PRIVATE)

    data class Snapshot(val id: Long, val status: Int, val reason: Int, val bytes: Long, val total: Long)

    @Synchronized
    fun enqueue(key: String, url: String, filename: String): Long {
        val uri = Uri.parse(url)
        require(uri.scheme == "https" && uri.host == "huggingface.co")
        require(filename.matches(Regex("[A-Za-z0-9][A-Za-z0-9._-]{0,199}")) && filename.endsWith(".gguf", true))
        require(key.isNotBlank())
        val previous = prefs.getLong(key, -1L)
        if (previous >= 0) {
            val existing = query(previous)
            if (existing != null && existing.status != DownloadManager.STATUS_FAILED) return previous
            if (existing != null) removeAndVerify(previous)
            check(prefs.edit().remove(key).commit()) { "Could not clear failed download identifier" }
        }
        val directory = requireNotNull(context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS))
        val unique = java.util.UUID.randomUUID().toString() + "-" + filename
        val destination = File(directory, unique)
        val request = DownloadManager.Request(uri)
            .setTitle(filename)
            .setDescription("DualMind model download")
            .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
            .setDestinationUri(Uri.fromFile(destination))
            .setAllowedOverMetered(true)
            .setAllowedOverRoaming(false)
        val id = manager.enqueue(request)
        if (!prefs.edit().putLong(key, id).commit()) {
            manager.remove(id)
            error("Could not persist download identifier")
        }
        return id
    }

    private fun queryRow(id: Long) =
        checkNotNull(manager.query(DownloadManager.Query().setFilterById(id))) {
            "Android download status unavailable"
        }

    fun query(id: Long): Snapshot? =
        queryRow(id).use { cursor ->
            if (!cursor.moveToFirst()) null else Snapshot(
                id,
                cursor.getInt(cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS)),
                cursor.getInt(cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_REASON)),
                cursor.getLong(cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_BYTES_DOWNLOADED_SO_FAR)),
                cursor.getLong(cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_TOTAL_SIZE_BYTES))
            )
        }

    @Synchronized
    fun completedUri(key: String): String {
        val id = prefs.getLong(key, -1L)
        require(id >= 0) { "Unknown download" }
        val snapshot = requireNotNull(query(id))
        check(snapshot.status == DownloadManager.STATUS_SUCCESSFUL)
        check(snapshot.total > 0 && snapshot.bytes == snapshot.total)
        val uri = requireNotNull(manager.getUriForDownloadedFile(id))
        requireNotNull(context.contentResolver.openInputStream(uri)).use(::requireGgufHeader)
        return uri.toString()
    }

    private fun requireGgufHeader(stream: java.io.InputStream) {
        val header = ByteArray(4)
        var offset = 0
        while (offset < header.size) {
            val count = stream.read(header, offset, header.size - offset)
            check(count > 0) { "Incomplete GGUF header" }
            offset += count
        }
        check(header.contentEquals(byteArrayOf(71, 71, 85, 70))) { "Invalid GGUF header" }
    }

    @Synchronized
    fun importCompleted(key: String): String {
        val uri = Uri.parse(completedUri(key))
        val id = prefs.getLong(key, -1L)
        val snapshot = requireNotNull(query(id))
        val directory = File(context.filesDir, "dualmind-models")
        check(directory.isDirectory || directory.mkdirs())
        val destination = File(directory, "$id.gguf")
        val temporary = File(directory, "$id.gguf.part")
        if (destination.exists()) {
            check(destination.isFile && destination.length() == snapshot.total) { "Existing model size mismatch" }
            // A cached copy can be corrupted even when the system's source file is intact.
            destination.inputStream().use(::requireGgufHeader)
            return Uri.fromFile(destination).toString()
        }
        try {
            val copied = requireNotNull(context.contentResolver.openInputStream(uri)).use { input ->
                java.io.FileOutputStream(temporary).use { output ->
                    val count = input.copyTo(output)
                    output.fd.sync()
                    count
                }
            }
            check(copied == snapshot.total && temporary.length() == snapshot.total) { "Incomplete model copy" }
            temporary.inputStream().use(::requireGgufHeader)
            check(temporary.renameTo(destination)) { "Could not finalize model file" }
            return Uri.fromFile(destination).toString()
        } finally {
            if (temporary.exists()) temporary.delete()
        }
    }

    fun tracked(): Map<String, Long> = prefs.all.mapNotNull { (key, value) ->
        (value as? Long)?.let { key to it }
    }.toMap()

    private fun removeAndVerify(id: Long) {
        manager.remove(id)
        // No cursor means no evidence. Keep the saved ID unless the row is absent.
        queryRow(id).use { check(!it.moveToFirst()) { "Android download still present" } }
    }

    @Synchronized
    fun cancel(key: String) {
        val id = prefs.getLong(key, -1L)
        if (id >= 0) removeAndVerify(id)
        check(prefs.edit().remove(key).commit())
    }
}
