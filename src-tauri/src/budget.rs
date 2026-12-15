use chrono::{NaiveDate, Utc};
use fs2::FileExt;
use serde::{Deserialize, Serialize};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::Path;

use crate::error::{AppError, AppResult};

const DAILY_REQUESTS: u64 = 100;
const DAILY_TOKENS: u64 = 200_000;
// Units are tenths of a microdollar: $0.40 / $1.60 per million input / output tokens.
const MAX_SPEND: u64 = 35_000_000;

#[derive(Clone, Copy)]
pub struct Usage {
    pub input: u64,
    pub output: u64,
}

impl Usage {
    fn tokens(self) -> u64 {
        self.input.saturating_add(self.output)
    }

    fn cost(self) -> u64 {
        self.input
            .saturating_mul(4)
            .saturating_add(self.output.saturating_mul(16))
    }
}

#[derive(Serialize, Deserialize, Default)]
struct Ledger {
    day: Option<NaiveDate>,
    requests: u64,
    tokens: u64,
    spent: u64,
}

pub struct Reservation {
    day: NaiveDate,
    usage: Usage,
}

impl Ledger {
    fn reserve(&mut self, day: NaiveDate, usage: Usage) -> AppResult<Reservation> {
        let spent = self.spent.saturating_add(usage.cost());
        if spent > MAX_SPEND {
            return Err(AppError::Drafting(
                "Ghostwriter's OpenAI spend limit has been reached.",
            ));
        }
        if self.day != Some(day) {
            self.day = Some(day);
            self.requests = 0;
            self.tokens = 0;
        }
        let tokens = self.tokens.saturating_add(usage.tokens());
        if self.requests >= DAILY_REQUESTS || tokens > DAILY_TOKENS {
            return Err(AppError::Drafting(
                "Your daily Ghostwriter limit has been reached. Try again tomorrow (UTC).",
            ));
        }
        self.tokens = tokens;
        self.requests += 1;
        self.spent = spent;
        Ok(Reservation { day, usage })
    }

    fn settle(&mut self, reservation: Reservation, actual: Usage) {
        self.spent = self
            .spent
            .saturating_sub(reservation.usage.cost())
            .saturating_add(actual.cost());
        if self.day == Some(reservation.day) {
            self.tokens = self
                .tokens
                .saturating_sub(reservation.usage.tokens())
                .saturating_add(actual.tokens());
        }
    }
}

fn update<T>(path: &Path, action: impl FnOnce(&mut Ledger) -> AppResult<T>) -> AppResult<T> {
    let lock = OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(path.with_extension("lock"))?;
    FileExt::lock_exclusive(&lock)?;
    let mut ledger = match fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes)?,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ledger::default(),
        Err(err) => return Err(err.into()),
    };
    let result = action(&mut ledger)?;
    let tmp = path.with_extension("tmp");
    let mut file = fs::File::create(&tmp)?;
    serde_json::to_writer(&mut file, &ledger)?;
    file.flush()?;
    file.sync_all()?;
    fs::rename(tmp, path)?;
    Ok(result)
}

pub fn reserve(path: &Path, usage: Usage) -> AppResult<Reservation> {
    update(path, |ledger| {
        ledger.reserve(Utc::now().date_naive(), usage)
    })
}

pub fn settle(path: &Path, reservation: Reservation, actual: Usage) -> AppResult<()> {
    update(path, |ledger| {
        ledger.settle(reservation, actual);
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reservation_counts_pending_tokens_and_settles_actual_usage() {
        let mut ledger = Ledger::default();
        let day = Utc::now().date_naive();
        let estimate = Usage {
            input: DAILY_TOKENS - 500,
            output: 500,
        };
        let ticket = ledger.reserve(day, estimate).unwrap();
        assert!(ledger.reserve(day, estimate).is_err());
        let actual = Usage {
            input: 100,
            output: 20,
        };
        ledger.settle(ticket, actual);
        assert_eq!(ledger.tokens, 120);
        assert_eq!(ledger.spent, 720);
        assert_eq!(ledger.requests, 1);
    }

    #[test]
    fn utc_rollover_resets_daily_limits_but_not_lifetime_spend() {
        let mut ledger = Ledger::default();
        let day = Utc::now().date_naive();
        let usage = Usage {
            input: 10,
            output: 5,
        };
        let first = ledger.reserve(day, usage).unwrap();
        for _ in 1..DAILY_REQUESTS {
            ledger.reserve(day, usage).unwrap();
        }
        assert!(ledger.reserve(day, usage).is_err());
        ledger.reserve(day.succ_opt().unwrap(), usage).unwrap();
        ledger.settle(
            first,
            Usage {
                input: 0,
                output: 0,
            },
        );
        assert_eq!(ledger.requests, 1);
        assert_eq!(ledger.tokens, usage.tokens());
        assert_eq!(ledger.spent, DAILY_REQUESTS * usage.cost());
    }

    #[test]
    fn persisted_reservation_blocks_spending_after_restart() {
        let dir = std::env::temp_dir().join(uuid::Uuid::now_v7().to_string());
        fs::create_dir(&dir).unwrap();
        let path = dir.join("usage.json");
        let usage = Usage {
            input: 0,
            output: 1,
        };
        update(&path, |ledger| {
            ledger.spent = MAX_SPEND - usage.cost();
            Ok(())
        })
        .unwrap();
        let ticket = reserve(&path, usage).unwrap();
        assert!(reserve(&path, usage).is_err());
        settle(
            &path,
            ticket,
            Usage {
                input: 0,
                output: 0,
            },
        )
        .unwrap();
        assert!(reserve(&path, usage).is_ok());
        fs::remove_dir_all(dir).unwrap();
    }
}
