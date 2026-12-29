use axum::{
    Extension,
    extract::{
        State, WebSocketUpgrade,
        ws::{CloseFrame, Message, WebSocket},
    },
    response::IntoResponse,
};
use futures_util::{SinkExt, StreamExt};
use tokio::sync::broadcast::error::RecvError;

use crate::http::access::{SOCKET_PROTOCOL, SessionWatch};
use crate::server::state::{AppState, SharedState};
use crate::shared::{TreeNode, WsMessage};

/// Close code for "sign in again". A reader does not reconnect on it.
const SESSION_ENDED: u16 = 4401;

pub async fn ws_handler(
    ws: WebSocketUpgrade,
    State(state): State<SharedState>,
    session: Option<Extension<SessionWatch>>,
) -> impl IntoResponse {
    // Only a client that sends its token as a protocol asks for one.
    ws.protocols([SOCKET_PROTOCOL])
        .on_upgrade(move |socket| handle_ws(socket, state, session.map(|Extension(watch)| watch)))
}

/// What the send loop does with one broadcast receive result.
#[derive(Debug, PartialEq, Eq)]
enum Forward {
    /// Forward this message to the client.
    Send(String),
    /// The subscriber fell behind and missed messages: keep going, after
    /// re-sending the current state that can be recomputed.
    Resync,
    /// The broadcast channel is gone: end the connection.
    Stop,
}

fn classify(received: Result<String, RecvError>) -> Forward {
    match received {
        Ok(msg) => Forward::Send(msg),
        Err(RecvError::Lagged(_)) => Forward::Resync,
        Err(RecvError::Closed) => Forward::Stop,
    }
}

/// The current text sidebar tree as a `TreeUpdate` frame, if available.
pub(crate) async fn current_tree_message(state: &AppState) -> Option<String> {
    let json = state.store.get_site_tree("text").await.ok().flatten()?;
    let tree = serde_json::from_str::<Vec<TreeNode>>(&json).ok()?;
    serde_json::to_string(&WsMessage::TreeUpdate { tree }).ok()
}

/// The current library revision as a `LibraryUpdate` frame, if available.
async fn current_library_message(state: &SharedState) -> Option<String> {
    let revision = state.store.library_get().await.ok()?.revision;
    serde_json::to_string(&WsMessage::LibraryUpdate { revision }).ok()
}

async fn handle_ws(socket: WebSocket, state: SharedState, session: Option<SessionWatch>) {
    let (mut sender, mut receiver) = socket.split();
    let mut rx = state.tx.subscribe();

    let mut send_task = tokio::spawn(async move {
        // Server PUSH of the current app-bundle version, right on connect. A deploy
        // = server restart = every client reconnects = a fresh push, so the native
        // shell picks up a new web bundle instantly (it runs the OTA check on
        // receipt). `None` in dev builds (no embedded bundle) → nothing to push.
        if let Some(version) = crate::http::app_version()
            && let Ok(json) = serde_json::to_string(&WsMessage::AppVersion { version })
            && sender.send(Message::Text(json.into())).await.is_err()
        {
            return;
        }
        let mut ended = std::pin::pin!(async {
            match session {
                Some(session) => session.ended().await,
                None => std::future::pending().await,
            }
        });
        loop {
            let received = tokio::select! {
                received = rx.recv() => received,
                () = &mut ended => {
                    let close = CloseFrame {
                        code: SESSION_ENDED,
                        reason: "session ended".into(),
                    };
                    let _ = sender.send(Message::Close(Some(close))).await;
                    break;
                }
            };
            let msg = match classify(received) {
                Forward::Send(msg) => msg,
                // A slow client that lagged must not become a zombie socket that
                // silently receives nothing: skip the dropped backlog and push
                // the current tree and library revision so both converge again.
                Forward::Resync => {
                    tracing::debug!("websocket subscriber lagged; resyncing");
                    if let Some(msg) = current_library_message(&state).await
                        && sender.send(Message::Text(msg.into())).await.is_err()
                    {
                        break;
                    }
                    match current_tree_message(&state).await {
                        Some(msg) => msg,
                        None => continue,
                    }
                }
                Forward::Stop => break,
            };
            if sender.send(Message::Text(msg.into())).await.is_err() {
                break;
            }
        }
    });

    let mut recv_task = tokio::spawn(async move {
        loop {
            let next = receiver.next().await;
            let Some(Ok(_msg)) = next else {
                break;
            };
            // Client messages handled here if needed
        }
    });

    // Whichever half finishes first ends the connection; abort the other so a
    // closed client never leaves a subscribed sender (or vice versa) behind.
    tokio::select! {
        _ = &mut send_task => recv_task.abort(),
        _ = &mut recv_task => send_task.abort(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::sync::broadcast;

    #[tokio::test]
    async fn lagged_receiver_resyncs_and_keeps_receiving() {
        let (tx, mut rx) = broadcast::channel::<String>(2);
        for i in 0..5 {
            tx.send(format!("m{i}")).unwrap();
        }
        assert_eq!(classify(rx.recv().await), Forward::Resync);
        // After a lag the receiver continues with the retained tail.
        assert_eq!(classify(rx.recv().await), Forward::Send("m3".into()));
        assert_eq!(classify(rx.recv().await), Forward::Send("m4".into()));
        tx.send("m5".into()).unwrap();
        assert_eq!(classify(rx.recv().await), Forward::Send("m5".into()));
    }

    #[tokio::test]
    async fn closed_channel_stops() {
        let (tx, mut rx) = broadcast::channel::<String>(2);
        drop(tx);
        assert_eq!(classify(rx.recv().await), Forward::Stop);
    }
}
