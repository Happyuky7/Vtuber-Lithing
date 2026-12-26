//! The server over loopback, with a client that says what the published phone app says
//! (src/android/phone-camera.ts). Other 127.x addresses stand in for other devices.
use super::*;
use tokio::net::TcpSocket;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::Error;

const CODE: &str = "123456";
const PHONE_ORIGIN: &str = "http://tauri.localhost";
const PHONE: [u8; 4] = [127, 0, 0, 1];
const OTHER: [u8; 4] = [127, 0, 0, 2];
const SOON: Duration = Duration::from_secs(5);

type Client = WebSocketStream<TcpStream>;

struct Pc {
    link: Arc<Link>,
    address: SocketAddr,
    notices: Arc<Mutex<Vec<Notice>>>,
    shutdown: watch::Sender<bool>,
    ended: tauri::async_runtime::JoinHandle<Option<&'static str>>,
}

async fn pc(timing: Timing) -> Pc {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
    let address = listener.local_addr().unwrap();
    let notices = Arc::new(Mutex::new(Vec::new()));
    let sink = notices.clone();
    let link = Link::new(CODE.into(), timing, Box::new(move |notice| lock(&sink).push(notice)));
    let (shutdown, signal) = watch::channel(false);
    let ended = tauri::async_runtime::spawn(listen(link.clone(), listener, address, signal));
    Pc { link, address, notices, shutdown, ended }
}

impl Pc {
    async fn tcp(&self, from: [u8; 4]) -> std::io::Result<TcpStream> {
        let socket = TcpSocket::new_v4()?;
        socket.bind((from, 0).into())?;
        socket.connect(self.address).await
    }

    async fn open(&self, from: [u8; 4], path: &str, origin: Option<&str>) -> Result<Client, Error> {
        let mut request = format!("ws://{}{path}", self.address).into_client_request()?;
        if let Some(origin) = origin {
            request.headers_mut().insert("origin", origin.parse().unwrap());
        }
        let stream = self.tcp(from).await?;
        Ok(tokio_tungstenite::client_async(request, stream).await?.0)
    }

    /// Connects as the phone app does and answers the first frame that comes back.
    async fn hello(&self, from: [u8; 4], code: &str) -> Result<(Client, String), Error> {
        let mut client = self.open(from, "/link", Some(PHONE_ORIGIN)).await?;
        let hello = serde_json::json!({ "type": "hello", "version": 1, "code": code, "device": "Pixel 7", "app": "Vtuber-Lithing" });
        client.send(Message::text(hello.to_string())).await?;
        let answer = text(&mut client).await.ok_or(Error::ConnectionClosed)?;
        Ok((client, answer))
    }

