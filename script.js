"use strict";

const searchEndpoint = "https://geocoding-api.open-meteo.com/v1/search";
const forecastEndpoint = "https://api.open-meteo.com/v1/forecast";
const currentFields = [
  "temperature_2m", "apparent_temperature", "relative_humidity_2m",
  "wind_speed_10m", "weather_code", "is_day"
];
const dailyFields = [
  "weather_code", "temperature_2m_max", "temperature_2m_min",
  "precipitation_probability_max"
];
const prefix = "havaye-shahre-man:";
const cacheLifetime = 30 * 60 * 1000;
const weatherGroups = [
  [[0], "صاف", "clear", "moon"],
  [[1, 2], "کمی ابری", "partly-cloudy", "partly-cloudy-night"],
  [[3], "ابری", "cloudy"],
  [[45, 48], "مه", "fog"],
  [[51, 53, 55, 56, 57], "نم‌نم باران", "drizzle"],
  [[61, 63, 65, 66, 67], "باران", "rain"],
  [[71, 73, 75, 77], "برف", "snow"],
  [[80, 81, 82], "رگبار باران", "rain"],
  [[85, 86], "رگبار برف", "snow"],
  [[95, 96, 99], "رعد و برق", "thunder"]
];
const integer = new Intl.NumberFormat("fa-IR");
const weekdayFormat = new Intl.DateTimeFormat("fa-IR", { weekday: "long", timeZone: "UTC" });
const ui = {};
for (const element of document.querySelectorAll("[id]")) {
  ui[element.id] = element;
}

let busy = false;
let displayedWeather = null;
let unit = readStorage("unit") === "F" ? "F" : "C";
const savedCities = readStorage("recent");
let recentCities = Array.isArray(savedCities) ? savedCities.filter(isCity).slice(0, 5) : [];

// Return stored data or null if storage is unavailable or the JSON is invalid.
function readStorage(key) {
  try {
    return JSON.parse(localStorage.getItem(prefix + key));
  } catch {
    return null;
  }
}

// Save data when storage is available and keep the page usable if saving fails.
function writeStorage(key, value) {
  try {
    localStorage.setItem(prefix + key, JSON.stringify(value));
  } catch {
    // The browser may block access to local storage.
  }
}

// Accept entries with a city name and valid coordinates.
function isCity(city) {
  return typeof city?.name === "string" && city.name.trim() !== "" &&
    Number.isFinite(city.latitude) && Math.abs(city.latitude) <= 90 &&
    Number.isFinite(city.longitude) && Math.abs(city.longitude) <= 180;
}

// Use the same cache key for Persian and English names at the same coordinates.
function cityKey(city) {
  return city.latitude + "," + city.longitude;
}

// Show the province and country to distinguish cities that share a name.
function locationLabel(city, detailed = false) {
  const region = typeof city.admin1 === "string" ? city.admin1.trim() : "";
  const country = typeof city.country === "string" ? city.country.trim() : "";
  return [region || (detailed ? "استان نامشخص" : ""), country || "کشور نامشخص"]
    .filter(Boolean).join("، ");
}

// Look up the label and icon for a weather code in the shared table.
function conditionFor(code, night = false) {
  const [, label, dayIcon, nightIcon] = weatherGroups.find(
    // Find the group containing the reported weather code.
    ([codes]) => codes.includes(code)
  ) ?? [[], "نامشخص", "unknown"];
  return { label, icon: night && nightIcon ? nightIcon : dayIcon };
}

// Use Persian digits while preserving the original precision.
function localizedNumber(value) {
  return String(value).replace(
    /[0-9]/g,
    // Replace each digit with its Persian equivalent.
    digit => "۰۱۲۳۴۵۶۷۸۹"[digit]
  )
    .replace(".", "٫").replace("-", "−");
}

// Convert to Fahrenheit for display and round to at most two decimal places.
function temperature(value) {
  if (!Number.isFinite(value)) return "—";
  const formatted = unit === "F"
    ? (value * 9 / 5 + 32).toFixed(2).replace(/\.?0+$/, "")
    : value;
  return localizedNumber(formatted) + " °" + unit;
}

