use axum::{
    extract::{
        ws::{Message as AxumMessage, WebSocket, WebSocketUpgrade},
        State,
    },
    response::Response,
};
use futures_util::{SinkExt, StreamExt};
use tokio_tungstenite::tungstenite::Message as TungsteniteMessage;

use super::{bad_gateway, GatewayState};

pub async fn proxy_websocket(
    State(state): State<GatewayState>,
    upgrade: WebSocketUpgrade,
    request: axum::http::Request<axum::body::Body>,
) -> Response {
    let path_and_query = request
        .uri()
        .path_and_query()
        .map(|value| value.as_str())
        .unwrap_or("/ws");
    let target = state.control.snapshot().await;
    let remote_url = match target.target.websocket_url(path_and_query) {
        Ok(url) => url,
        Err(error) => return bad_gateway(error),
    };

    upgrade.on_upgrade(move |socket| async move {
        if let Err(error) = bridge(socket, remote_url.to_string()).await {
            eprintln!("desktop WebSocket proxy stopped: {error}");
        }
    })
}

async fn bridge(socket: WebSocket, remote_url: String) -> anyhow::Result<()> {
    let (remote, _) = tokio_tungstenite::connect_async(remote_url).await?;
    let (mut local_sink, mut local_stream) = socket.split();
    let (mut remote_sink, mut remote_stream) = remote.split();

    let local_to_remote = async {
        while let Some(message) = local_stream.next().await {
            let message = message?;
            let Some(message) = to_tungstenite(message) else {
                break;
            };
            remote_sink.send(message).await?;
        }
        anyhow::Ok(())
    };

    let remote_to_local = async {
        while let Some(message) = remote_stream.next().await {
            let message = message?;
            let Some(message) = to_axum(message) else {
                break;
            };
            local_sink.send(message).await?;
        }
        anyhow::Ok(())
    };

    tokio::select! {
        result = local_to_remote => result?,
        result = remote_to_local => result?,
    }
    Ok(())
}

fn to_tungstenite(message: AxumMessage) -> Option<TungsteniteMessage> {
    match message {
        AxumMessage::Text(value) => Some(TungsteniteMessage::Text(value.to_string().into())),
        AxumMessage::Binary(value) => Some(TungsteniteMessage::Binary(value.to_vec().into())),
        AxumMessage::Ping(value) => Some(TungsteniteMessage::Ping(value.to_vec().into())),
        AxumMessage::Pong(value) => Some(TungsteniteMessage::Pong(value.to_vec().into())),
        AxumMessage::Close(frame) => Some(TungsteniteMessage::Close(frame.map(|frame| {
            tokio_tungstenite::tungstenite::protocol::CloseFrame {
                code: frame.code.into(),
                reason: frame.reason.to_string().into(),
            }
        }))),
    }
}

fn to_axum(message: TungsteniteMessage) -> Option<AxumMessage> {
    match message {
        TungsteniteMessage::Text(value) => Some(AxumMessage::Text(value.to_string().into())),
        TungsteniteMessage::Binary(value) => Some(AxumMessage::Binary(value.to_vec().into())),
        TungsteniteMessage::Ping(value) => Some(AxumMessage::Ping(value.to_vec().into())),
        TungsteniteMessage::Pong(value) => Some(AxumMessage::Pong(value.to_vec().into())),
        TungsteniteMessage::Close(frame) => Some(AxumMessage::Close(frame.map(|frame| {
            axum::extract::ws::CloseFrame {
                code: frame.code.into(),
                reason: frame.reason.to_string().into(),
            }
        }))),
        TungsteniteMessage::Frame(_) => None,
    }
}
