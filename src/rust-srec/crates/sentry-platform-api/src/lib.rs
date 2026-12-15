//! Sentry platform plugin contract and registry.
//!
//! Sentry core only talks to platforms through this crate. A platform plugin
//! provides URL matching, an extractor, optional batch status probing, and an
//! optional danmaku provider. First-party plugins (currently Douyin) register
//! themselves at startup; later phases can add sidecar plugins behind the same
//! contract.

use std::sync::{Arc, OnceLock};

use parking_lot::RwLock;
use reqwest::Client;
use serde::{Deserialize, Serialize};

pub use platforms_parser::danmaku;
pub use platforms_parser::digest_to_hex;
pub use platforms_parser::extractor;
pub use platforms_parser::extractor::batch_status::BatchStatusProbe;
pub use platforms_parser::extractor::error::ExtractorError;
pub use platforms_parser::extractor::factory::ExtractorSelection;
pub use platforms_parser::extractor::platform_extractor::{Extractor, PlatformExtractor};
pub use platforms_parser::media;
pub use platforms_parser::proxy;
pub use platforms_parser::proxy::ProxyTarget;

/// Capabilities advertised by a platform plugin.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PlatformCapabilities {
    pub url_matching: bool,
    pub stream_extraction: bool,
    pub danmaku: bool,
    pub batch_status: bool,
}

/// Public description of an installed platform plugin.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PlatformDescriptor {
    pub id: String,
    pub display_name: String,
    pub capabilities: PlatformCapabilities,
}

/// One platform adapter (for example Douyin).
pub trait PlatformPlugin: Send + Sync {
    /// Stable lowercase plugin identifier (for example `"douyin"`).
    fn id(&self) -> &'static str;

    /// Display/platform name used in stored configuration (for example `"Douyin"`).
    fn display_name(&self) -> &'static str;

    /// Whether this plugin owns `url`.
    fn matches_url(&self, url: &str) -> bool;

    /// Build a platform extractor for `url`.
    fn create_extractor(
        &self,
        url: String,
        client: Client,
        cookies: Option<String>,
        extras: Option<serde_json::Value>,
    ) -> Box<dyn PlatformExtractor>;

    /// Optional batch live-status probe for this platform.
    fn batch_probe(&self) -> Option<&'static dyn BatchStatusProbe> {
        None
    }

    /// Optional danmaku provider for this platform.
    fn danmaku_provider(&self) -> Option<Arc<dyn danmaku::DanmuProvider>> {
        None
    }

    fn capabilities(&self) -> PlatformCapabilities {
        PlatformCapabilities {
            url_matching: true,
            stream_extraction: true,
            danmaku: self.danmaku_provider().is_some(),
            batch_status: self.batch_probe().is_some(),
        }
    }
}

/// Refused registration: another plugin already uses this id or display name.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("a platform plugin named {0:?} already exists")]
pub struct DuplicatePlatformError(pub &'static str);

/// Process-wide registry of installed platform plugins.
#[derive(Default)]
pub struct PlatformRegistry {
    plugins: RwLock<Vec<Arc<dyn PlatformPlugin>>>,
}

impl PlatformRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn register(&self, plugin: Arc<dyn PlatformPlugin>) -> Result<(), DuplicatePlatformError> {
        let mut plugins = self.plugins.write();
        if plugins.iter().any(|existing| {
            existing.id().eq_ignore_ascii_case(plugin.id())
                || existing
                    .display_name()
                    .eq_ignore_ascii_case(plugin.display_name())
        }) {
            return Err(DuplicatePlatformError(plugin.id()));
        }
        plugins.push(plugin);
        Ok(())
    }

    pub fn plugins(&self) -> Vec<Arc<dyn PlatformPlugin>> {
        self.plugins.read().clone()
    }

    pub fn descriptors(&self) -> Vec<PlatformDescriptor> {
        self.plugins
            .read()
            .iter()
            .map(|plugin| PlatformDescriptor {
                id: plugin.id().to_string(),
                display_name: plugin.display_name().to_string(),
                capabilities: plugin.capabilities(),
            })
            .collect()
    }

    pub fn find_for_url(&self, url: &str) -> Option<Arc<dyn PlatformPlugin>> {
        self.plugins
            .read()
            .iter()
            .find(|plugin| plugin.matches_url(url))
            .cloned()
    }

    pub fn find_by_id(&self, id: &str) -> Option<Arc<dyn PlatformPlugin>> {
        self.plugins.read().iter().find_map(|plugin| {
            (plugin.id().eq_ignore_ascii_case(id) || plugin.display_name().eq_ignore_ascii_case(id))
                .then(|| plugin.clone())
        })
    }
}

