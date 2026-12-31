//! What the reader stores and serves: a SQLite file and content-addressed plain
//! files in one directory. `liveview sync` fills it, the server reads it, and
//! both may have it open at once. `liveview preview` uses [`fs`] instead.

pub mod blobs;
pub mod bodies;
pub mod content;
pub mod db;
pub mod files;
pub mod fs;
pub mod jobs;
pub mod migrate;
pub mod model;
pub mod packs;
pub mod publish;
pub mod range;
pub mod remote;
pub mod scripts;
pub mod speech;
pub mod sqlite;
pub mod transfer;

#[cfg(test)]
pub mod testing;
