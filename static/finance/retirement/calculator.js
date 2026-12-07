const form = document.querySelector("#retirement-form");
const inputs = form.elements;
const namedInputs = Array.from(form.querySelectorAll("input[name]"));
const settingsStatus = document.querySelector("#settings-status");
const exportButton = document.querySelector("#export-settings");
const status = document.querySelector("#simulation-status");
const results = document.querySelector("#simulation-results");
const payEnd = document.querySelector("#pay-end");
const creditEstimate = document.querySelector("#credit-estimate");
const benefitEstimate = document.querySelector("#benefit-estimate");
const socialSecurityFields = document.querySelector("#social-security-fields");
const savingsTemplate = document.querySelector("#savings-item-template");
const savingsList = document.querySelector("#savings-items");
const addSavingsButton = document.querySelector("#add-savings");
const flowTemplate = document.querySelector("#cash-flow-template");
const chart = document.querySelector("#projection-chart");
const tableBody = document.querySelector("#projection-rows");
const cashFlowLists = {
  income: document.querySelector("#income-items"),
  expense: document.querySelector("#expense-items"),
};
const addButtons = {
  income: document.querySelector("#add-income"),
  expense: document.querySelector("#add-expense"),
};

const settingsKey = "sheridp.retirement-simulator.settings.v1";
const savingsFields = { name: "name", balance: "balance", rate: "annual-return", volatility: "volatility" };
const cashFlowFields = {
  name: "name", amount: "amount", interval: "frequency", first: "first", last: "last", indexed: "indexed",
};
const storageUnavailable = "This browser couldn’t save settings. You can still export them.";

const dollars = new Intl.NumberFormat("en-US", {
  style: "currency", currency: "USD", maximumFractionDigits: 0,
});
const amountFormat = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });
const chartDollars = new Intl.NumberFormat("en-US", {
  style: "currency", currency: "USD", notation: "compact", maximumFractionDigits: 1,
});
const probabilityFormat = new Intl.NumberFormat("en-US", {
  style: "percent", maximumFractionDigits: 1,
});
const monthName = new Intl.DateTimeFormat("en-US", {
  month: "short", year: "numeric", timeZone: "UTC",
});

// Field numbers in projection_value() in the Rust model.
const incomeField = 0;
const expensesField = 1;
const growthField = 2;
const balanceField = 3;
const shortfallField = 4;
const priceIndexField = 5;
const realGrowthField = 6;
const lowBalanceField = 7;
const medianBalanceField = 8;
const highBalanceField = 9;

let model;
let lastProjection;
let updateTimer;

function dateToMonth(value) {
  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(value);
  return match ? Number(match[1]) * 12 + Number(match[2]) - 1 : NaN;
}

function yearOf(month) {
  return Math.floor(month / 12);
}

function formatMonth(month) {
  return monthName.format(Date.UTC(yearOf(month), month % 12, 1));
}

function dateValue(input) {
  const month = dateToMonth(input.value);
  if (!Number.isFinite(month) || month < dateToMonth(input.min) || month > dateToMonth(input.max)) {
    throw new Error("Enter a valid month and year (YYYY-MM).");
  }
  return month;
}

function retirementAge(months) {
  const years = Math.floor(months / 12);
  const remainder = months % 12;
  return remainder ? `${years} years, ${remainder} mo.` : `${years} years`;
}

function field(row, key) {
  return row.querySelector(`[data-field="${key}"]`);
}

function moneyValue(input) {
  const raw = input.value.trim();
  if (!raw) return null;
  const looksLikeMoney = /^(?:(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{0,2})?|\.\d{1,2})$/.test(raw);
  return looksLikeMoney ? Number(raw.replaceAll(",", "")) : NaN;
}

function syncMoneyInput(input, format = false) {
  const amount = moneyValue(input);
  const maximum = Number(input.dataset.moneyMax);
  if (Number.isNaN(amount) || (amount === null && input.required && input.value !== "")) {
    input.setCustomValidity("Enter a nonnegative dollar amount, such as 1234.56 or 1,234.56.");
  } else if (amount > maximum) {
    input.setCustomValidity(`Enter an amount no greater than ${dollars.format(maximum)}.`);
  } else {
    input.setCustomValidity("");
    if (format && amount !== null) input.value = amountFormat.format(amount);
  }
}

