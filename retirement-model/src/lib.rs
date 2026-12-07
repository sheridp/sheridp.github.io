use std::cell::RefCell;

mod monte_carlo;
mod social_security;

use monte_carlo::Projection;

struct CashFlow {
    amount: f64,
    first_month: i32,
    last_month: i32,
    interval: i32,
    indexed: bool,
    income: bool,
}

impl CashFlow {
    fn occurs_in(&self, month: i32) -> bool {
        if self.interval == 0 {
            return month == self.first_month;
        }
        month >= self.first_month
            && month <= self.last_month
            && (month - self.first_month) % self.interval == 0
    }
}

struct SavingsItem {
    balance: f64,
    annual_return: f64,
    annual_volatility: f64,
}

struct Plan {
    start: i32,
    end: i32,
    savings: Vec<SavingsItem>,
    inflation: f64,
    flows: Vec<CashFlow>,
}

// U.S. retirement benefits, for workers born in 1943 or later.
// The browser asks for the benefit at full retirement age, not at age 62 or 70.
#[no_mangle]
pub extern "C" fn full_retirement_age(birth_year: i32) -> i32 {
    match birth_year {
        1943..=1954 => 66 * 12,
        1955..=1959 => 66 * 12 + (birth_year - 1954) * 2,
        1960.. => 67 * 12,
        _ => 0,
    }
}

#[no_mangle]
pub extern "C" fn social_security_multiplier(birth_year: i32, claiming_age: i32) -> f64 {
    let full_age = full_retirement_age(birth_year);
    if full_age == 0 || !(62 * 12..=70 * 12).contains(&claiming_age) {
        return f64::NAN;
    }
    let early_months = full_age - claiming_age;
    if early_months > 0 {
        let first_36 = f64::from(early_months.min(36));
        let remaining = f64::from((early_months - 36).max(0));
        1.0 - first_36 * (0.05 / 9.0) - remaining * (0.05 / 12.0)
    } else {
        1.0 - f64::from(early_months) * (0.08 / 12.0)
    }
}

#[derive(Default)]
struct Simulation {
    plan: Option<Plan>,
    projection: Projection,
}

// A single browser instance runs one projection at a time. The small scalar ABI
// avoids a JS glue toolchain and sharing raw memory or allocator ownership.
thread_local! {
    static SIMULATION: RefCell<Simulation> = RefCell::new(Simulation::default());
}

#[no_mangle]
pub extern "C" fn begin_projection(start: i32, end: i32, inflation: f64) {
    SIMULATION.with(|state| {
        *state.borrow_mut() = Simulation {
            plan: Some(Plan {
                start,
                end,
                savings: Vec::new(),
                inflation,
                flows: Vec::new(),
            }),
            projection: Projection::default(),
        };
    });
}

#[no_mangle]
pub extern "C" fn add_savings_item(balance: f64, annual_return: f64, annual_volatility: f64) {
    SIMULATION.with(|state| {
        if let Some(plan) = &mut state.borrow_mut().plan {
            plan.savings.push(SavingsItem {
                balance,
                annual_return,
                annual_volatility,
            });
        }
    });
}

#[no_mangle]
pub extern "C" fn add_cash_flow(
    amount: f64,
    first_month: i32,
    last_month: i32,
    interval: i32,
    indexed: i32,
    income: i32,
) {
    SIMULATION.with(|state| {
        if let Some(plan) = &mut state.borrow_mut().plan {
            plan.flows.push(CashFlow {
                amount,
                first_month,
                last_month,
                interval,
                indexed: indexed != 0,
                income: income != 0,
            });
        }
    });
}

#[no_mangle]
pub extern "C" fn run_projection() -> usize {
    SIMULATION.with(|state| {
        let mut state = state.borrow_mut();
        // Consume the plan so the caller must set fresh inputs for each run.
        let Some(plan) = state.plan.take() else {
            return 0;
        };
        state.projection = plan.project();
        state.projection.months.len()
    })
}