// Isolate numbers and units from the surrounding right-to-left text.
function setValue(element, text) {
  const value = document.createElement("bdi");
  value.dir = "ltr";
  value.textContent = text;
  element.replaceChildren(value);
}

// Keep the current temperature and its unit separate so they can be sized independently.
function setCurrentTemperature(value) {
  const [degrees, symbol] = temperature(value).split(" ");
  setValue(ui.temperature, degrees);
  if (!symbol) return;
  const unitLabel = document.createElement("span");
  unitLabel.className = "temperature-unit";
  unitLabel.textContent = " " + symbol;
  ui.temperature.firstElementChild.append(unitLabel);
}

// Format measurements such as humidity and wind speed with their units.
function measurement(value, suffix) {
  return Number.isFinite(value) ? localizedNumber(value) + suffix : "—";
}

// Show messages in the page and announce them to screen readers.
function setMessage(text = "", type = "") {
  ui.message.textContent = text;
  ui.message.className = type;
}

// Choose whether to show the weather, loading indicator, or empty state.
function renderDashboardVisibility() {
  ui.weather.hidden = !displayedWeather;
  ui.weather.setAttribute("aria-busy", String(busy));
  ui["weather-loading"].hidden = Boolean(displayedWeather) || !busy;
  ui["empty-weather"].hidden = Boolean(displayedWeather) || busy;
}

// Disable searching and city selection while a request is in progress.
function setBusy(active, label = "جست‌وجو") {
  busy = active;
  ui.submit.disabled = active;
  ui.submit.textContent = label;
  for (const button of document.querySelectorAll("#results button, #recent-list button")) {
    button.disabled = active;
  }
  renderDashboardVisibility();
}

// Encode query parameters and pass network or HTTP errors to the caller.
async function requestJson(endpoint, params) {
  const url = new URL(endpoint);
  url.search = new URLSearchParams(params).toString();
  const response = await fetch(url, { signal: AbortSignal.timeout(12000) });
  if (!response.ok) throw new Error("HTTP " + response.status);
  return await response.json();
}

// Treat a response without a results field as an empty search.
async function searchCities(query) {
  const response = await requestJson(searchEndpoint, { name: query, count: 5, language: "fa" });
  return Array.isArray(response.results) ? response.results.filter(isCity) : [];
}

// Check that fresh or cached data contains the fields needed for display.
function isForecast(data) {
  const days = data?.daily?.time;
  if (!Array.isArray(days) || days.length !== 7) return false;
  return currentFields.every(
    // Check that every current-weather field is present.
    field => Object.hasOwn(data?.current ?? {}, field)
  ) && days.every(
    // Check that each forecast date uses the expected format and can be parsed.
    date => typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date) &&
      Number.isFinite(Date.parse(date))
  ) && dailyFields.every(
    // Check that each forecast field supplies one value per day.
    field => Array.isArray(data.daily[field]) && data.daily[field].length === days.length
  );
}

// Fetch current conditions and a seven-day forecast in the city's local time.
async function fetchForecast(city) {
  const data = await requestJson(forecastEndpoint, {
    latitude: city.latitude,
    longitude: city.longitude,
    current: currentFields.join(","),
    daily: dailyFields.join(","),
    timezone: "auto",
    forecast_days: 7
  });
  if (!isForecast(data)) throw new Error("Incomplete forecast");
  return data;
}

// Create a city button that passes its coordinates directly to the forecast.
function cityButton(city, detailed) {
  const button = document.createElement("button");
  button.type = "button";
  button.disabled = busy;
  const details = locationLabel(city, detailed);
  if (detailed) {
    const name = document.createElement("strong");
    const location = document.createElement("small");
    name.dir = "auto";
    name.textContent = city.name;
    location.textContent = details;
    button.append(name, location);
  } else {
    button.textContent = city.name;
    button.title = details;
    button.setAttribute("aria-label", [city.name, details].filter(Boolean).join("، "));
  }
  // Use the selected city's coordinates without another search.
  button.addEventListener("click", () => { void selectCity(city, button); });
  return button;
}