static REGISTRY: OnceLock<PlatformRegistry> = OnceLock::new();

/// The process-wide platform registry.
pub fn registry() -> &'static PlatformRegistry {
    REGISTRY.get_or_init(PlatformRegistry::new)
}

/// Register a platform plugin in the process-wide registry.
pub fn register_plugin(plugin: Arc<dyn PlatformPlugin>) -> Result<(), DuplicatePlatformError> {
    registry().register(plugin)
}

/// Platform display name for `url`, if an installed plugin claims it.
pub fn platform_name_for_url(url: &str) -> Option<&'static str> {
    registry()
        .find_for_url(url)
        .map(|plugin| plugin.display_name())
}

/// Batch status probe for `url`, if its plugin provides one.
pub fn batch_probe_for_url(url: &str) -> Option<&'static dyn BatchStatusProbe> {
    registry()
        .find_for_url(url)
        .and_then(|plugin| plugin.batch_probe())
}

/// Build a danmaku provider registry containing the providers of all installed plugins.
#[derive(Default)]
pub struct ProviderRegistry {
    providers: Vec<Arc<dyn danmaku::DanmuProvider>>,
}

impl ProviderRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn with_defaults() -> Self {
        let mut providers = Self::new();
        for plugin in registry().plugins() {
            if let Some(provider) = plugin.danmaku_provider() {
                providers.register(provider);
            }
        }
        providers
    }

    pub fn register(&mut self, provider: Arc<dyn danmaku::DanmuProvider>) {
        self.providers.push(provider);
    }

    pub fn get_by_platform(&self, platform: &str) -> Option<Arc<dyn danmaku::DanmuProvider>> {
        self.providers
            .iter()
            .find(|provider| provider.platform().eq_ignore_ascii_case(platform))
            .cloned()
            .or_else(|| {
                // Process-registered providers stay a fallback (as in the SDK
                // registry), so test and extension providers never shadow a plugin.
                danmaku::registry::registered_providers()
                    .into_iter()
                    .find(|provider| provider.platform().eq_ignore_ascii_case(platform))
            })
    }

    pub fn get_by_url(&self, url: &str) -> Option<Arc<dyn danmaku::DanmuProvider>> {
        self.providers
            .iter()
            .find(|provider| provider.supports_url(url))
            .cloned()
            .or_else(|| {
                danmaku::registry::registered_providers()
                    .into_iter()
                    .find(|provider| provider.supports_url(url))
            })
    }

    pub fn platforms(&self) -> Vec<&str> {
        self.providers
            .iter()
            .map(|provider| provider.platform())
            .collect()
    }
}

/// An extractor factory with a client created from `proxy_config`.
pub fn factory_with_proxy(proxy_config: Option<extractor::ProxyConfig>) -> ExtractorFactory {
    let proxy = proxy_config
        .clone()
        .map_or(ProxyTarget::System, ProxyTarget::Explicit);
    let client = extractor::default::create_client(proxy_config);
    ExtractorFactory::new(client).with_proxy(proxy)
}

/// An extractor factory using the default HTTP client.
pub fn default_factory() -> ExtractorFactory {
    ExtractorFactory::new(extractor::default::default_client())
}

