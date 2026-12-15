//! Registry of available danmu providers.

use std::sync::Arc;

use parking_lot::RwLock;

use crate::danmaku::provider::DanmuProvider;

static REGISTERED: RwLock<Vec<Arc<dyn DanmuProvider>>> = RwLock::new(Vec::new());

/// Adds a provider for the rest of the process, for tests that need danmu from an offline
/// platform.
///
/// Every registry consults registered providers after its own, so a registered provider never
/// takes a URL or platform name from a built-in one.
#[doc(hidden)]
pub fn register_provider(provider: Arc<dyn DanmuProvider>) {
    REGISTERED.write().push(provider);
}

/// Providers registered for the rest of the process, in registration order.
#[doc(hidden)]
pub fn registered_providers() -> Vec<Arc<dyn DanmuProvider>> {
    REGISTERED.read().clone()
}

/// Registry of available danmu providers.
#[derive(Default)]
pub struct ProviderRegistry {
    providers: Vec<Arc<dyn DanmuProvider>>,
}

impl ProviderRegistry {
    /// Create a new empty registry.
    pub fn new() -> Self {
        Self {
            providers: Vec::new(),
        }
    }

    /// Create a registry with default providers.
    ///
    /// Built-in platforms are supplied by Sentry plugins; the SDK registry
    /// itself starts empty.
    pub fn with_defaults() -> Self {
        Self::new()
    }

    /// Register a provider.
    pub fn register(&mut self, provider: Arc<dyn DanmuProvider>) {
        self.providers.push(provider);
    }

    /// Get a provider for the given platform.
    pub fn get_by_platform(&self, platform: &str) -> Option<Arc<dyn DanmuProvider>> {
        self.find(|p| p.platform().eq_ignore_ascii_case(platform))
    }

    /// Get a provider that supports the given URL.
    pub fn get_by_url(&self, url: &str) -> Option<Arc<dyn DanmuProvider>> {
        self.find(|p| p.supports_url(url))
    }

    /// The first matching provider: this registry's own, then registered ones.
    fn find(
        &self,
        matches: impl Fn(&Arc<dyn DanmuProvider>) -> bool,
    ) -> Option<Arc<dyn DanmuProvider>> {
        if let Some(provider) = self.providers.iter().find(|p| matches(p)) {
            return Some(provider.clone());
        }
        REGISTERED.read().iter().find(|p| matches(p)).cloned()
    }

    /// List all registered platforms.
    pub fn platforms(&self) -> Vec<&str> {
        self.providers.iter().map(|p| p.platform()).collect()
    }
}
