//! Typed params/results for the `tool.*` RPC methods (§7).

pub mod console;
pub mod cookie;
pub mod dialog;
pub mod dom_search;
pub mod emulate;
pub mod event_listeners;
pub mod human_loop;
pub mod interaction;
pub mod navigation;
pub mod network;
pub mod observation;
pub mod record;
pub mod script;
pub mod session;
pub mod tabs;
pub mod waits;
pub mod window;

pub use console::*;
pub use cookie::*;
pub use dialog::*;
pub use dom_search::*;
pub use emulate::*;
pub use event_listeners::*;
pub use human_loop::*;
pub use interaction::*;
pub use navigation::*;
pub use network::*;
pub use observation::*;
pub use record::*;
pub use script::*;
pub use session::*;
pub use tabs::*;
pub use waits::*;
pub use window::*;
