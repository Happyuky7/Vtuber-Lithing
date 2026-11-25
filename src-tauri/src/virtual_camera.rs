#[cfg(target_os = "windows")]
use base64::Engine;
use serde::Serialize;
#[cfg(target_os = "windows")]
use std::path::PathBuf;
#[cfg(target_os = "windows")]
use std::{os::windows::process::CommandExt, process::Command};
use std::sync::{Mutex, OnceLock};

const VIRTUAL_CAMERA_NAME: &str = "Vtuber-Lithing Virtual Camera";
const CAMERA_CLSID: &str = "{A3FCE0F5-3493-419F-958A-ABA1250EC20B}";
const VIDEO_INPUT_CATEGORY: &str = "{860BB310-5D01-11D0-BD3B-00A0C911CE86}";

static CAMERA: OnceLock<Mutex<Option<ObsVirtualCamera>>> = OnceLock::new();

fn camera() -> &'static Mutex<Option<ObsVirtualCamera>> {
    CAMERA.get_or_init(|| Mutex::new(None))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VirtualCameraDriverStatus {
    installed: bool,
    registered_32_bit: bool,
    registered_64_bit: bool,
    installer_available: bool,
    branded: bool,
}

/// Off the main thread: it shells out to reg.exe several times, which stalls the window at startup.
#[tauri::command]
pub async fn virtual_camera_driver_status() -> Result<VirtualCameraDriverStatus, String> {
    tauri::async_runtime::spawn_blocking(driver_status)
        .await
        .map_err(|error| format!("Virtual camera status worker failed: {error}"))
}

#[tauri::command]
pub async fn install_virtual_camera_driver() -> Result<VirtualCameraDriverStatus, String> {
    tauri::async_runtime::spawn_blocking(install_virtual_camera_driver_blocking)
        .await
        .map_err(|error| format!("Virtual camera installer worker failed: {error}"))?
}

#[cfg(target_os = "windows")]
fn install_virtual_camera_driver_blocking() -> Result<VirtualCameraDriverStatus, String> {
    let before = driver_status();
    let installer = find_obs_virtual_camera_installer();
    if !before.installed && installer.is_none() {
        return Err(
            "OBS Studio with the Virtual Camera component was not found. Install OBS Studio first."
                .into(),
        );
    }

    let mut steps = Vec::new();
    if !before.installed {
        let directory = installer
            .as_ref()
            .and_then(|path| path.parent())
            .ok_or_else(|| "The OBS Virtual Camera directory is unavailable.".to_string())?;
        let dll_32 = directory.join("obs-virtualcam-module32.dll");
        let dll_64 = directory.join("obs-virtualcam-module64.dll");
        steps.push(format!(
            "\"%WINDIR%\\SysWOW64\\regsvr32.exe\" /i /s \"{}\"",
            dll_32.display()
        ));
        steps.push(format!(
            "\"%WINDIR%\\System32\\regsvr32.exe\" /i /s \"{}\"",
            dll_64.display()
        ));
    }
    for view in ["64", "32"] {
        steps.push(format!(
            "(reg.exe delete \"HKLM\\SOFTWARE\\Classes\\CLSID\\{VIDEO_INPUT_CATEGORY}\\Instance\\{{86C25A83-9CE4-47F7-8DBA-AF0CBA03A04C}}\" /f /reg:{view} >nul 2>&1 || ver >nul)"
        ));
        steps.push(format!(
            "reg.exe add \"HKLM\\SOFTWARE\\Classes\\CLSID\\{CAMERA_CLSID}\" /ve /t REG_SZ /d \"{VIRTUAL_CAMERA_NAME}\" /f /reg:{view}"
        ));
        steps.push(format!(
            "reg.exe add \"HKLM\\SOFTWARE\\Classes\\CLSID\\{VIDEO_INPUT_CATEGORY}\\Instance\\{CAMERA_CLSID}\" /v FriendlyName /t REG_SZ /d \"{VIRTUAL_CAMERA_NAME}\" /f /reg:{view}"
        ));
    }
    let command = steps.join(" && ");
    let escaped = command.replace('\'', "''");
    let elevated_script =
        format!("$command = '{escaped}'; cmd.exe /d /c $command; exit $LASTEXITCODE");
    let encoded_script = base64::engine::general_purpose::STANDARD.encode(
        elevated_script
            .encode_utf16()
            .flat_map(u16::to_le_bytes)
            .collect::<Vec<_>>(),
    );
    let script = format!(
        "$p = Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoProfile','-NonInteractive','-EncodedCommand','{encoded_script}') -Verb RunAs -Wait -PassThru; exit $p.ExitCode"
    );
    let result = Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-Command", &script])
        .status()
        .map_err(|error| format!("Could not open the virtual camera installer: {error}"))?;
    if !result.success() {
        return Err("Virtual camera installation or naming was cancelled or failed.".into());
    }
    let status = driver_status();
    if !status.installed {
        return Err("Windows did not register the 64-bit virtual camera driver.".into());
    }
    if !status.branded {
        return Err("Windows did not apply the Vtuber-Lithing camera name.".into());
    }
    Ok(status)
}
#[cfg(not(target_os = "windows"))]
fn install_virtual_camera_driver_blocking() -> Result<VirtualCameraDriverStatus, String> {
    Err("Virtual camera driver installation is only available on Windows.".into())
}

