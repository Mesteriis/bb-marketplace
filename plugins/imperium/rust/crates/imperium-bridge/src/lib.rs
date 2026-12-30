//! Тонкий слой связи ядра Империума с BB (ADR-0013 §3, §3а): ABI v1 поверх WebAssembly,
//! собственный кодек JSON, диспетчер операций. Бизнес-правил здесь нет — они живут в `imperium-core`.
//!
//! `unsafe` разрешён только в [`abi`] (граница с хостом); остальные модули его не содержат.
#![deny(unsafe_code)]

pub mod abi;
pub mod codec;
pub mod dispatch;
mod ops_exec;
mod ops_forecast;
mod ops_forecast_pipeline;
mod ops_quality;
mod ops_quality_i18n;
mod ops_quality_imports;
mod ops_quality_measure;
mod ops_quality_performance;
mod ops_quality_proposal;
mod ops_scheduler;