// List multiple results so the user can choose a city.
function showResults(cities) {
  ui.results.replaceChildren();
  for (const city of cities) {
    const item = document.createElement("li");
    item.append(cityButton(city, true));
    ui.results.append(item);
  }
  ui.results.hidden = cities.length === 0;
}

// Show up to five recent cities, with the most recently viewed first.
function renderRecent() {
  ui["recent-list"].replaceChildren();
  for (const city of recentCities) {
    ui["recent-list"].append(cityButton(city, false));
  }
  ui.recent.hidden = recentCities.length === 0;
}

// Move a previously viewed city to the top of the history.
function rememberCity(city) {
  const otherCities = recentCities.filter(
    // Exclude the previous entry at these coordinates.
    previous => cityKey(previous) !== cityKey(city)
  );
  recentCities = [city, ...otherCities].slice(0, 5);
  writeStorage("recent", recentCities);
  renderRecent();
}

// Build daily cards from matching positions in the API's forecast arrays.
function renderDays(daily) {
  const cards = document.createDocumentFragment();
  for (const [index, date] of daily.time.entries()) {
    const card = ui["day-template"].content.cloneNode(true);
    const { label, icon } = conditionFor(daily.weather_code[index]);
    card.querySelector(".weekday").textContent = index === 0
      ? "امروز" : weekdayFormat.format(new Date(date + "T00:00:00Z"));
    card.querySelector(".day-icon").dataset.icon = icon;
    card.querySelector(".day-condition").textContent = label;
    setValue(card.querySelector(".maximum"), temperature(daily.temperature_2m_max[index]));
    setValue(card.querySelector(".minimum"), temperature(daily.temperature_2m_min[index]));
    setValue(card.querySelector(".rain"), measurement(daily.precipitation_probability_max[index], "٪"));
    cards.append(card);
  }
  ui.days.replaceChildren(cards);
}

// Show the age of cached data and mark it as stale when a network request fails.
function renderDataStatus({ state, ageLabel }) {
  const cacheNote = ui["cache-note"];
  cacheNote.dataset.state = state;
  cacheNote.classList.toggle("stale", state === "stale");
  cacheNote.textContent = state === "stale"
    ? "دادهٔ قدیمی، دریافت‌شده " + ageLabel + "، چون دریافت دادهٔ تازه ممکن نشد."
    : state === "cached" ? "از حافظهٔ موقت، دریافت‌شده " + ageLabel : "";
}

// Render the selected city's weather using the current temperature unit.
function renderWeather() {
  if (!displayedWeather) return;
  const { city, data } = displayedWeather;
  const current = data.current;
  const night = current.is_day === 0;
  const { label, icon } = conditionFor(current.weather_code, night);
  ui.city.textContent = city.name;
  ui.city.dir = "auto";
  ui.location.textContent = locationLabel(city);
  ui.condition.textContent = label;
  ui["current-icon"].dataset.icon = icon;
  ui.current.classList.toggle("night", night);
  setCurrentTemperature(current.temperature_2m);
  setValue(ui.apparent, temperature(current.apparent_temperature));
  setValue(ui.humidity, measurement(current.relative_humidity_2m, "٪"));
  setValue(ui.wind, measurement(current.wind_speed_10m, " km/h"));
  renderDataStatus(displayedWeather);
  renderDays(data.daily);
  renderDashboardVisibility();
}

// Retrieve a valid cache entry even when it is old enough to need a refresh.
function readCachedForecast(key) {
  const cached = readStorage(key);
  const age = Date.now() - cached?.receivedAt;
  if (!Number.isFinite(cached?.receivedAt) || age < 0 || !isForecast(cached.data)) return null;
  return { data: cached.data, age };
}

