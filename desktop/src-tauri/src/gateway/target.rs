use anyhow::{anyhow, Context};
use url::Url;

#[derive(Clone, Debug)]
pub struct GatewayTarget {
    base: Url,
}

impl GatewayTarget {
    pub fn parse(value: &str) -> anyhow::Result<Self> {
        let base = Url::parse(value.trim()).context("invalid gateway target URL")?;
        match base.scheme() {
            "http" | "https" => {}
            scheme => return Err(anyhow!("unsupported gateway target scheme: {scheme}")),
        }
        if base.host_str().is_none() {
            return Err(anyhow!("gateway target must include a host"));
        }
        Ok(Self { base })
    }

    pub fn base_url(&self) -> &Url {
        &self.base
    }

    pub fn http_url(&self, path_and_query: &str) -> anyhow::Result<Url> {
        let mut url = self.base.clone();
        let (path, query) = path_and_query
            .split_once('?')
            .unwrap_or((path_and_query, ""));
        url.set_path(path);
        url.set_query((!query.is_empty()).then_some(query));
        Ok(url)
    }

    pub fn websocket_url(&self, path_and_query: &str) -> anyhow::Result<Url> {
        let mut url = self.http_url(path_and_query)?;
        let scheme = match url.scheme() {
            "http" => "ws",
            "https" => "wss",
            _ => return Err(anyhow!("unsupported WebSocket target scheme")),
        };
        url.set_scheme(scheme)
            .map_err(|_| anyhow!("failed to convert target to WebSocket URL"))?;
        Ok(url)
    }
}
