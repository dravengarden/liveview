//! Whose sign-in is it: the address that starts are counted by. A request header can
//! say anything, so it counts only as far as a proxy that the configuration names
//! wrote it.

use ipnet::IpNet;
use std::net::IpAddr;

/// The proxies in front of this server, as addresses or networks. Usually none.
#[derive(Clone, Debug, Default)]
pub struct Proxies(Vec<IpNet>);

impl Proxies {
    pub fn parse(names: &[String]) -> Result<Self, String> {
        names
            .iter()
            .map(|name| {
                name.parse::<IpNet>()
                    .or_else(|_| name.parse::<IpAddr>().map(IpNet::from))
                    .ok()
                    // Every address there is would let everyone name their own.
                    .filter(|net| net.prefix_len() > 0)
                    .ok_or_else(|| format!("trusted_proxies: {name:?} is no address or network"))
            })
            .collect::<Result<_, _>>()
            .map(Self)
    }

    fn trust(&self, address: IpAddr) -> bool {
        self.0.iter().any(|net| net.contains(&address))
    }

    /// The client of a connection from `peer` with these `X-Forwarded-For` lines. Each
    /// proxy appends the address it was called from, so read from the end, and stop at
    /// the first address that is no proxy of ours: what stands before it is hearsay.
    pub fn client<'a>(
        &self,
        peer: Option<IpAddr>,
        forwarded: impl DoubleEndedIterator<Item = &'a str>,
    ) -> String {
        let Some(peer) = peer else {
            return "unknown".into();
        };
        let mut client = peer.to_canonical();
        for hop in forwarded.rev().flat_map(|line| line.rsplit(',')) {
            if !self.trust(client) {
                break;
            }
            let Ok(address) = hop.trim().parse::<IpAddr>() else {
                break;
            };
            client = address.to_canonical();
        }
        match client {
            IpAddr::V4(address) => address.to_string(),
            // One subscriber has a whole /64 to choose from.
            IpAddr::V6(address) => {
                let [a, b, c, d, ..] = address.segments();
                format!("{a:x}:{b:x}:{c:x}:{d:x}::/64")
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn client(proxies: &[&str], peer: &str, forwarded: &[&str]) -> String {
        let names: Vec<String> = proxies.iter().map(ToString::to_string).collect();
        Proxies::parse(&names)
            .unwrap()
            .client(Some(peer.parse().unwrap()), forwarded.iter().copied())
    }

    #[test]
    fn a_header_counts_only_as_far_as_a_named_proxy_wrote_it() {
        let claimed = ["203.0.113.9"];
        assert_eq!(client(&[], "198.51.100.1", &claimed), "198.51.100.1");
        assert_eq!(
            client(&["192.0.2.1"], "198.51.100.1", &claimed),
            "198.51.100.1"
        );
        assert_eq!(client(&["192.0.2.1"], "192.0.2.1", &claimed), "203.0.113.9");
        // What the client wrote itself stands before what the proxy added.
        assert_eq!(
            client(&["192.0.2.1"], "192.0.2.1", &["10.0.0.1, 203.0.113.9"]),
            "203.0.113.9"
        );
        assert_eq!(
            client(&["192.0.2.1"], "192.0.2.1", &["10.0.0.1", "203.0.113.9"]),
            "203.0.113.9"
        );
        // Two proxies in a row, one named by its network.
        assert_eq!(
            client(
                &["127.0.0.1", "192.0.2.0/24"],
                "127.0.0.1",
                &["10.0.0.1, 203.0.113.9, 192.0.2.7"]
            ),
            "203.0.113.9"
        );
        // A proxy that says nothing usable is the client itself.
        for nothing in [&[][..], &["unknown"], &[""]] {
            assert_eq!(client(&["192.0.2.1"], "192.0.2.1", nothing), "192.0.2.1");
        }
    }

    #[test]
    fn one_subscriber_is_one_client() {
        let one = client(&[], "2001:db8:1:2:3::4", &[]);
        assert_eq!(one, client(&[], "2001:db8:1:2:ffff::1", &[]));
        assert_ne!(one, client(&[], "2001:db8:1:3::1", &[]));
        assert_eq!(
            client(&["127.0.0.1"], "::ffff:127.0.0.1", &["::ffff:192.0.2.9"]),
            "192.0.2.9"
        );
    }

    #[test]
    fn a_proxy_is_an_address_or_a_network_but_not_everyone() {
        for name in ["", "proxy.example", "0.0.0.0/0", "::/0", "192.0.2.1:80"] {
            assert!(Proxies::parse(&[name.to_string()]).is_err(), "{name}");
        }
    }
}
