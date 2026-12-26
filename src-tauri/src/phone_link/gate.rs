//! The pairing code: which phone it belongs to and how often a wrong one may be tried.
use std::collections::HashMap;
use std::net::IpAddr;
use std::time::{Duration, Instant};

/// Wrong codes from one address before it has to wait.
const MAX_WRONG_PER_PEER: u32 = 5;
const LOCKOUT: Duration = Duration::from_secs(30);
/// Wrong codes from everybody before the pairing ends (the next one has a new code). It is also
/// the most addresses [`Gate`] ever remembers, since each entry costs a wrong code.
const MAX_WRONG: u32 = 25;

/// Six random digits, rejection-sampled so every code is equally likely.
pub fn new_code() -> Result<String, String> {
    loop {
        let mut bytes = [0u8; 4];
        getrandom::fill(&mut bytes).map_err(|error| error.to_string())?;
        let value = u32::from_le_bytes(bytes);
        if value < u32::MAX - u32::MAX % 1_000_000 {
            return Ok(format!("{:06}", value % 1_000_000));
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Verdict {
    Admitted,
    BadCode,
    /// Too many wrong codes: this pairing is over.
    Exhausted,
}

/// Checks the codes. The first address that gives the right one owns it until the pairing ends:
/// only that phone can come back with it.
pub struct Gate {
    code: String,
    owner: Option<IpAddr>,
    wrong: u32,
    peers: HashMap<IpAddr, Peer>,
}

#[derive(Default)]
struct Peer {
    wrong: u32,
    locked_until: Option<Instant>,
}

impl Gate {
    pub fn new(code: String) -> Self {
        Self { code, owner: None, wrong: 0, peers: HashMap::new() }
    }

    /// Whether to talk to this address at all: not while it is locked out, and once a phone owns
    /// the code, to that phone only.
    pub fn listens_to(&self, ip: IpAddr, now: Instant) -> bool {
        let locked = self.peers.get(&ip).and_then(|peer| peer.locked_until).is_some_and(|until| now < until);
        !locked && self.owner.map_or(true, |owner| owner == ip)
    }

    pub fn check(&mut self, ip: IpAddr, code: &str, now: Instant) -> Verdict {
        // A connection accepted just before the lockout, or before another phone won, is refused
        // without telling whether its code was right.
        if !self.listens_to(ip, now) {
            return Verdict::BadCode;
        }
        if same(code.as_bytes(), self.code.as_bytes()) {
            self.peers.remove(&ip);
            self.owner = Some(ip);
            return Verdict::Admitted;
        }
        self.wrong += 1;
        if self.wrong >= MAX_WRONG {
            return Verdict::Exhausted;
        }
        let peer = self.peers.entry(ip).or_default();
        peer.wrong += 1;
        if peer.wrong >= MAX_WRONG_PER_PEER {
            *peer = Peer { wrong: 0, locked_until: Some(now + LOCKOUT) };
        }
        Verdict::BadCode
    }
}

/// Compares without stopping at the first difference.
fn same(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0, |difference, (x, y)| difference | (x ^ y)) == 0
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ip(last: u8) -> IpAddr {
        IpAddr::from([192, 168, 1, last])
    }

    #[test]
    fn codes_are_six_digits() {
        for _ in 0..200 {
            let code = new_code().unwrap();
            assert!(code.len() == 6 && code.bytes().all(|byte| byte.is_ascii_digit()));
        }
    }

    #[test]
    fn the_code_belongs_to_the_first_phone() {
        let now = Instant::now();
        let mut gate = Gate::new("123456".into());
        assert!(gate.listens_to(ip(6), now));
        assert_eq!(gate.check(ip(5), "123456", now), Verdict::Admitted);
        assert!(!gate.listens_to(ip(6), now));
        assert_eq!(gate.check(ip(6), "123456", now), Verdict::BadCode, "another device cannot reuse it");
        assert_eq!(gate.check(ip(5), "123456", now), Verdict::Admitted, "the same phone can come back");
    }

    #[test]
    fn wrong_codes_lock_out_only_their_address() {
        let now = Instant::now();
        let mut gate = Gate::new("123456".into());
        for _ in 0..MAX_WRONG_PER_PEER {
            assert!(gate.listens_to(ip(9), now));
            assert_eq!(gate.check(ip(9), "000000", now), Verdict::BadCode);
        }
        assert!(!gate.listens_to(ip(9), now));
        assert_eq!(gate.check(ip(9), "123456", now), Verdict::BadCode, "locked out, even with the right code");
        assert!(gate.listens_to(ip(9), now + LOCKOUT));
        assert_eq!(gate.check(ip(5), "123456", now), Verdict::Admitted, "the user's phone is not affected");
    }

    #[test]
    fn many_addresses_end_the_pairing_and_memory_stays_bounded() {
        let now = Instant::now();
        let mut gate = Gate::new("123456".into());
        let mut verdict = Verdict::BadCode;
        let mut tries = 0;
        while verdict == Verdict::BadCode {
            tries += 1;
            verdict = gate.check(IpAddr::from([10, 0, (tries / 256) as u8, (tries % 256) as u8]), "", now);
        }
        assert_eq!((verdict, tries), (Verdict::Exhausted, MAX_WRONG));
        assert!(gate.peers.len() < MAX_WRONG as usize);
    }
}
