//! Which model sources a catalog agent can use, and why not (ADR 0022, ADR 0038).
//!
//! The sources are OpenRouter, Ollama, LM Studio, Llama (llama.app), Strata, Unsloth and Magnitude. An agent can use one when its catalog entry
//! has a `remote` or `local` launch for it ([`crate::start_model`]); an agent that cannot says
//! why in `model_sources_not` with one fixed reason ([`NoReason`]). A source with neither is
//! simply not checked yet. The Settings table (Providers) shows this and nothing else, so the
//! window holds no knowledge about any agent.

use serde::{Deserialize, Serialize};

use crate::start_model::{LocalSpecs, RemoteSpecs};

/// Why an agent cannot use a model source. The catalog names it, the window translates it; an
/// unknown name is a catalog error.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NoReason {
    /// Only the vendor's own models (Amp).
    OwnModelsOnly,
    /// The model can only be set in a configuration file, not for one start.
    ConfigFileOnly,
    /// Needs an account sign-in that routes the requests through the vendor.
    LoginRequired,
    /// No model can be chosen at the start; it changes inside the session.
    NoModelPerStart,
    /// The key could only be handed over as an argument, which every process on the machine sees.
    KeyAsArgumentOnly,
    /// Speaks another protocol than the source serves (Gemini API).
    OtherProtocol,
    /// Starting this way would save the choice as the program's new default.
    WritesUserSettings,
    /// A resumed conversation keeps the model it had, whatever the start names.
    ResumeKeepsModel,
    /// A background service keeps the settings of its first start for later sessions.
    KeepsFirstSettings,
    /// Sub-agents can be given another provider or model than the session's.
    SubAgentsSwitchModel,
    /// Offered only from a newer version of the program than the installed one.
    NeedsNewerVersion,
}

/// `model_sources_not = { openrouter = "login_required", ... }` of a catalog entry.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SourceNots {
    #[serde(default)]
    pub openrouter: Option<NoReason>,
    #[serde(default)]
    pub ollama: Option<NoReason>,
    #[serde(default)]
    pub lmstudio: Option<NoReason>,
    #[serde(default)]
    pub llamaapp: Option<NoReason>,
    #[serde(default)]
    pub strata: Option<NoReason>,
    #[serde(default)]
    pub unsloth: Option<NoReason>,
    #[serde(default)]
    pub magnitude: Option<NoReason>,
}

/// Whether an agent can use one model source, as the Settings table shows it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum SourceSupport {
    /// The catalog has a launch for it.
    Yes,
    /// The catalog names a reason.
    No { reason: NoReason },
    /// Neither a launch nor a reason: nobody has looked yet.
    Unchecked,
}

/// The seven sources of one agent.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct ModelSupport {
    pub openrouter: SourceSupport,
    pub ollama: SourceSupport,
    pub lmstudio: SourceSupport,
    pub llamaapp: SourceSupport,
    pub strata: SourceSupport,
    pub unsloth: SourceSupport,
    pub magnitude: SourceSupport,
}

impl ModelSupport {
    /// The installed version is too old for the program's cloud models.
    pub fn openrouter_needs_newer_version(&mut self) {
        if self.openrouter == SourceSupport::Yes {
            self.openrouter = SourceSupport::No {
                reason: NoReason::NeedsNewerVersion,
            };
        }
    }

    /// The installed version is too old for the program's local models.
    pub fn local_needs_newer_version(&mut self) {
        for source in [
            &mut self.ollama,
            &mut self.lmstudio,
            &mut self.llamaapp,
            &mut self.strata,
            &mut self.unsloth,
            &mut self.magnitude,
        ] {
            if *source == SourceSupport::Yes {
                *source = SourceSupport::No {
                    reason: NoReason::NeedsNewerVersion,
                };
            }
        }
    }
}

fn support(offered: bool, not: Option<NoReason>) -> SourceSupport {
    match (offered, not) {
        (true, _) => SourceSupport::Yes,
        (false, Some(reason)) => SourceSupport::No { reason },
        (false, None) => SourceSupport::Unchecked,
    }
}

impl SourceNots {
    /// What an agent with these `local` and `remote` launches and these reasons can use. A launch
    /// wins over a reason (a user profile may add one the catalog lacks).
    pub fn support(
        &self,
        local: Option<&LocalSpecs>,
        remote: Option<&RemoteSpecs>,
    ) -> ModelSupport {
        ModelSupport {
            openrouter: support(
                remote.is_some_and(|remote| remote.openrouter.is_some()),
                self.openrouter,
            ),
            ollama: support(
                local.is_some_and(|local| local.ollama.is_some()),
                self.ollama,
            ),
            lmstudio: support(
                local.is_some_and(|local| local.lmstudio.is_some()),
                self.lmstudio,
            ),
            llamaapp: support(
                local.is_some_and(|local| local.llamaapp.is_some()),
                self.llamaapp,
            ),
            strata: support(
                local.is_some_and(|local| local.strata.is_some()),
                self.strata,
            ),
            unsloth: support(
                local.is_some_and(|local| local.unsloth.is_some()),
                self.unsloth,
            ),
            magnitude: support(
                local.is_some_and(|local| local.magnitude.is_some()),
                self.magnitude,
            ),
        }
    }
}

