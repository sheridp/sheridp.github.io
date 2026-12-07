// Published 2027 SSA amounts. Keep the prototype in constant dollars rather
// than attempting to predict future adjustments to these figures.
const CREDIT_EARNINGS: f64 = 1_970.0; // ssa.gov/oact/cola/QC.html
const WAGE_CAP: f64 = 192_300.0; // ssa.gov/oact/cola/cbb.html
const FIRST_BEND_POINT: f64 = 1_340.0; // ssa.gov/oact/cola/bendpoints.html
const SECOND_BEND_POINT: f64 = 8_077.0;
const BENEFIT_YEARS: usize = 35;

// Earnings before end_month, including any earnings already in the start year.
fn calendar_year_earnings(
    start_month: i32,
    end_month: i32,
    annual_pay: f64,
    start_year_earnings: f64,
) -> impl Iterator<Item = f64> {
    let first_year = start_month.div_euclid(12);
    let last_year = (end_month - 1).max(start_month).div_euclid(12);
    (first_year..=last_year).map(move |year| {
        let january = year * 12;
        let months_worked = (end_month.min(january + 12) - start_month.max(january)).max(0);
        let earned = if year == first_year {
            start_year_earnings
        } else {
            0.0
        };
        earned + annual_pay * f64::from(months_worked) / 12.0
    })
}

fn credits_for_year(earnings: f64) -> i32 {
    (earnings / CREDIT_EARNINGS).floor().min(4.0) as i32
}

#[no_mangle]
pub extern "C" fn estimated_social_security_credits(
    start_month: i32,
    end_month: i32,
    current_credits: i32,
    annual_pay: f64,
    start_year_earnings: f64,
) -> i32 {
    let calendar_credits: i32 =
        calendar_year_earnings(start_month, end_month, annual_pay, start_year_earnings)
            .map(credits_for_year)
            .sum();
    // The user's current total already includes any credits earned this year.
    current_credits + calendar_credits - credits_for_year(start_year_earnings)
}

#[no_mangle]
pub extern "C" fn estimated_full_retirement_benefit(
    start_month: i32,
    end_month: i32,
    annual_pay: f64,
    start_year_earnings: f64,
    past_earning_years: u32,
    average_past_earnings: f64,
) -> f64 {
    // Approximate the older earnings record with a constant-dollar yearly
    // average; then use the highest 35 years, padding with zeros if necessary.
    let mut earnings =
        vec![average_past_earnings; (past_earning_years as usize).min(BENEFIT_YEARS)];
    earnings.extend(
        calendar_year_earnings(start_month, end_month, annual_pay, start_year_earnings)
            .map(|earnings| earnings.min(WAGE_CAP)),
    );
    earnings.sort_unstable_by(|left, right| right.total_cmp(left));
    let aime =
        (earnings.iter().take(BENEFIT_YEARS).sum::<f64>() / (BENEFIT_YEARS * 12) as f64).floor();
    let pia = 0.90 * aime.min(FIRST_BEND_POINT)
        + 0.32 * (aime.min(SECOND_BEND_POINT) - FIRST_BEND_POINT).max(0.0)
        + 0.15 * (aime - SECOND_BEND_POINT).max(0.0);
    (pia * 10.0).floor() / 10.0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn credits_count_partial_years_and_do_not_double_count_prior_credits() {
        let june = 2027 * 12 + 5;
        let february = 2028 * 12 + 1;
        let annual_pay = CREDIT_EARNINGS * 12.0;
        let already_earned = CREDIT_EARNINGS * 3.0;
        assert_eq!(
            estimated_social_security_credits(june, june, 38, annual_pay, already_earned),
            38
        );
        assert_eq!(
            estimated_social_security_credits(june, june + 1, 38, annual_pay, already_earned),
            39
        );
        assert_eq!(
            estimated_social_security_credits(june, february, 38, annual_pay, already_earned),
            40
        );
    }

    #[test]
    fn benefit_uses_bend_points_and_zero_fills_a_short_earnings_record() {
        let january = 2027 * 12;
        assert_eq!(
            estimated_full_retirement_benefit(january, january, 0.0, 0.0, 35, 60_000.0),
            2_377.2
        );
        assert_eq!(
            estimated_full_retirement_benefit(january, january, 0.0, 0.0, 7, 60_000.0),
            900.0
        );
    }

    #[test]
    fn benefit_projects_wages_and_caps_each_future_earnings_year() {
        let january = 2027 * 12;
        let next_year = january + 12;
        let capped =
            estimated_full_retirement_benefit(january, next_year, WAGE_CAP, 0.0, 34, 60_000.0);
        assert_eq!(
            capped,
            estimated_full_retirement_benefit(
                january,
                next_year,
                WAGE_CAP * 2.0,
                0.0,
                34,
                60_000.0
            ),
        );
        assert!(
            capped > estimated_full_retirement_benefit(january, january, 0.0, 0.0, 34, 60_000.0)
        );
    }
}