#[no_mangle]
pub extern "C" fn projection_value(index: usize, field: u32) -> f64 {
    SIMULATION.with(|state| {
        let state = state.borrow();
        let Some(month) = state.projection.months.get(index) else {
            return f64::NAN;
        };
        match field {
            0 => month.income,
            1 => month.expenses,
            2 => month.growth,
            3 => month.balance,
            4 => month.shortfall,
            5 => month.price_index,
            6 => month.real_growth,
            7 => month.low,
            8 => month.median,
            9 => month.high,
            _ => f64::NAN,
        }
    })
}

#[no_mangle]
pub extern "C" fn projection_shortfall_probability() -> f64 {
    SIMULATION.with(|state| state.borrow().projection.shortfall_probability)
}

#[no_mangle]
pub extern "C" fn projection_path_count() -> usize {
    monte_carlo::PATH_COUNT
}

#[cfg(test)]
mod tests {
    use super::*;

    fn approximately(actual: f64, expected: f64) {
        assert!((actual - expected).abs() < 1e-8, "{actual} != {expected}");
    }

    #[test]
    fn dated_expenses_respect_repeat_schedule_end_and_indexing() {
        let plan = Plan {
            start: 100,
            end: 127,
            savings: vec![SavingsItem {
                balance: 1_000.0,
                annual_return: 0.0,
                annual_volatility: 0.0,
            }],
            inflation: 0.10,
            flows: vec![
                CashFlow {
                    amount: 100.0,
                    first_month: 100,
                    last_month: 112,
                    interval: 12,
                    indexed: true,
                    income: false,
                },
                CashFlow {
                    amount: 50.0,
                    first_month: 112,
                    last_month: 112,
                    interval: 0,
                    indexed: false,
                    income: false,
                },
            ],
        };
        let months = plan.project().months;
        approximately(months[0].expenses, 100.0);
        approximately(months[1].expenses, 0.0);
        approximately(months[12].expenses, 160.0);
        approximately(months[24].expenses, 0.0);
        approximately(months[27].balance, 740.0);
    }

    #[test]
    fn savings_items_compound_independently() {
        let plan = Plan {
            start: 0,
            end: 23,
            savings: vec![
                SavingsItem {
                    balance: 1_000.0,
                    annual_return: 0.0,
                    annual_volatility: 0.0,
                },
                SavingsItem {
                    balance: 1_000.0,
                    annual_return: 0.12,
                    annual_volatility: 0.0,
                },
            ],
            inflation: 0.0,
            flows: vec![],
        };
        let months = plan.project().months;
        approximately(months[11].balance, 2_120.0);
        approximately(months[23].balance, 2_254.4);
        let last = &months[23];
        assert_eq!([last.low, last.median, last.high], [last.balance; 3]);
    }

    #[test]
    fn net_cash_flow_is_allocated_proportionally_after_returns() {
        let annual_return = 1.01_f64.powi(12) - 1.0;
        let mut plan = Plan {
            start: 0,
            end: 1,
            savings: vec![
                SavingsItem {
                    balance: 100.0,
                    annual_return: 0.0,
                    annual_volatility: 0.0,
                },
                SavingsItem {
                    balance: 300.0,
                    annual_return,
                    annual_volatility: 0.0,
                },
            ],
            inflation: 0.0,
            flows: vec![CashFlow {
                amount: 403.0,
                first_month: 0,
                last_month: 0,
                interval: 0,
                indexed: false,
                income: true,
            }],
        };
        // First month's income doubles both post-return balances ($100 and $303).
        approximately(plan.project().months[1].balance, 200.0 + 606.0 * 1.01);
        plan.flows[0].income = false;
        plan.flows[0].amount = 201.5;
        approximately(plan.project().months[1].balance, 50.0 + 151.5 * 1.01);
    }

    #[test]
    fn surplus_without_savings_items_goes_to_cash() {
        let plan = Plan {
            start: 0,
            end: 11,
            savings: vec![],
            inflation: 0.0,
            flows: vec![CashFlow {
                amount: 100.0,
                first_month: 0,
                last_month: 0,
                interval: 0,
                indexed: false,
                income: true,
            }],
        };
        approximately(plan.project().months[11].balance, 100.0);
    }