function setMoneyInput(input, value) {
  input.value = value ?? "";
  syncMoneyInput(input, true);
}

function readSetting(input) {
  if (input.matches("[data-money-max]")) {
    const amount = moneyValue(input);
    return amount === null || Number.isFinite(amount) ? amount : input.value;
  }
  if (input.type === "checkbox") return input.checked;
  if (input.type === "number") return Number.isFinite(input.valueAsNumber) ? input.valueAsNumber : null;
  return input.value;
}

function readSettingsRows(list, fields) {
  return Array.from(list.children, (row) =>
    Object.fromEntries(Object.entries(fields).map(([key, name]) => [key, readSetting(field(row, name))])),
  );
}

function snapshotSettings() {
  return {
    version: 1,
    inputs: Object.fromEntries(namedInputs.map((input) => [input.name, readSetting(input)])),
    savings: readSettingsRows(savingsList, savingsFields),
    income: readSettingsRows(cashFlowLists.income, cashFlowFields),
    expenses: readSettingsRows(cashFlowLists.expense, cashFlowFields),
  };
}

function isSettingsRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    && Object.values(value).every((entry) => entry === null || ["string", "number", "boolean"].includes(typeof entry));
}

function restoreSettings() {
  let stored;
  try {
    stored = localStorage.getItem(settingsKey);
  } catch {
    settingsStatus.textContent = storageUnavailable;
    return false;
  }
  if (stored === null) {
    settingsStatus.textContent = "Changes are saved automatically in this browser.";
    return false;
  }

  let settings;
  try {
    settings = JSON.parse(stored);
  } catch {
    // Invalid JSON is handled in the same way as an unsupported version.
  }
  if (settings?.version !== 1 || !isSettingsRecord(settings.inputs)
      || ![settings.savings, settings.income, settings.expenses].every(
        (rows) => Array.isArray(rows) && rows.every(isSettingsRecord),
      )) {
    settingsStatus.textContent = "Saved settings couldn’t be read. The example is shown.";
    return false;
  }

  for (const input of namedInputs) {
    if (!Object.hasOwn(settings.inputs, input.name)) continue;
    const value = settings.inputs[input.name];
    if (input.type === "checkbox") input.checked = value === true;
    else if (input.matches("[data-money-max]")) setMoneyInput(input, value);
    else input.value = value ?? "";
  }
  for (const item of settings.savings) addSavingsItem(item);
  for (const item of settings.income) addCashFlow("income", item);
  for (const item of settings.expenses) addCashFlow("expense", item);
  settingsStatus.textContent = "Restored settings saved in this browser.";
  return true;
}

function saveSettings() {
  let message = "Settings saved in this browser.";
  try {
    localStorage.setItem(settingsKey, JSON.stringify(snapshotSettings()));
  } catch {
    message = storageUnavailable;
  }
  if (settingsStatus.textContent !== message) settingsStatus.textContent = message;
}

function yamlScalar(value) {
  // YAML accepts JSON-quoted scalars; also escape characters YAML treats as
  // line breaks or forbids in a double-quoted literal.
  return JSON.stringify(value).replace(/[\u007f-\u009f\u2028\u2029\ufffe\uffff]/g,
    (character) => "\\u" + character.charCodeAt(0).toString(16).padStart(4, "0"));
}