#[cfg(target_os = "windows")]
fn driver_status() -> VirtualCameraDriverStatus {
    let registered_32_bit = driver_registered("32");
    let registered_64_bit = driver_registered("64");
    VirtualCameraDriverStatus {
        installed: registered_64_bit,
        registered_32_bit,
        registered_64_bit,
        installer_available: registered_64_bit || find_obs_virtual_camera_installer().is_some(),
        branded: registered_64_bit && driver_branded("64"),
    }
}

#[cfg(not(target_os = "windows"))]
fn driver_status() -> VirtualCameraDriverStatus {
    VirtualCameraDriverStatus {
        installed: false,
        registered_32_bit: false,
        registered_64_bit: false,
        installer_available: false,
        branded: false,
    }
}

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[cfg(target_os = "windows")]
fn driver_registered(view: &str) -> bool {
    Command::new("reg.exe")
        .creation_flags(CREATE_NO_WINDOW)
        .args([
            "query",
            r"HKLM\SOFTWARE\Classes\CLSID\{A3FCE0F5-3493-419F-958A-ABA1250EC20B}",
            &format!("/reg:{view}"),
        ])
        .output()
        .map(|output| output.status.success())
        .unwrap_or(false)
}

#[cfg(target_os = "windows")]
fn driver_branded(view: &str) -> bool {
    let key = format!(r"HKLM\SOFTWARE\Classes\CLSID\{CAMERA_CLSID}");
    Command::new("reg.exe")
        .creation_flags(CREATE_NO_WINDOW)
        .args(["query", &key, "/ve", &format!("/reg:{view}")])
        .output()
        .map(|output| {
            output.status.success()
                && String::from_utf8_lossy(&output.stdout).contains(VIRTUAL_CAMERA_NAME)
        })
        .unwrap_or(false)
}
#[cfg(target_os = "windows")]
fn find_obs_virtual_camera_installer() -> Option<PathBuf> {
    ["ProgramFiles", "ProgramFiles(x86)"]
        .into_iter()
        .filter_map(std::env::var_os)
        .map(PathBuf::from)
        .map(|root| {
            root.join("obs-studio")
                .join("data")
                .join("obs-plugins")
                .join("win-dshow")
                .join("virtualcam-install.bat")
        })
        .find(|path| path.is_file())
}
#[tauri::command]
pub fn start_virtual_camera(width: u32, height: u32, fps: u32) -> Result<(), String> {
    if !driver_status().installed {
        return Err("Install the virtual camera driver before starting it.".into());
    }
    if !matches!(fps, 15 | 24 | 30 | 45 | 60 | 75 | 90 | 120)
        || width < 320
        || height < 180
        || width % 2 != 0
        || height % 2 != 0
    {
        return Err("Unsupported virtual camera format.".into());
    }
    let mut active = camera()
        .lock()
        .map_err(|_| "Virtual camera state is unavailable.")?;
    *active = None;
    *active = Some(ObsVirtualCamera::new(width, height, fps)?);
    Ok(())
}

