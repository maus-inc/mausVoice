//! Link v2 host for the Android companion.
//!
//! The host owns the TLS identity, pairing window, paired-device records and
//! the sync store. It is deliberately separate from the legacy plaintext
//! receiver in `remote_receiver.rs`; new remote-control and sync features must
//! use this module.

pub mod mdns;
pub mod pairing;
pub mod projection;
pub mod protocol;
pub mod server;
pub mod store;
pub mod tls;
pub mod ws;

pub use protocol::*;
pub use server::{
    start, DictationSink, EventSink, HostConfig, HostHandle, LinkHostStatus, TextSink,
    EVT_LINK_DEVICE_CONNECTED, EVT_LINK_DEVICE_REVOKED, EVT_LINK_HOST_STATUS,
    EVT_LINK_PAIRING_REQUEST,
};
pub use store::{LinkDevice, LinkStore};
