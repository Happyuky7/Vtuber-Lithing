package com.happyuky7.vtuber_lithing

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.Plugin
import java.io.File

@InvokeArg
class InstallArgs {
  lateinit var path: String
}

/**
 * Native half of the Android self-update in src-tauri/src/app_updates.rs. Rust downloads the APK
 * into the cache and checks its Vtuber-Lithing signature; this only hands it to the system
 * installer, where the user confirms. Android itself refuses an APK signed with another key or
 * older than the installed version.
 */
@TauriPlugin
class AppUpdatePlugin(private val activity: Activity) : Plugin(activity) {
  @Command
  fun installApk(invoke: Invoke) {
    try {
      val args = invoke.parseArgs(InstallArgs::class.java)
      val file = File(args.path)
      // Only the cache folder Rust writes to; never an arbitrary path from the page.
      if (!file.canonicalPath.startsWith(File(activity.cacheDir, "updates").canonicalPath) || !file.isFile) {
        invoke.reject("The update file is not in the update folder.")
        return
      }
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !activity.packageManager.canRequestPackageInstalls()) {
        // "Install unknown apps" for this app: Android asks once; Update now continues after.
        val settings = Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + activity.packageName))
        activity.startActivity(settings)
        invoke.reject("permission: allow Vtuber-Lithing to install updates, then press Update now again")
        return
      }
      val uri = FileProvider.getUriForFile(activity, activity.packageName + ".fileprovider", file)
      val intent = Intent(Intent.ACTION_VIEW).apply {
        setDataAndType(uri, "application/vnd.android.package-archive")
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      activity.startActivity(intent)
      invoke.resolve()
    } catch (error: Exception) {
      invoke.reject(error.message ?: "Could not open the installer.")
    }
  }
}
