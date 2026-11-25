package com.happyuky7.vtuber_lithing

import android.Manifest
import android.app.Activity
import android.content.pm.PackageManager
import android.media.MediaScannerConnection
import android.os.Build
import android.os.Environment
import android.webkit.WebView
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin

@InvokeArg
class ScanArgs {
  lateinit var path: String
  var mime: String? = null
}

/**
 * Native half of src-tauri/src/public_storage.rs: resolves the shared Documents and Movies
 * folders and asks the media scanner to index finished files so they show up in the gallery
 * and over USB straight away. The file writes themselves happen in Rust.
 */
@TauriPlugin
class PublicStoragePlugin(private val activity: Activity) : Plugin(activity) {
  override fun load(webView: WebView) {
    super.load(webView)
    // Android 9 and older need the legacy permission to write shared storage; newer versions
    // let an app create files in Documents and Movies without any permission.
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q &&
      ContextCompat.checkSelfPermission(activity, Manifest.permission.WRITE_EXTERNAL_STORAGE) != PackageManager.PERMISSION_GRANTED
    ) {
      ActivityCompat.requestPermissions(activity, arrayOf(Manifest.permission.WRITE_EXTERNAL_STORAGE), 4711)
    }
  }

  @Command
  fun publicDirs(invoke: Invoke) {
    @Suppress("DEPRECATION")
    val documents = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOCUMENTS)
    @Suppress("DEPRECATION")
    val movies = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MOVIES)
    val result = JSObject()
    result.put("documents", documents.absolutePath)
    result.put("movies", movies.absolutePath)
    invoke.resolve(result)
  }

  @Command
  fun scanFile(invoke: Invoke) {
    try {
      val args = invoke.parseArgs(ScanArgs::class.java)
      MediaScannerConnection.scanFile(activity.applicationContext, arrayOf(args.path), args.mime?.let { arrayOf(it) }, null)
      invoke.resolve()
    } catch (ex: Exception) {
      invoke.reject(ex.message)
    }
  }
}
