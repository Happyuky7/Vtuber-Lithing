//! The optional, anonymous hardware survey (HARDWARE_SURVEY_POLICY.md).
//!
//! The report holds only the processor, the installed memory, the graphics cards, the
//! operating system family and the app version; no identifier of any kind, so reports
//! cannot be linked to each other or to a person. It is built here, in Rust, both for
//! the "See what is sent" view and for sending, so the page can neither add to it nor
//! change it. When to ask and when to send (consent, every 30 days or on a hardware
//! change) is decided by the page (src/app/hardware-survey.ts); only official releases
//! send, the same rule as the self-update.

// Android has only the "unsupported" commands; the probe and the report are desktop code.
#![cfg_attr(not(desktop), allow(dead_code))]

use serde::Serialize;
use std::sync::Mutex;

const ENDPOINT: &str = "https://vtuber-lithing.happyuky7.com/api/hardware-survey";
const SCHEMA: u32 = 1;
const MAX_MODEL_CHARS: usize = 96;
const MAX_GPUS: usize = 4;

/// What the machine reports, unprocessed. Names are kept as the system gives them, because
/// Settings stores the chosen graphics adapter by its name (commands::list_hardware_devices).
#[derive(Debug, Clone, Default)]
pub struct HardwareProbe {
    pub cpu: String,
    /// The CPU maker as the system names it (`AuthenticAMD`, `GenuineIntel`…), when the model does not say.
    pub cpu_vendor: String,
    /// Logical processors; 0 when unknown.
    pub threads: u32,
    /// Installed memory in bytes; 0 when unknown.
    pub ram_bytes: u64,
    pub gpus: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SurveyPayload {
    schema: u32,
    app_version: String,
    os: &'static str,
    cpu: SurveyCpu,
    ram_gb: u32,
    gpus: Vec<SurveyGpu>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct SurveyCpu {
    model: String,
    vendor: &'static str,
    threads: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct SurveyGpu {
    model: String,
    vendor: &'static str,
    integrated: bool,
}

/// Hardware does not change while the app runs, and on Windows each probe starts PowerShell
/// (seconds on a cold start), so the first good answer is kept for the tutorial, the
/// preview and the report alike.
static PROBE: Mutex<Option<HardwareProbe>> = Mutex::new(None);

/// The machine's hardware, probed once per run (a failed probe is tried again next time).
pub fn probe() -> HardwareProbe {
    if let Some(cached) = PROBE.lock().ok().and_then(|cached| cached.clone()) {
        return cached;
    }
    let probed = probe_system();
    if !probed.cpu.is_empty() || !probed.gpus.is_empty() {
        if let Ok(mut cached) = PROBE.lock() {
            *cached = Some(probed.clone());
        }
    }
    probed
}

#[cfg(target_os = "windows")]
fn probe_system() -> HardwareProbe {
    // One PowerShell process for every query; each start costs far more than the queries.
    // Win32_PhysicalMemory is the installed memory; TotalPhysicalMemory (what Windows can use,
    // less what the firmware and an integrated GPU reserve) is the fallback when it is empty,
    // as in some virtual machines.
    let lines = crate::commands::powershell_lines(
        "$s = Get-CimInstance Win32_ComputerSystem; 'ramtotal|' + $s.TotalPhysicalMemory; 'threads|' + $s.NumberOfLogicalProcessors; \
         'ram|' + (Get-CimInstance Win32_PhysicalMemory | Measure-Object -Property Capacity -Sum).Sum; \
         (Get-CimInstance Win32_Processor | Select-Object -First 1 | ForEach-Object { 'cpu|' + $_.Name; 'cpuvendor|' + $_.Manufacturer }); \
         (Get-CimInstance Win32_VideoController | ForEach-Object { 'gpu|' + $_.Name })",
    );
    let mut probe = HardwareProbe::default();
    let mut usable_ram = 0u64;
    for line in lines {
        let Some((kind, value)) = line.split_once('|') else { continue };
        let value = value.trim();
        if value.is_empty() {
            continue;
        }
        match kind {
            "cpu" => probe.cpu = value.to_owned(),
            "cpuvendor" => probe.cpu_vendor = value.to_owned(),
            "threads" => probe.threads = value.parse().unwrap_or(0),
            "ram" => probe.ram_bytes = value.parse().unwrap_or(0),
            "ramtotal" => usable_ram = value.parse().unwrap_or(0),
            "gpu" => probe.gpus.push(value.to_owned()),
            _ => {}
        }
    }
    // The installed sum is never below what Windows can use; if it is, the module list was wrong.
    if probe.ram_bytes < usable_ram {
        probe.ram_bytes = usable_ram;
    }
    probe
}

#[cfg(not(target_os = "windows"))]
fn probe_system() -> HardwareProbe {
    let cpuinfo = std::fs::read_to_string("/proc/cpuinfo").unwrap_or_default();
    let (cpu, cpu_vendor, threads) = parse_cpuinfo(&cpuinfo);
    HardwareProbe {
        cpu,
        cpu_vendor,
        threads,
        ram_bytes: linux_installed_memory(),
        gpus: linux_gpus(),
    }
}

/// Model, maker and logical processors from /proc/cpuinfo. ARM boards often have no
/// `model name`; `Hardware` names the chip there.
#[cfg_attr(target_os = "windows", allow(dead_code))]
fn parse_cpuinfo(text: &str) -> (String, String, u32) {
    let mut model = String::new();
    let mut hardware = String::new();
    let mut vendor = String::new();
    let mut threads = 0u32;
    for line in text.lines() {
        let Some((key, value)) = line.split_once(':') else { continue };
        let (key, value) = (key.trim(), value.trim());
        match key {
            "processor" => threads += 1,
            "model name" if model.is_empty() => model = value.to_owned(),
            "Hardware" if hardware.is_empty() => hardware = value.to_owned(),
            "vendor_id" if vendor.is_empty() => vendor = value.to_owned(),
            _ => {}
        }
    }
    (if model.is_empty() { hardware } else { model }, vendor, threads)
}

/// Installed memory: the online memory blocks (what `lsmem` adds up, close to the modules'
/// size), or MemTotal, which leaves out what the kernel and firmware reserve.
#[cfg(not(target_os = "windows"))]
fn linux_installed_memory() -> u64 {
    let root = std::path::Path::new("/sys/devices/system/memory");
    let block = std::fs::read_to_string(root.join("block_size_bytes"))
        .ok()
        .and_then(|text| u64::from_str_radix(text.trim(), 16).ok())
        .unwrap_or(0);
    if block > 0 {
        let online = std::fs::read_dir(root)
            .map(|entries| {
                entries
                    .flatten()
                    .filter(|entry| entry.file_name().to_string_lossy().starts_with("memory"))
                    .filter(|entry| std::fs::read_to_string(entry.path().join("online")).is_ok_and(|state| state.trim() == "1"))
                    .count() as u64
            })
            .unwrap_or(0);
        if online > 0 {
            return online * block;
        }
    }
    let meminfo = std::fs::read_to_string("/proc/meminfo").unwrap_or_default();
    meminfo
        .lines()
        .find_map(|line| line.strip_prefix("MemTotal:"))
        .and_then(|value| value.trim().trim_end_matches("kB").trim().parse::<u64>().ok())
        .map(|kib| kib * 1024)
        .unwrap_or(0)
}

/// Display controllers from `lspci -mm` (pciutils, present on nearly every desktop distro).
/// Without it nothing is listed: the PCI ids alone do not name a model.
#[cfg(not(target_os = "windows"))]
fn linux_gpus() -> Vec<String> {
    std::process::Command::new("lspci")
        .arg("-mm")
        .output()
        .ok()
        .filter(|output| output.status.success())
        .map(|output| parse_lspci(&String::from_utf8_lossy(&output.stdout)))
        .unwrap_or_default()
}

/// `01:00.0 "VGA compatible controller" "NVIDIA Corporation" "GA104 [GeForce RTX 3070]" -ra1 "…" "…"`
/// becomes `NVIDIA GeForce RTX 3070`: the maker's short name and the marketing name in brackets.
#[cfg_attr(target_os = "windows", allow(dead_code))]
fn parse_lspci(text: &str) -> Vec<String> {
    text.lines()
        .filter_map(|line| {
            let fields: Vec<&str> = line.split('"').skip(1).step_by(2).collect();
            let (class, vendor, device) = (fields.first()?, fields.get(1)?, fields.get(2)?);
            if !matches!(*class, "VGA compatible controller" | "3D controller" | "Display controller") {
                return None;
            }
            let vendor_lower = vendor.to_ascii_lowercase();
            let maker = if vendor_lower.contains("nvidia") {
                "NVIDIA".to_owned()
            } else if vendor_lower.contains("advanced micro devices") || vendor_lower.contains("amd") || vendor_lower.contains("ati ") {
                "AMD".to_owned()
            } else if vendor_lower.contains("intel") {
                "Intel".to_owned()
            } else {
                vendor.trim_end_matches(", Inc.").trim_end_matches(" Corporation").trim().to_owned()
            };
            let name = match (device.rfind('['), device.rfind(']')) {
                (Some(start), Some(end)) if end > start + 1 => &device[start + 1..end],
                _ => device,
            };
            Some(format!("{maker} {}", name.trim()))
        })
        .collect()
}

/// The report for `probe`, cleaned: trademark signs removed, names capped at 96 characters,
/// virtual and remote-desktop adapters left out, at most four graphics cards.
pub fn build_payload(probe: &HardwareProbe, os: &'static str, app_version: &str) -> SurveyPayload {
    let cpu_model = clean_model(&probe.cpu);
    let cpu_vendor = match cpu_vendor(&cpu_model) {
        "other" => cpu_vendor(&probe.cpu_vendor),
        vendor => vendor,
    };
    let threads = if probe.threads > 0 {
        probe.threads
    } else {
        std::thread::available_parallelism().map(|count| count.get() as u32).unwrap_or(1)
    };
    let gpus = probe
        .gpus
        .iter()
        .map(|name| clean_model(name))
        .filter(|name| name != "Unknown" && !virtual_adapter(name))
        .take(MAX_GPUS)
        .map(|model| SurveyGpu { vendor: gpu_vendor(&model), integrated: gpu_integrated(&model), model })
        .collect();
    SurveyPayload {
        schema: SCHEMA,
        app_version: app_version.to_owned(),
        os,
        cpu: SurveyCpu { model: cpu_model, vendor: cpu_vendor, threads },
        ram_gb: ram_gb(probe.ram_bytes),
        gpus,
    }
}

/// Total memory rounded to the nearest whole GB (GiB, as Windows and Linux count it).
fn ram_gb(bytes: u64) -> u32 {
    const GIB: u64 = 1024 * 1024 * 1024;
    ((bytes + GIB / 2) / GIB) as u32
}

/// Trademark signs out, spaces collapsed, at most 96 characters.
fn clean_model(name: &str) -> String {
    let mut text = name.to_owned();
    for mark in ["(R)", "(r)", "(TM)", "(tm)", "(Tm)", "®", "™"] {
        text = text.replace(mark, " ");
    }
    let text: String = text.chars().map(|character| if character.is_control() { ' ' } else { character }).collect();
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if text.is_empty() {
        return "Unknown".to_owned();
    }
    text.chars().take(MAX_MODEL_CHARS).collect::<String>().trim_end().to_owned()
}

/// Display adapters that are not a graphics card: remote desktop, streaming, virtual displays,
/// virtual machines and Windows' fallback driver.
fn virtual_adapter(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    [
        "microsoft basic", "remote display", "remote desktop", "parsec", "virtual", "vmware", "virtualbox",
        "hyper-v", "citrix", "spacedesk", "displaylink", "mirage driver", "splashtop", "teamviewer", "anydesk",
        "radmin", "duet display", "qxl", "virtio", "bochs", "cirrus logic", "llvmpipe",
    ]
    .iter()
    .any(|word| lower.contains(word))
}

fn cpu_vendor(name: &str) -> &'static str {
    let lower = name.to_ascii_lowercase();
    if ["amd", "ryzen", "epyc", "athlon", "threadripper"].iter().any(|word| lower.contains(word)) {
        "amd"
    } else if ["intel", "xeon", "celeron", "pentium"].iter().any(|word| lower.contains(word)) {
        "intel"
    } else if lower.contains("apple") {
        "apple"
    } else if lower.contains("qualcomm") || lower.contains("snapdragon") {
        "qualcomm"
    } else {
        "other"
    }
}

fn gpu_vendor(name: &str) -> &'static str {
    let lower = name.to_ascii_lowercase();
    if ["nvidia", "geforce", "quadro"].iter().any(|word| lower.contains(word)) {
        "nvidia"
    } else if lower.contains("amd") || lower.contains("radeon") || lower.starts_with("ati ") {
        "amd"
    } else if lower.contains("intel") {
        "intel"
    } else {
        "other"
    }
}

/// A guess from the name: Intel graphics are integrated except the Arc A/B cards, AMD's are
/// dedicated except the APUs' (Radeon Graphics, Vega 3–11, the 6x0M–8x0M, and their Linux
/// code names); NVIDIA's are always dedicated.
pub fn gpu_integrated(name: &str) -> bool {
    let mut lower = name.to_ascii_lowercase();
    for mark in ["(r)", "(tm)", "®", "™"] {
        lower = lower.replace(mark, "");
    }
    let lower = lower.split_whitespace().collect::<Vec<_>>().join(" ");
    let words: Vec<&str> = lower.split(|character: char| !character.is_ascii_alphanumeric()).filter(|word| !word.is_empty()).collect();
    match gpu_vendor(&lower) {
        "intel" => {
            // Arc A770, Arc B580, Arc Pro A60 are cards; plain "Arc Graphics" is the Core Ultra iGPU.
            let discrete_arc = words.windows(2).any(|pair| {
                pair[0] == "arc"
                    && (pair[1] == "pro"
                        || (pair[1].len() > 1 && matches!(pair[1].as_bytes()[0], b'a' | b'b') && pair[1].as_bytes()[1].is_ascii_digit()))
            });
            !discrete_arc && !lower.contains("iris xe max")
        }
        "amd" => {
            let vega_card = lower.contains("rx vega") || lower.contains("vega 56") || lower.contains("vega 64") || lower.contains("frontier");
            let apu_model = words.iter().any(|word| {
                word.len() == 4 && word.ends_with('m') && word[..3].bytes().all(|byte| byte.is_ascii_digit()) && matches!(&word[..1], "6" | "7" | "8")
            });
            let code_name = [
                "raven", "picasso", "renoir", "lucienne", "cezanne", "barcelo", "rembrandt", "mendocino", "raphael",
                "phoenix", "hawk point", "strix", "krackan", "granite ridge", "van gogh",
            ]
            .iter()
            .any(|word| lower.contains(word));
            lower.contains("radeon graphics") || (lower.contains("vega") && !vega_card) || apu_model || code_name
        }
        "other" => lower.contains("adreno") || lower.contains("apple") || lower.contains("mali"),
        _ => false,
    }
}

#[cfg(desktop)]
mod desktop {
    use super::*;
    use std::time::Duration;

