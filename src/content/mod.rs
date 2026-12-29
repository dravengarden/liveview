//! Content transformations shared by the server, `liveview sync` and
//! `liveview check`: Markdown rendering, the sidebar tree, speakable text and
//! units, and narration overrides. The document worker runs offline.

pub mod answers;
pub mod document;
pub mod narration;
pub mod renderer;
pub mod speakable;
pub mod spoken;
pub mod tree;
