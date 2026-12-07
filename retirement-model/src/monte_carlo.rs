use super::{Plan, SavingsItem};

pub(super) const PATH_COUNT: usize = 1_000;
const CORRELATION: f64 = 0.70;
const SEED: u64 = 0x3dfc1afa8e5b9047;

#[derive(Default)]
pub(super) struct Projection {
    pub months: Vec<Month>,
    pub shortfall_probability: f64,
}

#[derive(Default)]
pub(super) struct Month {
    pub income: f64,
    pub expenses: f64,
    pub growth: f64,
    pub balance: f64,
    pub shortfall: f64,
    pub price_index: f64,
    pub real_growth: f64,
    pub low: f64,
    pub median: f64,
    pub high: f64,
    previous_price_index: f64,
}

#[derive(Clone, Copy, Default)]
struct Account {
    balance: f64,
    monthly_expected_return: f64,
    log_drift: f64,
    log_volatility: f64,
}

impl From<&SavingsItem> for Account {
    fn from(item: &SavingsItem) -> Self {
        // The inputs are the arithmetic mean and standard deviation of the
        // annual simple return. Match those moments with a lognormal multiplier.
        let annual_log_variance = (item.annual_volatility / (1.0 + item.annual_return))
            .powi(2)
            .ln_1p();
        let monthly_log_variance = annual_log_variance / 12.0;
        Self {
            balance: item.balance,
            monthly_expected_return: (item.annual_return.ln_1p() / 12.0).exp_m1(),
            log_drift: item.annual_return.ln_1p() / 12.0 - monthly_log_variance / 2.0,
            log_volatility: monthly_log_variance.sqrt(),
        }
    }
}

impl Plan {
    fn schedule(&self) -> Vec<Month> {
        let monthly_inflation = (self.inflation.ln_1p() / 12.0).exp();
        let mut price_index = 1.0;
        let mut previous_price_index = 1.0;
        (self.start..=self.end)
            .map(|month| {
                let mut row = Month {
                    price_index,
                    previous_price_index,
                    ..Month::default()
                };
                for flow in self.flows.iter().filter(|flow| flow.occurs_in(month)) {
                    let amount = if flow.indexed {
                        flow.amount * price_index
                    } else {
                        flow.amount
                    };
                    if flow.income {
                        row.income += amount;
                    } else {
                        row.expenses += amount;
                    }
                }
                previous_price_index = price_index;
                price_index *= monthly_inflation;
                row
            })
            .collect()
    }

    pub(super) fn project(&self) -> Projection {
        let mut months = self.schedule();
        let mut opening_accounts: Vec<_> = self.savings.iter().map(Account::from).collect();
        if opening_accounts.is_empty() {
            opening_accounts.push(Account::default());
        }
        let stochastic = opening_accounts
            .iter()
            .any(|account| account.log_volatility > 0.0);
        // When returns are fixed, every path is identical.
        let path_count = if stochastic { PATH_COUNT } else { 1 };
        let weight = 1.0 / path_count as f64;
        let common_loading = CORRELATION.sqrt();
        let independent_loading = (1.0 - CORRELATION).sqrt();
        let mut balances = vec![0.0; months.len() * path_count];
        let mut accounts = opening_accounts.clone();
        let mut rng = NormalRng {
            state: SEED,
            spare: None,
        };
        let mut paths_with_shortfall = 0;

        for path in 0..path_count {
            accounts.copy_from_slice(&opening_accounts);
            let mut had_shortfall = false;
            for (index, month) in months.iter_mut().enumerate() {
                let common = if stochastic {
                    rng.normal() * common_loading
                } else {
                    0.0
                };
                let mut opening_balance = 0.0;
                let mut growth = 0.0;
                let mut after_growth = 0.0;
                for account in &mut accounts {
                    let rate = if account.log_volatility > 0.0 {
                        let shock = common + independent_loading * rng.normal();
                        (account.log_drift + account.log_volatility * shock).exp_m1()
                    } else {
                        account.monthly_expected_return
                    };
                    opening_balance += account.balance;
                    let gain = account.balance * rate;
                    growth += gain;
                    account.balance += gain;
                    after_growth += account.balance;
                }

                let net = after_growth + (month.income - month.expenses);
                let balance = net.max(0.0);
                let shortfall = (-net).max(0.0);
                let real_growth =
                    after_growth / month.price_index - opening_balance / month.previous_price_index;
                allocate_cash_flow(&mut accounts, balance, after_growth);

                had_shortfall |= shortfall >= 0.005;
                balances[index * path_count + path] = balance;
                month.growth += growth * weight;
                month.real_growth += real_growth * weight;
                month.balance += balance * weight;
                month.shortfall += shortfall * weight;
            }
            paths_with_shortfall += usize::from(had_shortfall);
        }

        for (month, values) in months.iter_mut().zip(balances.chunks_exact_mut(path_count)) {
            month.low = percentile(values, 10);
            month.median = percentile(values, 50);
            month.high = percentile(values, 90);
        }
        Projection {
            months,
            shortfall_probability: paths_with_shortfall as f64 * weight,
        }
    }
}

fn allocate_cash_flow(accounts: &mut [Account], balance: f64, after_growth: f64) {
    if after_growth > 0.0 {
        for account in accounts {
            account.balance = (account.balance / after_growth) * balance;
        }
    } else {
        let per_account = balance / accounts.len() as f64;
        for account in accounts {
            account.balance = per_account;
        }
    }
}

fn percentile(values: &mut [f64], percentile: usize) -> f64 {
    let rank = (values.len() * percentile).div_ceil(100) - 1;
    *values.select_nth_unstable_by(rank, f64::total_cmp).1
}

struct NormalRng {
    state: u64,
    spare: Option<f64>,
}

impl NormalRng {
    // SplitMix64, using the high 32 bits for a uniform sample strictly in (0, 1).
    fn uniform(&mut self) -> f64 {
        self.state = self.state.wrapping_add(0x9e3779b97f4a7c15);
        let mut bits = self.state;
        bits = (bits ^ (bits >> 30)).wrapping_mul(0xbf58476d1ce4e5b9);
        bits = (bits ^ (bits >> 27)).wrapping_mul(0x94d049bb133111eb);
        bits ^= bits >> 31;
        (f64::from((bits >> 32) as u32) + 0.5) / 4_294_967_296.0
    }

    // Marsaglia polar method; the second draw is saved for the next call.
    fn normal(&mut self) -> f64 {
        if let Some(spare) = self.spare.take() {
            return spare;
        }
        loop {
            let x = 2.0 * self.uniform() - 1.0;
            let y = 2.0 * self.uniform() - 1.0;
            let radius = x * x + y * y;
            if radius > 0.0 && radius < 1.0 {
                let scale = (-2.0 * radius.ln() / radius).sqrt();
                self.spare = Some(y * scale);
                return x * scale;
            }
        }
    }
}
