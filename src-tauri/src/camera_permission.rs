//! Lets the app's own page use the camera, for the hand scanner of the 3D tool. The page asks the
//! user itself before it turns the camera on, and the privacy settings of the system still apply.
//! macOS needs nothing here: `wry` leaves the question to the system (`NSCameraUsageDescription`).

#[cfg(target_os = "windows")]
pub fn allow_camera(core: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_PERMISSION_KIND, COREWEBVIEW2_PERMISSION_KIND_CAMERA, COREWEBVIEW2_PERMISSION_STATE_ALLOW,
    };
    use webview2_com::{take_pwstr, PermissionRequestedEventHandler};

    let handler = PermissionRequestedEventHandler::create(Box::new(|_, args| {
        let Some(args) = args else { return Ok(()) };
        unsafe {
            let mut kind = COREWEBVIEW2_PERMISSION_KIND::default();
            args.PermissionKind(&mut kind)?;
            let mut uri = windows_core::PWSTR::null();
            args.Uri(&mut uri)?;
            if kind == COREWEBVIEW2_PERMISSION_KIND_CAMERA && is_app_page(&take_pwstr(uri)) {
                args.SetState(COREWEBVIEW2_PERMISSION_STATE_ALLOW)?;
            }
        }
        Ok(())
    }));
    let mut token = 0;
    if let Err(err) = unsafe { core.add_PermissionRequested(&handler, &mut token) } {
        eprintln!("[camera] Could not watch permission requests: {err}");
    }
}

#[cfg(target_os = "linux")]
pub fn allow_camera(webview: &webkit2gtk::WebView) {
    use gtk::glib::prelude::Cast;
    use webkit2gtk::{
        PermissionRequestExt, SettingsExt, UserMediaPermissionRequest, UserMediaPermissionRequestExt, WebViewExt,
    };
    if let Some(settings) = WebViewExt::settings(webview) {
        settings.set_enable_media_stream(true);
    }
    webview.connect_permission_request(|webview, request| {
        let Some(media) = request.downcast_ref::<UserMediaPermissionRequest>() else { return false };
        let is_app = webview.uri().is_some_and(|uri| is_app_page(&uri));
        if !is_app || !media.is_for_video_device() || media.is_for_audio_device() {
            return false;
        }
        request.allow();
        true
    });
}

#[cfg(any(target_os = "windows", target_os = "linux", test))]
fn is_app_page(uri: &str) -> bool {
    let origins: &[&str] = if cfg!(debug_assertions) {
        &["http://tauri.localhost", "https://tauri.localhost", "tauri://localhost", "http://localhost:1420"]
    } else {
        &["http://tauri.localhost", "https://tauri.localhost", "tauri://localhost"]
    };
    origins
        .iter()
        .any(|origin| uri.strip_prefix(origin).is_some_and(|rest| rest.is_empty() || rest.starts_with('/')))
}

#[cfg(test)]
mod tests {
    use super::is_app_page;

    #[test]
    fn only_the_app_itself_may_use_the_camera() {
        assert!(is_app_page("http://tauri.localhost/"));
        assert!(is_app_page("tauri://localhost"));
        assert!(!is_app_page("http://tauri.localhost.example.com/"));
        assert!(!is_app_page("https://example.com/"));
    }
}