    pub(super) fn official() -> bool {
        cfg!(not(debug_assertions)) && cfg!(not(feature = "personal")) && option_env!("VTL_OFFICIAL_BUILD").is_some()
    }

    fn os() -> Option<&'static str> {
        if cfg!(target_os = "windows") {
            Some("windows")
        } else if cfg!(target_os = "linux") {
            Some("linux")
        } else {
            None
        }
    }

    async fn payload() -> Result<SurveyPayload, String> {
        let os = os().ok_or("unsupported")?;
        let probe = tauri::async_runtime::spawn_blocking(probe).await.map_err(|error| error.to_string())?;
        Ok(build_payload(&probe, os, env!("CARGO_PKG_VERSION")))
    }

    /// True only in official releases on Windows and Linux; nothing else may send.
    #[tauri::command]
    pub fn hardware_survey_available() -> bool {
        official() && os().is_some()
    }

    /// The exact report, as indented JSON, for "See what is sent" (and the page's change check).
    #[tauri::command]
    pub async fn hardware_survey_preview() -> Result<String, String> {
        serde_json::to_string_pretty(&payload().await?).map_err(|error| error.to_string())
    }

    /// Builds the report and sends it. Errors: `unsupported` (not an official release),
    /// `unavailable` (the processor could not be read), `rate-limited`, `rejected: <status>`,
    /// `unreachable: <detail>`.
    #[tauri::command]
    pub async fn hardware_survey_send() -> Result<(), String> {
        if !hardware_survey_available() {
            return Err("unsupported".into());
        }
        let payload = payload().await?;
        // A report without even the processor would only add noise to the statistics.
        if payload.cpu.model == "Unknown" {
            return Err("unavailable".into());
        }
        let body = serde_json::to_string(&payload).map_err(|error| error.to_string())?;
        tauri::async_runtime::spawn_blocking(move || {
            let agent: ureq::Agent = ureq::Agent::config_builder()
                .timeout_global(Some(Duration::from_secs(10)))
                .http_status_as_error(false)
                .max_redirects(0)
                .proxy(None)
                .user_agent(concat!("Vtuber-Lithing/", env!("CARGO_PKG_VERSION")))
                .build()
                .into();
            let response = agent
                .post(ENDPOINT)
                .header("Content-Type", "application/json")
                .send(body.as_bytes())
                .map_err(|error| format!("unreachable: {error}"))?;
            match response.status().as_u16() {
                200..=299 => Ok(()),
                429 => Err("rate-limited".into()),
                status => Err(format!("rejected: {status}")),
            }
        })
        .await
        .map_err(|error| format!("unreachable: {error}"))?
    }
}