function exportSettings() {
  const settings = snapshotSettings();
  const lines = [`version: ${settings.version}`, "inputs:"];
  for (const [key, value] of Object.entries(settings.inputs)) {
    lines.push(`  ${key}: ${yamlScalar(value)}`);
  }
  for (const section of ["savings", "income", "expenses"]) {
    const rows = settings[section];
    lines.push(rows.length ? `${section}:` : `${section}: []`);
    for (const row of rows) {
      Object.entries(row).forEach(([key, value], index) => {
        const indent = index === 0 ? "  - " : "    ";
        lines.push(`${indent}${key}: ${yamlScalar(value)}`);
      });
    }
  }

  const url = URL.createObjectURL(new Blob([lines.join("\n"), "\n"], { type: "application/yaml" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "retirement-settings.yaml";
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function bindItem(row, fallback, addButton) {
  const nameInput = field(row, "name");
  const removeButton = field(row, "remove");
  const syncName = () => {
    const name = nameInput.value.trim() || fallback;
    field(row, "heading").textContent = name;
    removeButton.setAttribute("aria-label", `Remove ${name}`);
  };

  nameInput.addEventListener("input", syncName);
  removeButton.addEventListener("click", () => {
    row.remove();
    addButton.focus();
    settingsChanged();
  });
  syncName();
  return nameInput;
}

function addSavingsItem(sample = {}) {
  const fragment = savingsTemplate.content.cloneNode(true);
  const row = fragment.querySelector("fieldset");
  field(row, "name").value = sample.name ?? "";
  setMoneyInput(field(row, "balance"), sample.balance);
  field(row, "annual-return").value = sample.rate ?? "";
  // Earlier saves lack volatility. Preserve deliberately blank values in new saves.
  field(row, "volatility").value = Object.hasOwn(sample, "volatility") ? sample.volatility ?? "" : 12;
  const nameInput = bindItem(row, "Savings item", addSavingsButton);
  savingsList.append(fragment);
  return nameInput;
}

function syncCashFlow(row) {
  const recurring = field(row, "frequency").value !== "0";
  field(row, "last-label").hidden = !recurring;
  field(row, "last").disabled = !recurring;
  field(row, "first-label").firstChild.textContent = recurring ? "First payment month" : "Payment month";
}

function addCashFlow(kind, sample = {}) {
  const fragment = flowTemplate.content.cloneNode(true);
  const row = fragment.querySelector("fieldset");
  field(row, "name").value = sample.name ?? "";
  setMoneyInput(field(row, "amount"), sample.amount);
  field(row, "frequency").value = sample.interval ?? "0";
  field(row, "first").value = sample.first ?? inputs.start.value;
  field(row, "last").value = sample.last ?? "";
  field(row, "indexed").checked = sample.indexed ?? false;
  const fallback = kind === "income" ? "Income item" : "Expense item";
  const nameInput = bindItem(row, fallback, addButtons[kind]);
  field(row, "frequency").addEventListener("input", () => syncCashFlow(row));
  syncCashFlow(row);
  cashFlowLists[kind].append(fragment);
  return nameInput;
}

function readSavings() {
  return Array.from(savingsList.children, (row) => ({
    balance: moneyValue(field(row, "balance")),
    rate: field(row, "annual-return").valueAsNumber / 100,
    volatility: field(row, "volatility").valueAsNumber / 100,
  }));
}

function readCashFlows(end) {
  return Object.entries(cashFlowLists).flatMap(([kind, list]) =>
    Array.from(list.children, (row) => {
      const first = dateValue(field(row, "first"));
      const interval = Number(field(row, "frequency").value);
      const lastInput = field(row, "last");
      const last = !interval ? first : lastInput.value ? dateValue(lastInput) : Math.max(first, end);
      if (last < first) {
        throw new Error(`${field(row, "heading").textContent}: the last payment can’t be before the first.`);
      }
      return [
        moneyValue(field(row, "amount")), first, last, interval,
        Number(field(row, "indexed").checked), Number(kind === "income"),
      ];
    }),
  );
}

function readSocialSecurity(start, end, birth, retirement) {
  if (!inputs.includeSocialSecurity.checked) return;
  const birthYear = yearOf(birth);
  const fullAge = model.full_retirement_age(birthYear);
  if (!fullAge) {
    throw new Error("The Social Security estimate supports birth years from 1943 onward.");
  }
  const claimingAge = inputs.claimYears.valueAsNumber * 12 + inputs.claimMonths.valueAsNumber;
  if (claimingAge > 70 * 12) {
    throw new Error("Choose a Social Security claiming age from 62 through 70 years.");
  }

  const requiredCredits = 40;
  const currentCredits = inputs.currentCredits.valueAsNumber;
  const coveredPay = moneyValue(inputs.coveredPay);
  const startYearEarnings = moneyValue(inputs.startYearEarnings);
  const creditsBy = (month) => model.estimated_social_security_credits(
    start, Math.min(month, retirement), currentCredits, coveredPay, startYearEarnings,
  );
  const finalCredits = creditsBy(retirement);
  creditEstimate.textContent = `Estimated credits at retirement: ${finalCredits} (${currentCredits} now; ${requiredCredits} required).`;
  if (finalCredits < requiredCredits) {
    benefitEstimate.textContent = "No retirement benefit projected. The plan does not reach 40 credits.";
    return;
  }

  const requestedClaim = birth + claimingAge;
  let first = requestedClaim;
  if (creditsBy(first) < requiredCredits) {
    first = Math.max(first, start);
    while (creditsBy(first) < requiredCredits) first += 1;
  }
  const multiplier = model.social_security_multiplier(birthYear, Math.min(first - birth, 70 * 12));
  const fullBenefit = moneyValue(inputs.fullBenefit) ?? model.estimated_full_retirement_benefit(
    start, Math.min(first, retirement), coveredPay, startYearEarnings,
    inputs.pastEarningYears.valueAsNumber, moneyValue(inputs.averagePastEarnings),
  );
  const amount = fullBenefit * multiplier;
  const timing = first > requestedClaim ? " (delayed until projected eligibility)" : "";
  benefitEstimate.textContent = `Estimated benefit: ${dollars.format(amount)}/month before inflation, starting ${formatMonth(first)}${timing}. Full retirement age: ${retirementAge(fullAge)}.`;
  return [amount, first, Math.max(first, end), 1, Number(inputs.indexBenefit.checked), 1];
}

function readPlan() {
  const invalid = Array.from(form.elements).find((input) => input.willValidate && !input.validity.valid);
  if (invalid) {
    const label = invalid.labels[0].firstChild.textContent.trim();
    const item = invalid.closest(".sim-item");
    const context = item ? `${field(item, "heading").textContent}: ` : "";
    throw new Error(`${context}${label}: ${invalid.validationMessage}`);
  }

  const start = dateValue(inputs.start);
  const end = dateValue(inputs.end);
  const inflation = inputs.inflation.valueAsNumber / 100;
  if (end < start || end - start >= 120 * 12) {
    throw new Error("Choose an end month on or after the start, with at most 120 years in the projection.");
  }

  const savings = readSavings();
  const cashFlows = readCashFlows(end);
  const currentAge = inputs.currentYears.valueAsNumber * 12 + inputs.currentMonths.valueAsNumber;
  const workEndAge = inputs.retirementYears.valueAsNumber * 12 + inputs.retirementMonths.valueAsNumber;
  const birth = start - currentAge;
  const retirement = birth + workEndAge;
  if (retirement > start) {
    cashFlows.push([moneyValue(inputs.takeHomePay), start, retirement - 1, 1, Number(inputs.indexPay.checked), 1]);
    payEnd.textContent = `Last paycheck: ${formatMonth(retirement - 1)}.`;
  } else {
    payEnd.textContent = "No future paychecks at this retirement age.";
  }
  const socialSecurity = readSocialSecurity(start, end, birth, retirement);
  if (socialSecurity) cashFlows.push(socialSecurity);
  return { start, end, savings, inflation, cashFlows, realDollars: inputs.realDollars.checked };
}

function project(plan) {
  model.begin_projection(plan.start, plan.end, plan.inflation);
  for (const item of plan.savings) {
    model.add_savings_item(item.balance, item.rate, item.volatility);
  }
  for (const flow of plan.cashFlows) {
    model.add_cash_flow(...flow);
  }
  const monthCount = model.run_projection();
  return Array.from({ length: monthCount }, (_, index) => {
    const value = (fieldIndex) => model.projection_value(index, fieldIndex);
    const divisor = plan.realDollars ? value(priceIndexField) : 1;
    return {
      month: plan.start + index,
      income: value(incomeField) / divisor,
      expenses: value(expensesField) / divisor,
      growth: value(plan.realDollars ? realGrowthField : growthField),
      balance: value(balanceField) / divisor,
      shortfall: value(shortfallField) / divisor,
      low: value(lowBalanceField) / divisor,
      median: value(medianBalanceField) / divisor,
      high: value(highBalanceField) / divisor,
    };
  });
}

function annualize(months) {
  const years = new Map();
  for (const month of months) {
    const year = yearOf(month.month);
    if (!years.has(year)) {
      years.set(year, { income: 0, expenses: 0, growth: 0, shortfall: 0 });
    }
    const total = years.get(year);
    total.income += month.income;
    total.expenses += month.expenses;
    total.growth += month.growth;
    total.shortfall += month.shortfall;
    total.balance = month.balance;
  }
  return years;
}

function renderTable(months) {
  const fragment = document.createDocumentFragment();
  for (const [year, row] of annualize(months)) {
    const tr = document.createElement("tr");
    const heading = document.createElement("th");
    heading.scope = "row";
    heading.textContent = year;
    tr.append(heading);

    for (const key of ["income", "expenses", "growth", "balance", "shortfall"]) {
      const td = document.createElement("td");
      td.textContent = dollars.format(row[key]);
      tr.append(td);
    }
    fragment.append(tr);
  }
  tableBody.replaceChildren(fragment);
}

function drawChart({ start, end, months }) {
  const width = chart.clientWidth;
  const height = chart.clientHeight;
  if (!width || !height) return;
  const density = window.devicePixelRatio || 1;
  chart.width = Math.round(width * density);
  chart.height = Math.round(height * density);
  const ctx = chart.getContext("2d");
  if (!ctx) return;
  ctx.scale(density, density);
  ctx.font = "12px system-ui";
  ctx.lineJoin = "round";

  const peak = months.reduce((maximum, month) => Math.max(maximum, month.high), 0);
  const scale = 10 ** Math.floor(Math.log10(Math.max(peak / 4, 1)));
  const step = ([1, 2, 5, 10].find((tick) => tick * scale >= peak / 4) ?? 10) * scale;
  const limit = step * 4;
  const left = ctx.measureText(chartDollars.format(limit)).width + 12;
  const right = width - 6;
  const top = 10;
  const bottom = height - 27;
  const x = (month) => left + (right - left) * (month - start) / Math.max(end - start, 1);
  const y = (balance) => bottom - (bottom - top) * balance / limit;

  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  ctx.fillStyle = "#4c6258";
  ctx.strokeStyle = "#d8e2da";
  for (let tick = 0; tick <= 4; tick += 1) {
    const balance = tick * step;
    const position = y(balance);
    ctx.fillText(chartDollars.format(balance), left - 8, position);
    ctx.beginPath();
    ctx.moveTo(left, position);
    ctx.lineTo(right, position);
    ctx.stroke();
  }

  const ticks = Math.min(width < 420 ? 3 : 5, end - start + 1);
  for (let tick = 0; tick < ticks; tick += 1) {
    const month = start + Math.round((end - start) * tick / Math.max(ticks - 1, 1));
    ctx.textAlign = tick === 0 ? "left" : tick === ticks - 1 ? "right" : "center";
    ctx.fillText(end - start < 36 ? formatMonth(month) : yearOf(month), x(month), height - 9);
  }

  ctx.beginPath();
  if (months.length === 1) {
    ctx.rect(left, y(months[0].high), 5, y(months[0].low) - y(months[0].high));
  } else {
    ctx.moveTo(left, y(months[0].high));
    for (const row of months) ctx.lineTo(x(row.month), y(row.high));
    for (let index = months.length - 1; index >= 0; index -= 1) {
      const row = months[index];
      ctx.lineTo(x(row.month), y(row.low));
    }
    ctx.closePath();
  }
  ctx.fillStyle = "#cfe6d9";
  ctx.fill();

  ctx.beginPath();
  ctx.moveTo(left, y(months[0].median));
  if (months.length === 1) ctx.lineTo(left + 5, y(months[0].median));
  for (const row of months) ctx.lineTo(x(row.month), y(row.median));
  ctx.strokeStyle = "#176448";
  ctx.lineWidth = 2.5;
  ctx.stroke();
}

function renderProjection(plan, months, shortfallProbability) {
  const ending = months.at(-1);
  const totalShortfall = months.reduce((total, month) => total + month.shortfall, 0);
  document.querySelector("#projection-sample").textContent =
    `${model.projection_path_count().toLocaleString("en-US")} simulated return paths`;
  document.querySelector("#ending-savings").textContent = dollars.format(ending.median);
  document.querySelector("#shortfall-probability").textContent = probabilityFormat.format(shortfallProbability);
  document.querySelector("#total-shortfall").textContent = dollars.format(totalShortfall);
  const units = plan.realDollars ? `${formatMonth(plan.start)} dollars` : "Nominal dollars";
  document.querySelector("#chart-units").textContent = units;
  document.querySelector("#annual-caption").textContent = `Annual breakdown · simulation averages · ${units}`;
  document.querySelector("#investment-column").textContent =
    plan.realDollars ? "Investment gain/loss after inflation" : "Investment gain/loss";

  document.querySelector("#median-key").textContent = `Median ending: ${dollars.format(ending.median)}`;
  document.querySelector("#range-key").textContent =
    `10th–90th percentile ending: ${dollars.format(ending.low)}–${dollars.format(ending.high)}`;
  chart.setAttribute("aria-label",
    `Projected monthly savings from ${formatMonth(plan.start)} to ${formatMonth(plan.end)} in ${units}. The line is the median; the shaded band spans the 10th to 90th percentile. The annual table shows averages.`);
  renderTable(months);
  lastProjection = { start: plan.start, end: plan.end, months };
  results.hidden = false;
  drawChart(lastProjection);
}

function update() {
  socialSecurityFields.hidden = !inputs.includeSocialSecurity.checked;
  socialSecurityFields.disabled = socialSecurityFields.hidden;
  if (!model) return;
  payEnd.textContent = "";
  creditEstimate.textContent = "";
  benefitEstimate.textContent = "";
  let plan;
  try {
    plan = readPlan();
  } catch (error) {
    results.hidden = true;
    lastProjection = undefined;
    status.textContent = error.message;
    return;
  }

  const months = project(plan);
  status.textContent = "";
  renderProjection(plan, months, model.projection_shortfall_probability());
}

function scheduleUpdate() {
  clearTimeout(updateTimer);
  updateTimer = setTimeout(update, 120);
}

function settingsChanged() {
  saveSettings();
  scheduleUpdate();
}

form.addEventListener("input", (event) => {
  if (event.target.matches("[data-money-max]")) syncMoneyInput(event.target);
  settingsChanged();
});
form.addEventListener("focusout", (event) => {
  if (event.target.matches("[data-money-max]")) syncMoneyInput(event.target, true);
});
form.addEventListener("submit", (event) => event.preventDefault());
exportButton.addEventListener("click", exportSettings);
addSavingsButton.addEventListener("click", () => {
  addSavingsItem().focus();
  settingsChanged();
});
for (const [kind, button] of Object.entries(addButtons)) {
  button.addEventListener("click", () => {
    addCashFlow(kind).focus();
    settingsChanged();
  });
}

if (!restoreSettings()) {
  addSavingsItem({ name: "Retirement savings", balance: 180000, rate: 5 });
  addCashFlow("expense", {
    name: "Living expenses", amount: 6300, interval: 1, first: "2027-01", indexed: true,
  });
  addCashFlow("expense", {
    name: "College tuition", amount: 35000, interval: 12, first: "2039-09", last: "2042-09", indexed: true,
  });
}

new ResizeObserver(() => {
  if (lastProjection) drawChart(lastProjection);
}).observe(chart);

async function loadModel() {
  try {
    const response = await fetch(new URL("./retirement.wasm", import.meta.url));
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const { instance } = await WebAssembly.instantiate(await response.arrayBuffer());
    model = instance.exports;
    scheduleUpdate();
  } catch (error) {
    console.error("Could not load the retirement model.", error);
    status.textContent = "The WebAssembly model couldn’t load. If you’re running the local prototype, build the model and reload this page.";
  }
}

loadModel();