    #[test]
    fn real_growth_explains_changes_in_purchasing_power() {
        let plan = Plan {
            start: 0,
            end: 12,
            savings: vec![SavingsItem {
                balance: 1_100.0,
                annual_return: 0.0,
                annual_volatility: 0.0,
            }],
            inflation: 0.10,
            flows: vec![],
        };
        let months = plan.project().months;
        approximately(
            months.last().unwrap().balance / months.last().unwrap().price_index,
            1_000.0,
        );
        approximately(months.iter().map(|month| month.real_growth).sum(), -100.0);
    }

    #[test]
    fn unpaid_expenses_are_reported_without_carrying_debt() {
        let plan = Plan {
            start: 100,
            end: 102,
            savings: vec![SavingsItem {
                balance: 50.0,
                annual_return: 0.0,
                annual_volatility: 0.0,
            }],
            inflation: 0.0,
            flows: vec![
                CashFlow {
                    amount: 100.0,
                    first_month: 99,
                    last_month: 101,
                    interval: 1,
                    indexed: false,
                    income: false,
                },
                CashFlow {
                    amount: 120.0,
                    first_month: 101,
                    last_month: 101,
                    interval: 0,
                    indexed: false,
                    income: true,
                },
            ],
        };
        let projection = plan.project();
        assert_eq!(projection.shortfall_probability, 1.0);
        let months = projection.months;
        approximately(months[0].shortfall, 50.0);
        approximately(months[0].balance, 0.0);
        approximately(months[1].shortfall, 0.0);
        approximately(months[2].balance, 20.0);
    }

    #[test]
    fn volatile_returns_match_the_expected_annual_return_and_spread() {
        let plan = Plan {
            start: 0,
            end: 11,
            savings: vec![SavingsItem {
                balance: 1_000.0,
                annual_return: 0.06,
                annual_volatility: 0.20,
            }],
            inflation: 0.0,
            flows: vec![],
        };
        let first = plan.project();
        let last = first.months.last().unwrap();
        assert!((last.balance - 1_060.0).abs() < 25.0);
        assert!((790.0..870.0).contains(&last.low));
        assert!((990.0..1_090.0).contains(&last.median));
        assert!((1_260.0..1_400.0).contains(&last.high));
        assert_eq!(first.shortfall_probability, 0.0);
        assert_eq!(plan.project().months[11].median, last.median);
    }

    #[test]
    fn shortfall_probability_counts_paths_even_if_they_recover() {
        let plan = Plan {
            start: 0,
            end: 1,
            savings: vec![SavingsItem {
                balance: 1_000.0,
                annual_return: 0.06,
                annual_volatility: 0.20,
            }],
            inflation: 0.0,
            flows: vec![
                CashFlow {
                    amount: 1_000.0,
                    first_month: 0,
                    last_month: 0,
                    interval: 0,
                    indexed: false,
                    income: false,
                },
                CashFlow {
                    amount: 1_000.0,
                    first_month: 1,
                    last_month: 1,
                    interval: 0,
                    indexed: false,
                    income: true,
                },
            ],
        };
        let projection = plan.project();
        assert!((0.35..0.60).contains(&projection.shortfall_probability));
        assert!(projection.months[0].shortfall > 0.0);
        assert_eq!(projection.months[1].shortfall, 0.0);
        assert!(projection.months[1].low >= 1_000.0);
    }

    #[test]
    fn social_security_uses_birth_year_and_claiming_month() {
        assert_eq!(full_retirement_age(1957), 66 * 12 + 6);
        approximately(social_security_multiplier(1984, 62 * 12), 0.70);
        approximately(social_security_multiplier(1984, 67 * 12), 1.00);
        approximately(social_security_multiplier(1984, 70 * 12), 1.24);
        approximately(
            social_security_multiplier(1957, 66 * 12 + 7),
            1.0 + 0.08 / 12.0,
        );
        assert!(social_security_multiplier(1984, 70 * 12 + 1).is_nan());
    }
}