    async fn paired(&self) -> Client {
        let (client, answer) = self.hello(PHONE, CODE).await.unwrap();
        assert_eq!(answer, r#"{"type":"welcome","version":1}"#);
        self.until(|pc| pc.last_status() == Some("connected")).await;
        client
    }

    async fn until(&self, condition: impl Fn(&Self) -> bool) {
        tokio::time::timeout(SOON, async {
            while !condition(self) {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("the condition was not met in time");
    }

    fn last_status(&self) -> Option<&'static str> {
        lock(&self.notices).iter().rev().find_map(|notice| match notice {
            Notice::Status { state, .. } => Some(*state),
            Notice::Message(_) => None,
        })
    }

    fn messages(&self) -> Vec<String> {
        lock(&self.notices)
            .iter()
            .filter_map(|notice| match notice {
                Notice::Message(text) => Some(text.clone()),
                Notice::Status { .. } => None,
            })
            .collect()
    }

    /// The port refuses connections within a moment.
    async fn stops_listening(&self) {
        tokio::time::timeout(SOON, async { while self.tcp(PHONE).await.is_ok() {} }).await.expect("still listening");
    }

    /// Waits for the same phone to be let in again, as its automatic retries do.
    async fn back(&self) -> Client {
        tokio::time::timeout(SOON, async {
            loop {
                match self.hello(PHONE, CODE).await {
                    Ok((client, answer)) if answer.contains("welcome") => return client,
                    _ => tokio::time::sleep(Duration::from_millis(20)).await,
                }
            }
        })
        .await
        .expect("the phone could not come back")
    }

    async fn reason(self) -> Option<&'static str> {
        tokio::time::timeout(SOON, self.ended).await.expect("the pairing did not end").unwrap()
    }
}

async fn text(client: &mut Client) -> Option<String> {
    loop {
        match tokio::time::timeout(SOON, client.next()).await.ok()? {
            Some(Ok(Message::Text(text))) => return Some(text.to_string()),
            Some(Ok(Message::Ping(_) | Message::Pong(_))) => continue,
            _ => return None,
        }
    }
}

fn run(test: impl std::future::Future<Output = ()>) {
    tauri::async_runtime::block_on(test);
}

#[test]
fn a_phone_with_the_published_app_links_and_relays() {
    run(async {
        let pc = pc(TIMING).await;
        let mut phone = pc.paired().await;
        assert!(lock(&pc.notices).contains(&Notice::Status { state: "connected", device: Some("Pixel 7".into()), reason: None }));
        let offer = format!(r#"{{"type":"offer","sdp":"{}"}}"#, "a".repeat(20_000));
        let frames = [offer.as_str(), r#"{"type":"ice","candidate":{"candidate":"c","sdpMid":"0","sdpMLineIndex":0}}"#, r#"{"type":"info","width":640,"height":480,"facing":"user"}"#, r#"{"type":"bye"}"#];
        for frame in frames {
            phone.send(Message::text(frame)).await.unwrap();
        }
        pc.until(|pc| pc.messages().len() == frames.len()).await;
        assert_eq!(pc.messages(), frames, "relayed verbatim and in order");
        pc.link.send(r#"{"type":"answer","sdp":"v=0"}"#.into()).unwrap();
        assert_eq!(text(&mut phone).await.as_deref(), Some(r#"{"type":"answer","sdp":"v=0"}"#));
    });
}

#[test]
fn nothing_listens_while_a_phone_is_connected() {
    run(async {
        let pc = pc(TIMING).await;
        let mut phone = pc.paired().await;
        pc.stops_listening().await;
        phone.send(Message::text(r#"{"type":"bye"}"#)).await.unwrap();
        pc.until(|pc| pc.messages().len() == 1).await;
    });
}

#[test]
fn the_same_phone_comes_back_with_the_same_code_and_port() {
    run(async {
        let pc = pc(TIMING).await;
        for _ in 0..3 {
            let phone = pc.back().await;
            pc.until(|pc| pc.last_status() == Some("connected")).await;
            pc.stops_listening().await;
            // Without a close frame, as a phone whose app was killed.
            drop(phone);
            pc.until(|pc| pc.last_status() == Some("disconnected")).await;
        }
        assert_eq!(pc.link.phase().0, Phase::Reconnecting);
    });
}

#[test]
fn another_device_cannot_use_the_code_of_a_phone_that_may_return() {
    run(async {
        let pc = pc(TIMING).await;
        drop(pc.paired().await);
        pc.until(|pc| pc.link.phase().0 == Phase::Reconnecting).await;
        assert!(pc.hello(OTHER, CODE).await.is_err(), "dropped without an answer");
        pc.back().await;
    });
}

#[test]
fn a_phone_that_went_quiet_replaces_its_own_connection() {
    run(async {
        let ms = Duration::from_millis;
        let pc = pc(Timing { ping: ms(50), silent: ms(150), idle: Duration::from_secs(60), ..TIMING }).await;
        // Not read any more: its pings go unanswered, as when a phone leaves the Wi-Fi.
        let _gone = pc.paired().await;
        pc.until(|pc| pc.link.phase().0 == Phase::Silent).await;
        assert!(pc.hello(OTHER, CODE).await.is_err());
        let mut phone = pc.back().await;
        phone.send(Message::text(r#"{"type":"offer","sdp":"new"}"#)).await.unwrap();
        pc.until(|pc| !pc.messages().is_empty()).await;
        let states: Vec<_> = lock(&pc.notices).iter().filter_map(|n| match n { Notice::Status { state, .. } => Some(*state), _ => None }).collect();
        assert_eq!(states, ["connected", "disconnected", "connected"]);
    });
}

#[test]
fn a_quiet_phone_that_answers_again_closes_the_listener() {
    run(async {
        let ms = Duration::from_millis;
        let pc = pc(Timing { ping: ms(50), silent: ms(150), idle: Duration::from_secs(60), ..TIMING }).await;
        let mut phone = pc.paired().await;
        pc.until(|pc| pc.link.phase().0 == Phase::Silent).await;
        // Reading answers the pings that piled up.
        let reader = tauri::async_runtime::spawn(async move { while let Some(Ok(_)) = phone.next().await {} });
        pc.until(|pc| pc.link.phase().0 == Phase::Connected).await;
        pc.stops_listening().await;
        assert_eq!(pc.last_status(), Some("connected"), "the webview keeps its video");
        reader.abort();
    });
}

#[test]
fn the_pairing_and_the_wait_for_a_phone_both_end() {
    run(async {
        let ms = Duration::from_millis;
        let never = pc(Timing { pairing: ms(100), ..TIMING }).await;
        let address = never.address;
        assert_eq!(never.reason().await, Some("expired"));
        assert!(TcpStream::connect(address).await.is_err(), "nothing listens afterwards");

        let lost = pc(Timing { reconnect: ms(100), ..TIMING }).await;
        drop(lost.paired().await);
        assert_eq!(lost.reason().await, Some("lost"));

        let closed = pc(TIMING).await;
        closed.link.close();
        closed.shutdown.send(true).unwrap();
        assert_eq!(closed.reason().await, None);
    });
}

#[test]
fn opening_the_pairing_again_keeps_waiting_for_the_phone() {
    run(async {
        let pc = pc(Timing { reconnect: Duration::from_millis(400), ..TIMING }).await;
        drop(pc.paired().await);
        pc.until(|pc| pc.link.phase().0 == Phase::Reconnecting).await;
        pc.link.extend();
        tokio::time::sleep(Duration::from_millis(600)).await;
        pc.back().await;
    });
}

#[test]
fn wrong_codes_lock_out_one_device_and_not_the_phone() {
    run(async {
        let pc = pc(TIMING).await;
        for _ in 0..5 {
            assert_eq!(pc.hello(OTHER, "000000").await.unwrap().1, r#"{"reason":"bad-code","type":"error"}"#);
        }
        assert!(pc.hello(OTHER, CODE).await.is_err(), "locked out");
        pc.paired().await;
    });
}

#[test]
fn guessing_from_many_devices_ends_the_pairing() {
    run(async {
        let pc = pc(TIMING).await;
        for device in 10..15 {
            for _ in 0..5 {
                let _ = pc.hello([127, 0, 0, device], "000000").await;
            }
        }
        assert_eq!(pc.reason().await, Some("wrong-codes"));
    });
}

#[test]
fn other_web_pages_and_paths_are_refused() {
    run(async {
        let pc = pc(TIMING).await;
        let refused = |result: Result<Client, Error>| match result {
            Err(Error::Http(response)) => response.status().as_u16(),
            other => panic!("not refused: {other:?}"),
        };
        assert_eq!(refused(pc.open(PHONE, "/link", Some("https://example.com")).await), 403);
        assert_eq!(refused(pc.open(PHONE, "/", Some(PHONE_ORIGIN)).await), 404);
        pc.paired().await;
    });
}

#[test]
fn origins() {
    // What the web view of every published Android build sends (see `origin_allowed`).
    assert!(origin_allowed(Some(PHONE_ORIGIN)));
    assert!(origin_allowed(None), "not a web page");
    for no in ["https://example.com", "http://tauri.localhost.example.com", "http://tauri.localhost:8080", "http://192.168.1.4", "http://localhost", "null", "file://", "?", ""] {
        assert!(!origin_allowed(Some(no)), "{no}");
    }
    assert!(!include_str!("../../../tauri.conf.json").contains("useHttpsScheme"), "the phone app's origin would change");
    assert!(!include_str!("../../../tauri.android.conf.json").contains("useHttpsScheme"));
}

#[test]
fn big_frames_and_floods_end_the_connection() {
    run(async {
        let pc = pc(TIMING).await;
        let mut phone = pc.paired().await;
        let _ = phone.send(Message::text("x".repeat(MAX_FRAME_BYTES + 1))).await;
        pc.until(|pc| pc.link.phase().0 == Phase::Reconnecting).await;
        assert!(pc.messages().is_empty());
        assert!(pc.link.send("x".repeat(MAX_FRAME_BYTES + 1)).unwrap_err().contains("too large"));

        let mut phone = pc.back().await;
        for _ in 0..=MAX_FRAMES {
            if phone.send(Message::text("{}")).await.is_err() {
                break;
            }
        }
        pc.until(|pc| pc.link.phase().0 == Phase::Reconnecting).await;
        assert_eq!(pc.messages().len(), MAX_FRAMES as usize);
    });
}

#[test]
fn silent_connections_are_limited_and_do_not_block_the_phone() {
    run(async {
        let pc = pc(Timing { hello: Duration::from_millis(300), ..TIMING }).await;
        let mut held = Vec::new();
        for _ in 0..10 {
            held.push(pc.tcp(OTHER).await.unwrap());
        }
        pc.until(|pc| lock(&pc.link.state).greeting.len() == MAX_GREETING_PER_PEER).await;
        pc.paired().await;
        pc.until(|pc| lock(&pc.link.state).greeting.is_empty()).await;
    });
}

#[test]
fn an_old_or_newer_protocol_is_told_so() {
    run(async {
        let pc = pc(TIMING).await;
        let mut client = pc.open(PHONE, "/link", None).await.unwrap();
        client.send(Message::text(r#"{"type":"hello","version":2,"code":"123456"}"#)).await.unwrap();
        assert_eq!(text(&mut client).await.as_deref(), Some(r#"{"reason":"version","type":"error"}"#));
    });
}

#[test]
fn device_names_are_cleaned() {
    assert_eq!(clean_name(" Pixel\n7 "), Some("Pixel7".into()));
    assert_eq!(clean_name("\u{7}"), None);
    assert_eq!(clean_name(&"x".repeat(100)).unwrap().len(), 64);
}