/// Factory for creating platform extractors through the plugin registry.
///
/// Mirrors the historical extractor factory API: `Auto` dispatches to the first
/// plugin whose URL matcher claims the URL, then falls back to Streamlink;
/// `Streamlink` bypasses plugins.
#[derive(Clone)]
pub struct ExtractorFactory {
    client: Client,
    proxy: ProxyTarget,
    platform_metadata: Option<media::PlatformMetadata>,
}

impl ExtractorFactory {
    pub fn new(client: Client) -> Self {
        Self {
            client,
            proxy: ProxyTarget::System,
            platform_metadata: None,
        }
    }

    pub fn with_proxy(mut self, proxy: ProxyTarget) -> Self {
        self.proxy = proxy;
        self
    }

    pub fn with_platform_metadata(mut self, metadata: Option<media::PlatformMetadata>) -> Self {
        self.platform_metadata = metadata;
        self
    }

    fn streamlink(
        &self,
        url: &str,
        cookies: Option<String>,
        extras: Option<serde_json::Value>,
    ) -> Result<Box<dyn PlatformExtractor>, ExtractorError> {
        extractor::streamlink_extractor::StreamlinkExtractor::new(
            url.to_string(),
            self.client.clone(),
            cookies,
            extras,
        )
        .map(|extractor| {
            Box::new(extractor.with_proxy(self.proxy.clone())) as Box<dyn PlatformExtractor>
        })
        .map_err(|_| ExtractorError::UnsupportedExtractor)
    }

    pub fn create_extractor(
        &self,
        url: &str,
        cookies: Option<String>,
        extras: Option<serde_json::Value>,
        selection: ExtractorSelection,
    ) -> Result<Box<dyn PlatformExtractor>, ExtractorError> {
        if selection == ExtractorSelection::Streamlink {
            return self.streamlink(url, cookies, extras);
        }

        if let Some(plugin) = registry().find_for_url(url) {
            let mut extractor =
                plugin.create_extractor(url.to_string(), self.client.clone(), cookies, extras);
            extractor.set_proxy(self.proxy.clone());
            extractor.set_platform_metadata(self.platform_metadata.clone());
            return Ok(extractor);
        }

        self.streamlink(url, cookies, extras)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct MockPlugin {
        id: &'static str,
        name: &'static str,
    }

    impl PlatformPlugin for MockPlugin {
        fn id(&self) -> &'static str {
            self.id
        }

        fn display_name(&self) -> &'static str {
            self.name
        }

        fn matches_url(&self, url: &str) -> bool {
            url.starts_with("mock://")
        }

        fn create_extractor(
            &self,
            url: String,
            client: Client,
            _cookies: Option<String>,
            _extras: Option<serde_json::Value>,
        ) -> Box<dyn PlatformExtractor> {
            Box::new(MockExtractor(Extractor::new(self.name, url, client)))
        }
    }

    struct MockExtractor(Extractor);

    #[async_trait::async_trait]
    impl PlatformExtractor for MockExtractor {
        fn get_extractor(&self) -> &Extractor {
            &self.0
        }

        async fn extract(&self) -> Result<media::MediaInfo, ExtractorError> {
            Err(ExtractorError::NoStreamsFound)
        }
    }

    #[test]
    fn registry_registers_plugins_and_rejects_duplicate_names() {
        let registry = PlatformRegistry::new();
        let plugin: Arc<dyn PlatformPlugin> = Arc::new(MockPlugin {
            id: "mock",
            name: "Mock",
        });
        registry.register(plugin.clone()).unwrap();
        assert_eq!(registry.find_for_url("mock://room").unwrap().id(), "mock");
        assert!(registry.find_for_url("https://example.test").is_none());
        assert_eq!(registry.find_by_id("MOCK").unwrap().display_name(), "Mock");
        assert_eq!(registry.descriptors()[0].id, "mock");

        let duplicate = registry.register(Arc::new(MockPlugin {
            id: "MOCK",
            name: "Other",
        }));
        assert_eq!(duplicate, Err(DuplicatePlatformError("MOCK")));
    }
}
