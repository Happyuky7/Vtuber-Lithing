//! Native tracking (feature `native-tracking`): the plugin as this app uses it.
//!
//! * The options src/app/native-tracking/client.ts sends to `start` (and the
//!   settings it sends to `update_settings`) deserialize into the plugin's types.
//! * The engine runs on a video file instead of a camera and its frames arrive.
//!   Set LITHING_TEST_VIDEO to a .y4m clip with a face to also check the face
//!   results; without it a generated grey clip only proves frames flow. Runs on
//!   the CPU, one thread, at the clip's real-time rate. Skipped without models.
#![cfg(all(feature = "native-tracking", any(windows, target_os = "linux")))]

use std::io::Write;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri_plugin_lithing_tracking::{start_tracking, stop_tracking, wire, StartOptions, TrackingState};

/// What NativeFaceTracker.start() sends, with the client's default settings.
fn client_start_options() -> serde_json::Value {
    serde_json::json!({
        "camera": { "index": 0, "width": 640, "height": 480, "fps": 60 },
        "provider": "auto",
        "settings": {
            "faceFps": 30, "handFps": 12, "handsEnabled": false, "tongueEnabled": false,
            "tongueTuning": { "sensitivity": 1, "inLevel": 0.08, "outLevel": 0.46 }, "tongueFps": 15,
            "face": { "mirror": true, "glassesMode": false, "lowLight": false, "highLight": false, "stability": 0.72 },
            "hands": { "mirror": true, "quality": "balanced", "fingerSmoothing": 0.5, "lowLight": false, "highLight": false },
            "includeRaw": false
        }
    })
}

#[test]
fn client_options_deserialize() {
    let mut json = client_start_options();
    json["settings"]["face"]["lowLight"] = true.into();
    json["settings"]["face"]["glassesMode"] = true.into();
    json["settings"]["hands"]["quality"] = "precise".into();
    json["settings"]["handsEnabled"] = true.into();
    let options: StartOptions = serde_json::from_value(json).expect("start options");
    assert_eq!(options.camera.index, 0);
    assert_eq!(options.provider.as_deref(), Some("auto"));
    assert!(options.settings.hands_enabled);
    assert!(options.settings.face.low_light);
    assert!(options.settings.face.glasses_mode);
    // An older or newer client may send fields this plugin does not know (or leave some out).
    let options: StartOptions = serde_json::from_value(serde_json::json!({ "settings": { "face": { "someFutureFilter": true } } })).expect("partial options");
    assert!(options.settings.face.mirror);
}

fn models_dir() -> Option<PathBuf> {
    let manifest = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    [manifest.join("native-runtime/models"), manifest.join("../vtuber-lithing-rust-native/models")]
        .into_iter()
        .find(|dir| dir.join("face_landmarks_detector.onnx").is_file() && dir.join("hand_landmarks_detector.onnx").is_file())
}

/// Two seconds of grey 4:2:0 video (no face): frames still go through every stage.
fn grey_clip() -> PathBuf {
    let path = std::env::temp_dir().join(format!("vtuber-lithing-grey-{}.y4m", std::process::id()));
    let mut file = std::fs::File::create(&path).unwrap();
    file.write_all(b"YUV4MPEG2 W320 H240 F30:1 Ip C420jpeg\n").unwrap();
    for frame in 0..60u32 {
        file.write_all(b"FRAME\n").unwrap();
        file.write_all(&vec![(60 + frame) as u8; 320 * 240]).unwrap();
        file.write_all(&vec![128u8; 2 * 160 * 120]).unwrap();
    }
    path
}

#[test]
fn video_frames_arrive() {
    let Some(models) = models_dir() else {
        eprintln!("skipped: no native tracking models (vtuber-lithing-rust-native/scripts/fetch_models)");
        return;
    };
    let footage = std::env::var_os("LITHING_TEST_VIDEO").map(PathBuf::from);
    let video = footage.clone().unwrap_or_else(grey_clip);
    let payloads: Arc<Mutex<Vec<Vec<u8>>>> = Arc::default();
    let sink = payloads.clone();
    let channel = Channel::new(move |body| {
        if let InvokeResponseBody::Raw(bytes) = body {
            sink.lock().unwrap().push(bytes);
        }
        Ok(())
    });
    let mut json = client_start_options();
    json["videoFile"] = video.display().to_string().into();
    json["provider"] = "cpu".into();
    json["cpuThreads"] = 1.into();
    json["modelsDir"] = models.display().to_string().into();
    json["settings"]["handsEnabled"] = true.into();
    let options: StartOptions = serde_json::from_value(json).unwrap();
    let state = TrackingState::default();
    let started = Instant::now();
    let status = start_tracking(&state, options, None, channel).expect("start");
    assert!(status.width > 0 && status.height > 0, "no video size: {status:?}");
    let wanted = 45;
    let deadline = Instant::now() + Duration::from_secs(40);
    while payloads.lock().unwrap().len() < wanted && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(50));
    }
    stop_tracking(&state);
    let payloads = payloads.lock().unwrap().clone();
    assert!(payloads.len() >= wanted, "only {} frames arrived", payloads.len());
    assert!(payloads.iter().all(|payload| payload.len() < 1024), "a frame left Tauri's one-message delivery");
    let frames: Vec<_> = payloads.iter().map(|payload| wire::decode(payload).expect("decode")).collect();
    assert!(frames.windows(2).all(|pair| pair[0].frame_id < pair[1].frame_id), "frames out of order");
    // Tracking values are sent even without a face (held or neutral); blendshapes only with one.
    let faces = frames.iter().filter(|frame| frame.flags & wire::FLAG_BLENDSHAPES != 0).count();
    let hands = frames.iter().filter(|frame| !frame.hands.is_empty()).count();
    eprintln!(
        "{} frames from {} ({}x{}) in {:.1} s: {faces} with a face, {hands} with hands, providers {} / {}",
        frames.len(),
        video.display(),
        status.width,
        status.height,
        started.elapsed().as_secs_f32(),
        status.face_provider,
        status.hand_provider
    );
    if footage.is_none() {
        let _ = std::fs::remove_file(&video);
        assert_eq!(faces, 0, "a face in a grey clip");
    } else {
        assert!(faces > frames.len() / 2, "the face was found in only {faces} of {} frames", frames.len());
        // The ranges the avatar side expects (face-tracker.ts TrackingData).
        for frame in frames.iter().filter(|frame| frame.flags & wire::FLAG_BLENDSHAPES != 0) {
            let tracking = &frame.tracking;
            for value in [tracking.mouth_open, tracking.blink_left, tracking.blink_right] {
                assert!((0.0..=1.0).contains(&value), "a 0-1 channel out of range: {tracking:?}");
            }
            assert!(tracking.head_yaw.abs() < 1.6 && tracking.head_pitch.abs() < 1.6 && tracking.head_roll.abs() < 1.6, "head angles are not radians: {tracking:?}");
            assert!(frame.flags & wire::FLAG_TRACKING != 0, "blendshapes without tracking values");
        }
    }
}