#[tauri::command]
pub fn write_virtual_camera_frame(request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let nv12 = match request.body() {
        tauri::ipc::InvokeBody::Raw(bytes) => bytes,
        _ => return Err("Virtual camera frames must use binary IPC.".into()),
    };
    let timestamp = request
        .headers()
        .get("x-frame-timestamp")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse::<u64>().ok())
        .ok_or_else(|| "Invalid virtual camera timestamp.".to_string())?;
    let mut active = camera()
        .lock()
        .map_err(|_| "Virtual camera state is unavailable.")?;
    let output = active
        .as_mut()
        .ok_or_else(|| "Virtual camera is not active.".to_string())?;
    output.write_nv12(nv12, timestamp)
}
#[tauri::command]
pub fn stop_virtual_camera() -> Result<(), String> {
    let mut active = camera()
        .lock()
        .map_err(|_| "Virtual camera state is unavailable.")?;
    *active = None;
    Ok(())
}

#[cfg(target_os = "windows")]
struct ObsVirtualCamera {
    mapping: windows_sys::Win32::Foundation::HANDLE,
    view: *mut u8,
    size: usize,
    width: u32,
    height: u32,
}

#[cfg(target_os = "windows")]
unsafe impl Send for ObsVirtualCamera {}

#[cfg(target_os = "windows")]
#[repr(C)]
struct QueueHeader {
    write_idx: u32,
    read_idx: u32,
    state: u32,
    offsets: [u32; 3],
    queue_type: u32,
    cx: u32,
    cy: u32,
    _padding: u32,
    interval: u64,
    reserved: [u32; 8],
}

#[cfg(target_os = "windows")]
impl ObsVirtualCamera {
    fn new(width: u32, height: u32, fps: u32) -> Result<Self, String> {
        use std::{ffi::OsStr, os::windows::ffi::OsStrExt, ptr};
        use windows_sys::Win32::{
            Foundation::{CloseHandle, INVALID_HANDLE_VALUE},
            System::Memory::{
                CreateFileMappingW, MapViewOfFile, OpenFileMappingW, FILE_MAP_ALL_ACCESS,
                FILE_MAP_READ, PAGE_READWRITE,
            },
        };

        let name: Vec<u16> = OsStr::new("OBSVirtualCamVideo")
            .encode_wide()
            .chain(Some(0))
            .collect();
        unsafe {
            let existing = OpenFileMappingW(FILE_MAP_READ, 0, name.as_ptr());
            if !existing.is_null() {
                CloseHandle(existing);
                return Err(
                    "OBS Virtual Camera is already being used. Stop it in OBS first.".into(),
                );
            }
        }
        let frame_size = nv12_size(width, height);
        let header_size = align(usize::max(std::mem::size_of::<QueueHeader>(), 80), 32);
        let mut offsets = [0_u32; 3];
        let mut size = header_size;
        for offset in &mut offsets {
            *offset = size as u32;
            size = align(size + frame_size + 32, 32);
        }
        let mapping = unsafe {
            CreateFileMappingW(
                INVALID_HANDLE_VALUE,
                ptr::null(),
                PAGE_READWRITE,
                0,
                size as u32,
                name.as_ptr(),
            )
        };
        if mapping.is_null() {
            return Err(format!(
                "Could not create the OBS Virtual Camera queue (Windows error {}).",
                std::io::Error::last_os_error()
            ));
        }
        let view =
            unsafe { MapViewOfFile(mapping, FILE_MAP_ALL_ACCESS, 0, 0, size).Value as *mut u8 };
        if view.is_null() {
            unsafe {
                CloseHandle(mapping);
            }
            return Err(format!(
                "Could not map the OBS Virtual Camera queue (Windows error {}).",
                std::io::Error::last_os_error()
            ));
        }
        let header = QueueHeader {
            write_idx: 0,
            read_idx: 0,
            state: 1,
            offsets,
            queue_type: 0,
            cx: width,
            cy: height,
            _padding: 0,
            interval: 10_000_000 / fps as u64,
            reserved: [0; 8],
        };
        unsafe {
            ptr::write(view.cast::<QueueHeader>(), header);
        }
        Ok(Self {
            mapping,
            view,
            size,
            width,
            height,
        })
    }

