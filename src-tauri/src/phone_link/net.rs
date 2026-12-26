//! Which addresses the phone can use, and which peers may talk to the pairing server.
use std::net::{IpAddr, Ipv4Addr, UdpSocket};

/// Non-loopback IPv4 addresses of this PC, the most likely LAN address first.
pub fn lan_addresses() -> Vec<String> {
    let usable = |ip: &Ipv4Addr| {
        !ip.is_loopback()
            && !ip.is_link_local()
            && !ip.is_unspecified()
            && !ip.is_multicast()
            && !ip.is_broadcast()
    };
    let mut ranked: Vec<(u8, Ipv4Addr)> = Vec::new();
    // The address the system would route outwards through is almost always the
    // Wi-Fi/Ethernet one the phone can see. Connecting a UDP socket sends nothing.
    if let Some(primary) = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0))
        .and_then(|socket| {
            socket
                .connect((Ipv4Addr::new(192, 0, 2, 1), 9))
                .map(|_| socket)
        })
        .and_then(|socket| socket.local_addr())
        .ok()
        .and_then(|address| match address.ip() {
            IpAddr::V4(ip) if usable(&ip) => Some(ip),
            _ => None,
        })
    {
        ranked.push((0, primary));
    }
    for interface in if_addrs::get_if_addrs().unwrap_or_default() {
        let IpAddr::V4(ip) = interface.ip() else {
            continue;
        };
        if !usable(&ip) || !interface.is_oper_up() {
            continue;
        }
        let octets = ip.octets();
        let mut rank = match octets {
            [192, 168, ..] => 1,
            [10, ..] => 2,
            [172, second, ..] if (16..32).contains(&second) => 3,
            _ => 5,
        };
        // Hyper-V, WSL, VirtualBox and VPN adapters are reachable only from this PC.
        let name = interface.name.to_ascii_lowercase();
        if [
            "vethernet",
            "virtualbox",
            "vmware",
            "wsl",
            "hyper-v",
            "docker",
            "vpn",
            "tailscale",
            "zerotier",
        ]
        .iter()
        .any(|virtual_name| name.contains(virtual_name))
            || interface.is_p2p()
        {
            rank += 5;
        }
        ranked.push((rank, ip));
    }
    ranked.sort_by_key(|(rank, _)| *rank);
    let mut addresses: Vec<String> = Vec::new();
    for (_, ip) in ranked {
        let text = ip.to_string();
        if !addresses.contains(&text) {
            addresses.push(text);
        }
    }
    addresses
}

/// Only this PC and its local networks: private and link-local ranges, or the subnet of one of the
/// PC's own adapters (some networks hand out public addresses). Anything else is dropped unanswered.
pub fn is_local_peer(ip: IpAddr) -> bool {
    let ip = match ip {
        IpAddr::V4(ip) => ip,
        IpAddr::V6(ip) => match ip.to_ipv4_mapped() {
            Some(ip) => ip,
            None => return ip.is_loopback(),
        },
    };
    if ip.is_loopback() || ip.is_private() || ip.is_link_local() {
        return true;
    }
    if_addrs::get_if_addrs().unwrap_or_default().iter().any(|interface| {
        matches!(&interface.addr, if_addrs::IfAddr::V4(own) if same_subnet(ip, own.ip, own.netmask))
    })
}

fn same_subnet(a: Ipv4Addr, b: Ipv4Addr, mask: Ipv4Addr) -> bool {
    let mask = u32::from(mask);
    mask != 0 && u32::from(a) & mask == u32::from(b) & mask
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_local_networks_may_connect() {
        for ok in ["127.0.0.1", "192.168.1.20", "10.3.2.1", "172.20.0.9", "169.254.3.3", "::1", "::ffff:192.168.1.4"] {
            assert!(is_local_peer(ok.parse().unwrap()), "{ok}");
        }
        for no in ["8.8.8.8", "172.32.0.1", "2001:db8::1", "::ffff:8.8.8.8"] {
            assert!(!is_local_peer(no.parse().unwrap()), "{no}");
        }
    }

    #[test]
    fn a_public_address_counts_only_inside_an_adapters_subnet() {
        let mask = [255, 255, 255, 0].into();
        assert!(same_subnet([130, 1, 2, 3].into(), [130, 1, 2, 200].into(), mask));
        assert!(!same_subnet([130, 1, 2, 3].into(), [130, 1, 3, 3].into(), mask));
        assert!(!same_subnet([1, 1, 1, 1].into(), [2, 2, 2, 2].into(), [0, 0, 0, 0].into()), "no mask is not a match for everyone");
    }
}