/// Load check of a catalog entry: a source with a launch must not also name a reason, since the
/// table would say "no" to something the menu offers.
pub fn check(
    nots: &SourceNots,
    local: Option<&LocalSpecs>,
    remote: Option<&RemoteSpecs>,
) -> Result<(), &'static str> {
    let both = [
        (
            nots.openrouter,
            remote.is_some_and(|r| r.openrouter.is_some()),
        ),
        (nots.ollama, local.is_some_and(|l| l.ollama.is_some())),
        (nots.lmstudio, local.is_some_and(|l| l.lmstudio.is_some())),
        (nots.llamaapp, local.is_some_and(|l| l.llamaapp.is_some())),
        (nots.strata, local.is_some_and(|l| l.strata.is_some())),
        (nots.unsloth, local.is_some_and(|l| l.unsloth.is_some())),
        (nots.magnitude, local.is_some_and(|l| l.magnitude.is_some())),
    ];
    if both
        .iter()
        .any(|(reason, offered)| reason.is_some() && *offered)
    {
        return Err("model_sources_not names a source that has a local or remote launch");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::start_model::{LocalLaunch, RemoteLaunch};

    fn local() -> LocalSpecs {
        LocalSpecs {
            ollama: Some(LocalLaunch::default()),
            lmstudio: None,
            llamaapp: None,
            strata: None,
            unsloth: None,
            magnitude: None,
        }
    }

    #[test]
    fn a_launch_means_yes_a_reason_no_and_nothing_unchecked() {
        let nots = SourceNots {
            openrouter: Some(NoReason::LoginRequired),
            ollama: None,
            lmstudio: Some(NoReason::ConfigFileOnly),
            llamaapp: Some(NoReason::OtherProtocol),
            strata: Some(NoReason::LoginRequired),
            unsloth: Some(NoReason::OtherProtocol),
            magnitude: None,
        };
        let found = nots.support(Some(&local()), None);
        assert_eq!(found.ollama, SourceSupport::Yes);
        assert_eq!(
            found.openrouter,
            SourceSupport::No {
                reason: NoReason::LoginRequired
            }
        );
        assert_eq!(
            found.lmstudio,
            SourceSupport::No {
                reason: NoReason::ConfigFileOnly
            }
        );
        assert_eq!(
            found.llamaapp,
            SourceSupport::No {
                reason: NoReason::OtherProtocol
            }
        );
        assert_eq!(
            found.strata,
            SourceSupport::No {
                reason: NoReason::LoginRequired
            }
        );
        assert_eq!(
            SourceNots::default().support(None, None).strata,
            SourceSupport::Unchecked
        );
        assert_eq!(
            SourceNots::default().support(None, None).llamaapp,
            SourceSupport::Unchecked
        );
        assert_eq!(
            SourceNots::default().support(None, None).openrouter,
            SourceSupport::Unchecked
        );
    }

    #[test]
    fn serializes_for_the_window() {
        let nots = SourceNots {
            openrouter: Some(NoReason::KeyAsArgumentOnly),
            ..SourceNots::default()
        };
        let json = serde_json::to_value(nots.support(Some(&local()), None)).unwrap();
        assert_eq!(
            json,
            serde_json::json!({
                "openrouter": { "state": "no", "reason": "key_as_argument_only" },
                "ollama": { "state": "yes" },
                "lmstudio": { "state": "unchecked" },
                "llamaapp": { "state": "unchecked" },
                "strata": { "state": "unchecked" },
                "unsloth": { "state": "unchecked" },
                "magnitude": { "state": "unchecked" },
            })
        );
    }

    #[test]
    fn every_reason_parses_and_an_unknown_one_does_not() {
        for name in [
            "own_models_only",
            "config_file_only",
            "login_required",
            "no_model_per_start",
            "key_as_argument_only",
            "other_protocol",
            "writes_user_settings",
        ] {
            let text = format!("openrouter = \"{name}\"");
            assert!(toml::from_str::<SourceNots>(&text).is_ok(), "{name}");
        }
        assert!(toml::from_str::<SourceNots>("openrouter = \"because\"").is_err());
        assert!(toml::from_str::<SourceNots>("cloud = \"login_required\"").is_err());
    }

    #[test]
    fn a_reason_beside_a_launch_is_refused() {
        let nots = SourceNots {
            ollama: Some(NoReason::OtherProtocol),
            ..SourceNots::default()
        };
        assert!(check(&nots, Some(&local()), None).is_err());
        assert!(check(&nots, None, None).is_ok());
        let remote = RemoteSpecs {
            openrouter: Some(RemoteLaunch {
                protocol: crate::start_model::Protocol::Openai,
                args: Vec::new(),
                env: Default::default(),
                adapter: None,
                note: None,
            }),
        };
        let cloud = SourceNots {
            openrouter: Some(NoReason::LoginRequired),
            ..SourceNots::default()
        };
        assert!(check(&cloud, None, Some(&remote)).is_err());
    }
}