#[cfg(desktop)]
pub use desktop::*;

#[cfg(not(desktop))]
#[tauri::command]
pub fn hardware_survey_available() -> bool {
    false
}

#[cfg(not(desktop))]
#[tauri::command]
pub async fn hardware_survey_preview() -> Result<String, String> {
    Err("unsupported".into())
}

#[cfg(not(desktop))]
#[tauri::command]
pub async fn hardware_survey_send() -> Result<(), String> {
    Err("unsupported".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    const GIB: u64 = 1024 * 1024 * 1024;

    fn probe(cpu: &str, gpus: &[&str]) -> HardwareProbe {
        HardwareProbe {
            cpu: cpu.into(),
            cpu_vendor: String::new(),
            threads: 16,
            ram_bytes: 32 * GIB,
            gpus: gpus.iter().map(|name| name.to_string()).collect(),
        }
    }

    #[test]
    fn payload_has_exactly_the_contract_fields() {
        let payload = build_payload(&probe("AMD Ryzen 7 5800X 8-Core Processor", &["NVIDIA GeForce RTX 3070"]), "windows", "1.0.0");
        let json = serde_json::to_value(&payload).unwrap();
        assert_eq!(
            json,
            serde_json::json!({
                "schema": 1, "appVersion": "1.0.0", "os": "windows",
                "cpu": { "model": "AMD Ryzen 7 5800X 8-Core Processor", "vendor": "amd", "threads": 16 },
                "ramGb": 32,
                "gpus": [{ "model": "NVIDIA GeForce RTX 3070", "vendor": "nvidia", "integrated": false }]
            })
        );
    }

    #[test]
    fn vendors_are_detected() {
        assert_eq!(cpu_vendor("Intel(R) Core(TM) i7-9700K CPU @ 3.60GHz"), "intel");
        assert_eq!(cpu_vendor("AMD Ryzen 9 7950X3D 16-Core Processor"), "amd");
        assert_eq!(cpu_vendor("Apple M2"), "apple");
        assert_eq!(cpu_vendor("Snapdragon(R) X Elite - X1E78100 - Qualcomm(R) Oryon(TM) CPU"), "qualcomm");
        assert_eq!(cpu_vendor("Hygon C86 3185"), "other");
        assert_eq!(gpu_vendor("NVIDIA GeForce GTX 1660 SUPER"), "nvidia");
        assert_eq!(gpu_vendor("AMD Radeon RX 7900 XTX"), "amd");
        assert_eq!(gpu_vendor("Intel(R) UHD Graphics 630"), "intel");
        assert_eq!(gpu_vendor("Moore Threads MTT S80"), "other");
        // Linux names the maker only through vendor_id.
        let mut linux = probe("Some Unnamed CPU", &[]);
        linux.cpu_vendor = "AuthenticAMD".into();
        assert_eq!(build_payload(&linux, "linux", "1.0.0").cpu.vendor, "amd");
    }

    #[test]
    fn integrated_graphics_are_guessed_from_the_name() {
        assert!(gpu_integrated("Intel(R) UHD Graphics 770"));
        assert!(gpu_integrated("Intel(R) Arc(TM) Graphics"));
        assert!(!gpu_integrated("Intel(R) Arc(TM) A770 Graphics"));
        assert!(!gpu_integrated("Intel Arc B580"));
        assert!(gpu_integrated("AMD Radeon(TM) Graphics"));
        assert!(gpu_integrated("AMD Radeon 780M Graphics"));
        assert!(gpu_integrated("AMD Radeon(TM) Vega 8 Graphics"));
        assert!(gpu_integrated("AMD Raphael"));
        assert!(!gpu_integrated("AMD Radeon RX Vega 64"));
        assert!(!gpu_integrated("AMD Radeon RX 6800 XT"));
        assert!(!gpu_integrated("NVIDIA GeForce RTX 4090"));
    }

    #[test]
    fn virtual_adapters_are_left_out_and_gpus_capped() {
        let payload = build_payload(
            &probe(
                "Intel(R) Core(TM) i5-12400",
                &[
                    "Microsoft Basic Display Adapter",
                    "Microsoft Remote Display Adapter",
                    "Parsec Virtual Display Adapter",
                    "Meta Virtual Monitor",
                    "VMware SVGA 3D",
                    "NVIDIA GeForce RTX 3060",
                    "Intel(R) UHD Graphics 730",
                    "NVIDIA GeForce RTX 3060",
                    "AMD Radeon RX 580",
                    "NVIDIA GeForce GT 710",
                    "",
                ],
            ),
            "windows",
            "1.0.0",
        );
        let models: Vec<&str> = payload.gpus.iter().map(|gpu| gpu.model.as_str()).collect();
        assert_eq!(models, ["NVIDIA GeForce RTX 3060", "Intel UHD Graphics 730", "NVIDIA GeForce RTX 3060", "AMD Radeon RX 580"]);
        assert!(payload.gpus[1].integrated);
        assert_eq!(payload.cpu.model, "Intel Core i5-12400");
    }

    #[test]
    fn names_are_cleaned_and_truncated() {
        assert_eq!(clean_model("  Intel(R) Core(TM) i7-9700K CPU @ 3.60GHz   "), "Intel Core i7-9700K CPU @ 3.60GHz");
        assert_eq!(clean_model("A\tB\u{0}C"), "A B C");
        assert_eq!(clean_model(""), "Unknown");
        let long = "Ñ".repeat(200);
        assert_eq!(clean_model(&long).chars().count(), 96);
        let payload = build_payload(&probe(&"X".repeat(300), &[&"G".repeat(300)]), "linux", "1.0.0");
        assert_eq!(payload.cpu.model.chars().count(), 96);
        assert_eq!(payload.gpus[0].model.chars().count(), 96);
    }

    #[test]
    fn ram_rounds_to_the_nearest_gb() {
        assert_eq!(ram_gb(0), 0);
        assert_eq!(ram_gb(34_287_632_384), 32); // 31.93 GiB usable of 32
        assert_eq!(ram_gb(16 * GIB - 600 * 1024 * 1024), 15);
        assert_eq!(ram_gb(15 * GIB + GIB / 2), 16);
        assert_eq!(ram_gb(64 * GIB), 64);
    }

    #[test]
    fn linux_sources_are_parsed() {
        let cpuinfo = "processor\t: 0\nvendor_id\t: AuthenticAMD\nmodel name\t: AMD Ryzen 5 5600X 6-Core Processor\n\nprocessor\t: 1\nvendor_id\t: AuthenticAMD\nmodel name\t: AMD Ryzen 5 5600X 6-Core Processor\n";
        assert_eq!(parse_cpuinfo(cpuinfo), ("AMD Ryzen 5 5600X 6-Core Processor".into(), "AuthenticAMD".into(), 2));
        let lspci = concat!(
            "00:02.0 \"VGA compatible controller\" \"Intel Corporation\" \"AlderLake-S GT1\" -r0c \"Dell\" \"Device 0a9f\"\n",
            "01:00.0 \"VGA compatible controller\" \"NVIDIA Corporation\" \"GA104 [GeForce RTX 3070]\" -ra1 \"ASUSTeK Computer Inc.\" \"Device 87b8\"\n",
            "03:00.0 \"VGA compatible controller\" \"Advanced Micro Devices, Inc. [AMD/ATI]\" \"Navi 21 [Radeon RX 6800/6800 XT / 6900 XT]\" -rc1 \"\" \"\"\n",
            "00:1f.3 \"Audio device\" \"Intel Corporation\" \"Alder Lake-S HD Audio Controller\" -r11 \"Dell\" \"Device 0a9f\"\n",
        );
        assert_eq!(parse_lspci(lspci), ["Intel AlderLake-S GT1", "NVIDIA GeForce RTX 3070", "AMD Radeon RX 6800/6800 XT / 6900 XT"]);
    }

    /// Prints this machine's report (`cargo test hardware_survey -- --nocapture --ignored`).
    /// Ignored by default: it runs the real probe (PowerShell on Windows).
    #[test]
    #[ignore]
    fn print_this_machines_payload() {
        let os = if cfg!(target_os = "windows") { "windows" } else { "linux" };
        println!("{}", serde_json::to_string_pretty(&build_payload(&super::probe(), os, env!("CARGO_PKG_VERSION"))).unwrap());
    }
}