    fn write_nv12(&mut self, nv12: &[u8], timestamp: u64) -> Result<(), String> {
        let expected = nv12_size(self.width, self.height);
        if nv12.len() != expected {
            return Err(format!(
                "Invalid NV12 frame size: expected {expected}, got {}.",
                nv12.len()
            ));
        }
        unsafe {
            let header = &mut *self.view.cast::<QueueHeader>();
            let next = std::ptr::read_volatile(&header.write_idx).wrapping_add(1);
            let index = next as usize % 3;
            let frame_base = self.view.add(header.offsets[index] as usize);
            std::ptr::write_unaligned(frame_base.cast::<u64>(), timestamp);
            std::ptr::copy_nonoverlapping(nv12.as_ptr(), frame_base.add(32), nv12.len());
            std::ptr::write_volatile(&mut header.write_idx, next);
            std::ptr::write_volatile(&mut header.read_idx, next);
            std::ptr::write_volatile(&mut header.state, 2);
        }
        Ok(())
    }
}

#[cfg(target_os = "windows")]
impl Drop for ObsVirtualCamera {
    fn drop(&mut self) {
        use windows_sys::Win32::{
            Foundation::CloseHandle,
            System::Memory::{UnmapViewOfFile, MEMORY_MAPPED_VIEW_ADDRESS},
        };
        unsafe {
            if !self.view.is_null() {
                let header = &mut *self.view.cast::<QueueHeader>();
                std::ptr::write_volatile(&mut header.state, 3);
                UnmapViewOfFile(MEMORY_MAPPED_VIEW_ADDRESS {
                    Value: self.view.cast(),
                });
            }
            if !self.mapping.is_null() {
                CloseHandle(self.mapping);
            }
        }
        self.view = std::ptr::null_mut();
        self.mapping = std::ptr::null_mut();
        self.size = 0;
    }
}

#[cfg(not(target_os = "windows"))]
struct ObsVirtualCamera {
    width: u32,
    height: u32,
}

#[cfg(not(target_os = "windows"))]
impl ObsVirtualCamera {
    fn new(_: u32, _: u32, _: u32) -> Result<Self, String> {
        Err("The native virtual camera currently requires Windows and OBS Virtual Camera.".into())
    }
    fn write_nv12(&mut self, _: &[u8], _: u64) -> Result<(), String> {
        Ok(())
    }
}

fn align(value: usize, alignment: usize) -> usize {
    (value + alignment - 1) & !(alignment - 1)
}

fn nv12_size(width: u32, height: u32) -> usize {
    (width as usize * height as usize * 3) / 2
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[cfg(target_os = "windows")]
    fn queue_header_matches_obs_layout() {
        assert_eq!(std::mem::size_of::<QueueHeader>(), 80);
        assert_eq!(align(80, 32), 96);
    }

    #[test]
    fn calculates_nv12_frame_size() {
        assert_eq!(nv12_size(1280, 720), 1_382_400);
    }
}
