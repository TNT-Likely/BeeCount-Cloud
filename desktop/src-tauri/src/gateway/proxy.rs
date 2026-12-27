use axum::{body::Body, extract::State, http::Request, response::Response};
use futures_util::TryStreamExt;

use super::{bad_gateway, GatewayState};

pub async fn proxy_http(State(state): State<GatewayState>, request: Request<Body>) -> Response {
    let path_and_query = request
        .uri()
        .path_and_query()
        .map(|value| value.as_str())
        .unwrap_or("/");
    let target = state.control.snapshot().await;
    let target_url = match target.target.http_url(path_and_query) {
        Ok(url) => url,
        Err(error) => return bad_gateway(error),
    };

    let method = request.method().clone();
    let headers = request.headers().clone();
    let body_stream = request.into_body().into_data_stream();
    let mut builder = state.client.request(method, target_url);
    for (name, value) in headers {
        if let Some(name) = name {
            if name == axum::http::header::HOST {
                continue;
            }
            builder = builder.header(name, value);
        }
    }
    let response = match builder
        .body(reqwest::Body::wrap_stream(body_stream))
        .send()
        .await
    {
        Ok(response) => response,
        Err(error) => return bad_gateway(error),
    };

    let status = response.status();
    let headers = response.headers().clone();
    let stream = response.bytes_stream().map_err(std::io::Error::other);
    let mut output = Response::new(Body::from_stream(stream));
    *output.status_mut() = status;
    for (name, value) in headers {
        if let Some(name) = name {
            output.headers_mut().insert(name, value);
        }
    }
    output
}
