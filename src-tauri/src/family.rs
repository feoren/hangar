//! The other desktop apps of the Hangar family, which the settings present: one line each that
//! opens the app when it is installed (hangar_note.rs, hangar_drive.rs) and its public product
//! page otherwise. The window names an app from this fixed list, never an address. Hangar Server
//! has no desktop app and is not one of them.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FamilyApp {
    Note,
    Drive,
}

impl FamilyApp {
    /// Its public product page.
    pub fn page(self) -> &'static str {
        match self {
            Self::Note => "https://hangar.feoren.com/products/note",
            Self::Drive => "https://hangar.feoren.com/products/drive",
        }
    }
}

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum FamilyError {
    #[error("Only the main window may do this")]
    WrongWindow,
    #[error("The window is not focused")]
    NotFocused,
    #[error("Background task aborted: {0}")]
    Task(String),
    #[error("The page did not open: {0}")]
    Open(String),
}

impl Serialize for FamilyError {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_page_is_an_https_page_of_the_product_site() {
        for app in [FamilyApp::Note, FamilyApp::Drive] {
            let url = reqwest::Url::parse(app.page()).unwrap();
            assert_eq!(url.scheme(), "https");
            assert_eq!(url.host_str(), Some("hangar.feoren.com"));
            assert!(url.path().starts_with("/products/"), "{url}");
        }
    }

    #[test]
    fn the_window_names_an_app_not_an_address() {
        assert_eq!(
            serde_json::from_str::<FamilyApp>("\"note\"").unwrap(),
            FamilyApp::Note
        );
        assert_eq!(
            serde_json::from_str::<FamilyApp>("\"drive\"").unwrap(),
            FamilyApp::Drive
        );
        for refused in ["\"server\"", "\"https://example.org/\"", "\"Note\"", "1"] {
            assert!(
                serde_json::from_str::<FamilyApp>(refused).is_err(),
                "{refused}"
            );
        }
    }
}
