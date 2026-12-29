//! Makes the audio that is queued in the store.
//!
//! It runs inside the live server, not in `liveview sync`, which only queues, and
//! not in a request. A few slots take jobs by priority, say the script of the
//! chapter with the voice of the job, store audio and marks as content-addressed
//! objects, record them, and push `chapter-ready` to the open readers.
//!
//! Nothing is polled at short intervals: the slots wait until the database
//! changes. The slow look only finds what is due by time, a lease that ended.

use std::sync::Arc;
use std::time::Duration;

use tokio::sync::{Notify, broadcast};

use crate::server::synthesis::synthesize_chapter;
use crate::shared::WsMessage;
use crate::store::content::BlobStore;
use crate::store::jobs::SpeechJob;
use crate::store::scripts;
use crate::store::sqlite::SqliteStore;

/// Jobs at once. The provider of the online voices is the slow part, so a few in
/// flight keep a book moving without hammering it. The first slot takes only what
/// a reader waits for, also during a long backfill.
const SLOTS: usize = 4;
const LOOK_EVERY: Duration = Duration::from_secs(60);
const RENEW_EVERY: Duration = Duration::from_secs(30);
/// How often failed chapters get one more attempt, and for how long. An hourly
/// attempt is cheap, and one that keeps failing for a week needs a person.
const REVIVE_EVERY: Duration = Duration::from_secs(3600);
const REVIVE_FOR: Duration = Duration::from_secs(7 * 24 * 3600);
/// How often all books are checked for missing audio, in hours.
const CHECK_HOURS: u32 = 24;

pub fn spawn(store: SqliteStore, command: String, tx: broadcast::Sender<String>) {
    let wake = Arc::new(Notify::new());
    tokio::spawn(watch(store.clone(), wake.clone()));
    tokio::spawn(maintain(store.clone()));
    for slot in 0..SLOTS {
        let (store, command, tx, wake) = (store.clone(), command.clone(), tx.clone(), wake.clone());
        tokio::spawn(async move { run(slot == 0, store, command, tx, wake).await });
    }
}

/// Wake the slots after each change of the database, whoever made it.
async fn watch(store: SqliteStore, wake: Arc<Notify>) {
    loop {
        let watching = async {
            let mut watch = store.db().watch().await?;
            // What changed before the watch began.
            wake.notify_waiters();
            loop {
                tokio::time::sleep(Duration::from_secs(1)).await;
                if watch.changed().await? {
                    wake.notify_waiters();
                }
            }
            #[allow(unreachable_code)]
            Ok::<(), String>(())
        };
        if let Err(error) = watching.await {
            tracing::warn!(%error, "watch for speech jobs failed");
        }
        tokio::time::sleep(Duration::from_secs(5)).await;
    }
}

/// Look for missing audio at the start and once a day: a publish or a switch may
/// have stopped before it queued its work. Failed chapters rest for an hour.
async fn maintain(store: SqliteStore) {
    let millis = |time: Duration| i64::try_from(time.as_millis()).unwrap_or(i64::MAX);
    for hour in 0u32.. {
        let work = async {
            if hour.is_multiple_of(CHECK_HOURS) {
                let queued = store.queue_missing(None).await?;
                tracing::info!(queued, "looked for missing audio");
            }
            store
                .revive_jobs(millis(REVIVE_EVERY), millis(REVIVE_FOR))
                .await
        };
        match work.await {
            Ok(0) => {}
            Ok(revived) => tracing::info!(revived, "failed audio gets another attempt"),
            Err(error) => tracing::warn!(%error, "speech maintenance failed"),
        }
        tokio::time::sleep(REVIVE_EVERY).await;
    }
}

async fn run(
    asked: bool,
    store: SqliteStore,
    command: String,
    tx: broadcast::Sender<String>,
    wake: Arc<Notify>,
) {
    loop {
        // Registered before the look, so no change in between is missed.
        let woken = wake.notified();
        match store.claim_job(asked).await {
            Ok(Some(job)) => work(&store, &command, &tx, &job).await,
            Ok(None) => {
                let _ = tokio::time::timeout(LOOK_EVERY, woken).await;
            }
            Err(error) => {
                tracing::warn!(%error, "claim speech failed");
                tokio::time::sleep(Duration::from_secs(5)).await;
            }
        }
    }
}

async fn work(store: &SqliteStore, command: &str, tx: &broadcast::Sender<String>, job: &SpeechJob) {
    let making = make(store, command, job);
    tokio::pin!(making);
    let mut heartbeat = tokio::time::interval(RENEW_EVERY);
    let made = loop {
        tokio::select! {
            made = &mut making => break made,
            _ = heartbeat.tick() => {
                match store.renew_job(job).await {
                    Ok(true) => {}
                    // Nobody would record the result. Dropping the work ends its
                    // processes.
                    Ok(false) => {
                        tracing::info!(book = %job.book_slug, path = %job.rel_path, "speech is not wanted any more");
                        return;
                    }
                    Err(error) => tracing::warn!(%error, "speech lease renewal failed"),
                }
            }
        }
    };
    let recorded = match made {
        Ok((audio, marks)) => store.finish_job(job, &audio, &marks).await,
        Err(error) => {
            tracing::warn!(%error, book = %job.book_slug, path = %job.rel_path, "speech failed");
            store.fail_job(job, &error).await.map(|()| false)
        }
    };
    match recorded {
        Ok(true) => {
            let ready = WsMessage::ChapterReady {
                book: job.book_slug.clone(),
                rendition: Some(job.rendition.clone()),
                lang: Some(job.lang.clone()),
                path: Some(job.rel_path.clone()),
            };
            let _ = tx.send(ready.to_frame());
        }
        Ok(false) => {}
        Err(error) => tracing::warn!(%error, "record speech failed"),
    }
}

async fn make(
    store: &SqliteStore,
    command: &str,
    job: &SpeechJob,
) -> Result<(String, String), String> {
    let texts = scripts::unpack(&store.scripts().get(&job.speech_hash).await?)?;
    synthesize_chapter(store, store.files(), command, &job.recipe, &texts).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::content::ContentStore;
    use crate::store::testing::{Fixture, chapter};

    #[tokio::test]
    async fn work_that_is_not_wanted_any_more_stops() {
        let store = Fixture::new().await;
        store.book("tide").await;
        store.chapter(&chapter("tide", "01.md", "h", "Words")).await;
        store.queue_missing(None).await.unwrap();
        let job = store.claim_job(false).await.unwrap().unwrap();
        // A provider that never answers.
        let command = store.db().dir().join("slow");
        std::fs::write(&command, "#!/bin/sh\nexec sleep 600\n").unwrap();
        let mode = std::os::unix::fs::PermissionsExt::from_mode(0o700);
        std::fs::set_permissions(&command, mode).unwrap();
        store.set_audio("tide", false, None, None).await.unwrap();
        let (tx, _rx) = broadcast::channel(1);
        let working = work(&store, command.to_str().unwrap(), &tx, &job);
        let stopped = tokio::time::timeout(Duration::from_secs(10), working).await;
        assert!(stopped.is_ok(), "it goes on for nobody");
    }
}