// Use cached forecasts for 30 minutes and fall back to older data if a refresh fails.
async function loadCityForecast(city) {
  const key = "weather:" + cityKey(city);
  const cached = readCachedForecast(key);
  const ageLabel = cached ? integer.format(Math.floor(cached.age / 60000)) + " دقیقه پیش" : "";
  if (cached && cached.age < cacheLifetime) {
    return { data: cached.data, state: "cached", ageLabel };
  }
  try {
    const data = await fetchForecast(city);
    writeStorage(key, { receivedAt: Date.now(), data });
    return { data, state: "live" };
  } catch (error) {
    if (!cached) throw error;
    return { data: cached.data, state: "stale", ageLabel };
  }
}

// Store the new forecast in memory and render the dashboard.
function displayForecast(city, forecast) {
  displayedWeather = { city, ...forecast };
  renderWeather();
}

// Keep the previous weather visible until the requested forecast is ready.
async function showCityWeather(city) {
  setBusy(true, "در حال دریافت…");
  setMessage("در حال دریافت وضعیت هوا…");
  try {
    const forecast = await loadCityForecast(city);
    displayForecast(city, forecast);
    showResults([]);
    rememberCity(city);
    setMessage();
    return true;
  } catch {
    setMessage("دریافت وضعیت هوا ممکن نشد. دوباره تلاش کنید.", "error");
    return false;
  }
}

// Move keyboard focus to the city heading on success or back to the button on failure.
async function selectCity(city, button) {
  if (busy) return;
  const wasFocused = document.activeElement === button;
  const success = await showCityWeather(city);
  setBusy(false);
  if (wasFocused && [button, document.body].includes(document.activeElement)) {
    if (success) ui.city.focus({ preventScroll: true });
    else button.focus({ preventScroll: true });
  }
}

// Check whether the search may move focus without interrupting the user.
function canMoveSearchFocus(query) {
  return ui.query.value.trim() === query &&
    [document.body, ui.query, ui.submit].includes(document.activeElement);
}

// Handle form submission without reloading the page.
async function handleSearch(event) {
  event.preventDefault();
  if (busy) return;
  const query = ui.query.value.trim();
  if (!query) {
    setMessage("نام یک شهر را وارد کنید.", "error");
    ui.query.setAttribute("aria-invalid", "true");
    ui.query.focus();
    return;
  }

  showResults([]);
  setBusy(true, "در حال جست‌وجو…");
  setMessage("در حال جست‌وجوی شهر…");
  let nextFocus = ui.query;
  try {
    const cities = await searchCities(query);
    if (cities.length === 0) {
      setMessage("شهری با این نام پیدا نشد.", "error");
    } else if (cities.length === 1) {
      if (await showCityWeather(cities[0])) nextFocus = ui.city;
    } else {
      setMessage("شهر مورد نظر را از فهرست انتخاب کنید.");
      showResults(cities);
      nextFocus = ui.results.querySelector("button");
    }
  } catch {
    setMessage("جست‌وجوی شهر انجام نشد. دوباره تلاش کنید.", "error");
  } finally {
    setBusy(false);
    if (canMoveSearchFocus(query)) nextFocus.focus();
  }
}

// Show the current unit on the button and describe the switch in its accessible label.
function renderUnit() {
  setValue(ui.unit, "°" + unit);
  ui.unit.setAttribute("aria-label", unit === "C" ? "نمایش دما به فارنهایت" : "نمایش دما به سلسیوس");
}

// Save the unit preference and update the display without a network request.
function toggleUnit() {
  unit = unit === "C" ? "F" : "C";
  writeStorage("unit", unit);
  renderUnit();
  renderWeather();
}

ui.search.addEventListener("submit", handleSearch);
// Clear the empty-search error when the user edits the input.
ui.query.addEventListener("input", () => {
  if (!ui.query.hasAttribute("aria-invalid")) return;
  ui.query.removeAttribute("aria-invalid");
  setMessage();
});
ui.unit.addEventListener("click", toggleUnit);
renderUnit();
renderRecent();
renderDashboardVisibility();
