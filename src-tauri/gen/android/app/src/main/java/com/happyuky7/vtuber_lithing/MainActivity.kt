package com.happyuky7.vtuber_lithing

import android.Manifest
import android.content.pm.PackageManager
import android.graphics.Color
import android.os.Bundle
import android.view.View
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

class MainActivity : TauriActivity() {
  /** Latest insets in CSS pixels, for the page to pull when it loads (see AndroidBridge.insets). */
  @Volatile private var insetsJson: String = "{}"
  private var webViewRef: WebView? = null
  /** The user answered the last microphone request (allowed or not), see AndroidBridge.requestMicrophone. */
  @Volatile private var microphoneAnswered = false

  override fun onCreate(savedInstanceState: Bundle?) {
    // The interface is always dark: light status and navigation bar icons over transparent
    // bars, whatever the system theme, so the app's own top bar colours the status bar.
    enableEdgeToEdge(
      statusBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
      navigationBarStyle = SystemBarStyle.dark(Color.TRANSPARENT)
    )
    super.onCreate(savedInstanceState)
  }

  override fun onWebViewCreate(webView: WebView) {
    webViewRef = webView
    webView.addJavascriptInterface(AndroidBridge(), "VtuberLithingAndroid")

    // The page scrolls inside its own panels; the web view's View-level scrollbar (drawn by
    // Android over the whole page, out of reach of ::-webkit-scrollbar) and its overscroll
    // glow only made it look like a web page.
    webView.isVerticalScrollBarEnabled = false
    webView.isHorizontalScrollBarEnabled = false
    webView.overScrollMode = View.OVER_SCROLL_NEVER

    // Edge-to-edge: the page draws under the system bars and pads itself with these values
    // (src/android/mobile.css, --android-inset-*). Older WebViews leave env(safe-area-inset-*)
    // at 0, so the insets are handed over explicitly. While the keyboard is open the web view
    // stops above it, the way adjustResize did before edge-to-edge.
    ViewCompat.setOnApplyWindowInsetsListener(webView) { view, insets ->
      val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
      val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
      val keyboard = if (ime.bottom > bars.bottom) ime.bottom else 0
      val params = view.layoutParams
      if (params is ViewGroup.MarginLayoutParams && params.bottomMargin != keyboard) {
        params.bottomMargin = keyboard
        view.layoutParams = params
      }
      val density = view.resources.displayMetrics.density
      val top = bars.top / density
      val right = bars.right / density
      val bottom = if (keyboard > 0) 0f else bars.bottom / density
      val left = bars.left / density
      insetsJson = "{\"top\":$top,\"right\":$right,\"bottom\":$bottom,\"left\":$left}"
      view.post {
        (view as WebView).evaluateJavascript(
          "(function(s){s.setProperty('--android-inset-top','${top}px');s.setProperty('--android-inset-right','${right}px');" +
            "s.setProperty('--android-inset-bottom','${bottom}px');s.setProperty('--android-inset-left','${left}px');})(document.documentElement.style)",
          null
        )
      }
      ViewCompat.onApplyWindowInsets(view, insets)
    }
    ViewCompat.requestApplyInsets(webView)
  }

  override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
    super.onRequestPermissionsResult(requestCode, permissions, grantResults)
    if (requestCode == MICROPHONE_REQUEST) microphoneAnswered = true
  }

  /** window.VtuberLithingAndroid: what the page cannot learn from the web view on its own. */
  inner class AndroidBridge {
    /** Settings → Accessibility → Text size → System follows this (1.0 = the default size). */
    @JavascriptInterface
    fun fontScale(): Float = resources.configuration.fontScale

    /** A fixed text size asks for 100 so the app's own scale replaces the system one instead of stacking. */
    @JavascriptInterface
    fun setTextZoom(percent: Int) {
      val zoom = percent.coerceIn(50, 300)
      runOnUiThread { webViewRef?.settings?.textZoom = zoom }
    }

    @JavascriptInterface
    fun insets(): String = insetsJson

    /**
     * The microphone needs Android's own permission before getUserMedia can open it; without it
     * the first try failed silently (and switched the microphone mouth off) until the user found
     * the Permissions button. The page asks here first (src/app/android-microphone.ts).
     */
    @JavascriptInterface
    fun microphoneGranted(): Boolean =
      ContextCompat.checkSelfPermission(this@MainActivity, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

    @JavascriptInterface
    fun requestMicrophone() {
      microphoneAnswered = false
      runOnUiThread {
        if (microphoneGranted()) microphoneAnswered = true
        else ActivityCompat.requestPermissions(this@MainActivity, arrayOf(Manifest.permission.RECORD_AUDIO), MICROPHONE_REQUEST)
      }
    }

    @JavascriptInterface
    fun microphoneAnswered(): Boolean = microphoneAnswered
  }

  private companion object {
    const val MICROPHONE_REQUEST = 4711
  }
}
