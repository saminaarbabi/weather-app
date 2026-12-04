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
const initialCity = {
  name: "تبریز", latitude: 38.08, longitude: 46.2919,
  admin1: "آذربایجان شرقی", country: "ایران"
};
const featuredCities = [
  { name: "تهران", latitude: 35.69439, longitude: 51.42151, admin1: "استان تهران", country: "ایران" },
  initialCity,
  { name: "مشهد", latitude: 36.297, longitude: 59.6062, admin1: "خراسان رضوی", country: "ایران" },
  { name: "شیراز", latitude: 29.61031, longitude: 52.53113, admin1: "فارس", country: "ایران" }
];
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
const dayFormat = new Intl.DateTimeFormat("fa-IR", { month: "long", day: "numeric", timeZone: "UTC" });
const fullDateFormat = new Intl.DateTimeFormat("fa-IR", { dateStyle: "long", timeZone: "UTC" });
const ui = {};
for (const element of document.querySelectorAll("[id]")) {
  ui[element.id] = element;
}

let busy = false;
let initializing = true;
let displayedWeather = null;
let retryCity = null;
const initialRequest = new AbortController();
let unit = readStorage("unit") === "F" ? "F" : "C";
const savedCities = readStorage("recent");
let recentCities = Array.isArray(savedCities) ? savedCities.filter(isCity).slice(0, 5) : [];

// دادهٔ نامعتبر یا غیرفعال بودن حافظه، کار صفحه را متوقف نمی‌کند.
function readStorage(key) {
  try {
    return JSON.parse(localStorage.getItem(prefix + key));
  } catch {
    return null;
  }
}

// اگر ذخیره‌سازی در دسترس نبود، نمایش داده همچنان ادامه دارد.
function writeStorage(key, value) {
  try {
    localStorage.setItem(prefix + key, JSON.stringify(value));
  } catch {
    // مرورگر ممکن است دسترسی به حافظه را مسدود کند.
  }
}

// فقط شهر دارای نام و مختصات قابل استفاده را می‌پذیریم.
function isCity(city) {
  return typeof city?.name === "string" && city.name.trim() !== "" &&
    Number.isFinite(city.latitude) && Math.abs(city.latitude) <= 90 &&
    Number.isFinite(city.longitude) && Math.abs(city.longitude) <= 180;
}

// کلید یکسان برای نام‌های فارسی و انگلیسی یک مختصات می‌سازد.
function cityKey(city) {
  return city.latitude + "," + city.longitude;
}

// استان و کشور را برای تشخیص شهرهای هم‌نام کنار هم نشان می‌دهد.
function locationLabel(city) {
  return [city.admin1, city.country]
    .filter(part => typeof part === "string" && part.trim() !== "")
    .join("، ");
}

// توضیح و نماد هر کد از یک جدول مشترک خوانده می‌شود.
function conditionFor(code, night = false) {
  const [, label, dayIcon, nightIcon] = weatherGroups.find(([codes]) => codes.includes(code)) ??
    [[], "نامشخص", "unknown"];
  return { label, icon: night && nightIcon ? nightIcon : dayIcon };
}

// ارقام را فارسی می‌کند و دقت مقدار دریافتی را حفظ می‌کند.
function localizedNumber(value) {
  return String(value).replace(/[0-9]/g, digit => "۰۱۲۳۴۵۶۷۸۹"[digit])
    .replace(".", "٫").replace("-", "−");
}

// تبدیل فارنهایت فقط برای نمایش است و تا دو رقم اعشار قالب‌بندی می‌شود.
function temperature(value) {
  if (!Number.isFinite(value)) return "—";
  const formatted = unit === "F"
    ? (value * 9 / 5 + 32).toFixed(2).replace(/\.?0+$/, "")
    : value;
  return localizedNumber(formatted) + " °" + unit;
}

// متن عدد و یکا را از جهت نوشتار فارسی جدا می‌کند.
function setValue(element, text) {
  const value = document.createElement("bdi");
  value.dir = "ltr";
  value.textContent = text;
  element.replaceChildren(value);
}

// اندازهٔ عدد اصلی و یکای دما در کارت هوای فعلی جداگانه تنظیم می‌شود.
function setCurrentTemperature(value) {
  const [degrees, symbol] = temperature(value).split(" ");
  setValue(ui.temperature, degrees);
  if (!symbol) return;
  const unitLabel = document.createElement("span");
  unitLabel.className = "temperature-unit";
  unitLabel.textContent = " " + symbol;
  ui.temperature.firstElementChild.append(unitLabel);
}

// برای اندازه‌گیری‌های غیر دمایی مقدار و یکا را کنار هم می‌گذارد.
function measurement(value, suffix) {
  return Number.isFinite(value) ? localizedNumber(value) + suffix : "—";
}

// پیام‌ها در همان صفحه دیده و توسط صفحه‌خوان خوانده می‌شوند.
function setMessage(text = "", type = "") {
  ui.message.textContent = text;
  ui.message.className = type;
}

// هنگام پر شدن داشبورد فقط کارت‌های هوا دیده می‌شوند.
function renderDashboardVisibility() {
  const waiting = busy || initializing;
  ui.weather.hidden = !displayedWeather;
  ui.weather.setAttribute("aria-busy", String(busy));
  ui["weather-loading"].hidden = Boolean(displayedWeather) || !waiting;
  ui["empty-weather"].hidden = Boolean(displayedWeather) || waiting;
  ui["retry-forecast"].hidden = !retryCity;
}

// در طول هر درخواست، جست‌وجو و انتخاب شهر موقتاً غیرفعال می‌شوند.
function setBusy(active, label = "جست‌وجو") {
  busy = active;
  ui.submit.disabled = active;
  ui.submit.textContent = label;
  for (const button of document.querySelectorAll("#results button, #recent-list button, #featured-list button")) {
    button.disabled = active;
  }
  renderDashboardVisibility();
}

// پارامترها را کدگذاری می‌کند و خطای شبکه یا HTTP را به فراخواننده می‌سپارد.
async function requestJson(endpoint, params, cancellation) {
  const url = new URL(endpoint, document.baseURI);
  if (params) url.search = new URLSearchParams(params).toString();
  const request = new AbortController();
  const abort = () => request.abort();
  const timeout = setTimeout(abort, 12000);
  if (cancellation?.aborted) abort();
  cancellation?.addEventListener("abort", abort, { once: true });

  try {
    const response = await fetch(url, { signal: request.signal });
    if (!response.ok) throw new Error("HTTP " + response.status);
    return await response.json();
  } finally {
    clearTimeout(timeout);
    cancellation?.removeEventListener("abort", abort);
  }
}

// نبودن results همان جست‌وجوی بدون نتیجه است.
async function searchCities(query) {
  const response = await requestJson(searchEndpoint, { name: query, count: 5, language: "fa" });
  return Array.isArray(response.results) ? response.results.filter(isCity) : [];
}

// بررسی می‌کند که دادهٔ تازه یا ذخیره‌شده همهٔ بخش‌های قابل نمایش را دارد.
function isForecast(data) {
  const days = data?.daily?.time;
  return currentFields.every(field => Object.hasOwn(data?.current ?? {}, field)) &&
    Array.isArray(days) && days.length === 7 &&
    days.every(date => typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date) &&
      Number.isFinite(Date.parse(date))) &&
    dailyFields.every(field => Array.isArray(data.daily[field]) && data.daily[field].length === days.length);
}

// برای مختصات شهر، هوای فعلی و هفت روز را با زمان محلی شهر می‌گیرد.
async function fetchForecast(city, signal) {
  const data = await requestJson(forecastEndpoint, {
    latitude: city.latitude,
    longitude: city.longitude,
    current: currentFields.join(","),
    daily: dailyFields.join(","),
    timezone: "auto",
    forecast_days: 7
  }, signal);
  if (!isForecast(data)) throw new Error("Incomplete forecast");
  return data;
}

// دکمهٔ هر شهر مختصات همان نتیجه را مستقیماً به بخش هوا می‌دهد.
function cityButton(city, detailed) {
  const button = document.createElement("button");
  button.type = "button";
  button.disabled = busy;
  const details = locationLabel(city);
  if (detailed) {
    const name = document.createElement("strong");
    const location = document.createElement("small");
    name.dir = "auto";
    name.textContent = city.name;
    location.textContent = details || "استان و کشور نامشخص";
    button.append(name, location);
  } else {
    button.textContent = city.name;
    button.title = details;
    button.setAttribute("aria-label", [city.name, details].filter(Boolean).join("، "));
  }
  // شهر انتخاب‌شده به جست‌وجوی دوباره نیاز ندارد.
  button.addEventListener("click", () => { void selectCity(city, button); });
  return button;
}

// نتیجه‌های چندگانه را به صورت فهرست قابل انتخاب می‌سازد.
function showResults(cities) {
  ui.results.replaceChildren();
  for (const city of cities) {
    const item = document.createElement("li");
    item.append(cityButton(city, true));
    ui.results.append(item);
  }
  ui.results.hidden = cities.length === 0;
}

// پنج شهر آخر را به همان ترتیب آخرین مشاهده نمایش می‌دهد.
function renderRecent() {
  ui["recent-list"].replaceChildren();
  for (const city of recentCities) {
    ui["recent-list"].append(cityButton(city, false));
  }
  ui.recent.hidden = recentCities.length === 0;
  ui.featured.hidden = recentCities.length > 0;
}

// پیشنهادهای ثابت به جست‌وجوی مجدد مختصات نیاز ندارند.
function renderFeatured() {
  for (const city of featuredCities) {
    ui["featured-list"].append(cityButton(city, false));
  }
}

// تکرار یک شهر فقط جای آن را به ابتدای تاریخچه منتقل می‌کند.
function rememberCity(city) {
  recentCities = [city, ...recentCities.filter(previous => cityKey(previous) !== cityKey(city))].slice(0, 5);
  writeStorage("recent", recentCities);
  renderRecent();
}

// تاریخ API روز محلی شهر است و برای قالب‌بندی به نیمه‌شب UTC نگاشت می‌شود.
function forecastDate(date) {
  return new Date(date + "T00:00:00Z");
}

// تاریخ جاری شهر را برای برچسب امروز به شکل تاریخ API برمی‌گرداند.
function todayIn(timezone) {
  try {
    return new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: timezone }).format();
  } catch {
    return "";
  }
}

// کارت‌های روزانه را از خانه‌های هم‌شمارهٔ آرایه‌های API می‌سازد.
function renderDays({ daily, timezone }, state) {
  const cards = document.createDocumentFragment();
  const today = state === "sample" ? "" : todayIn(timezone);
  for (const [index, date] of daily.time.entries()) {
    const card = ui["day-template"].content.cloneNode(true);
    const formattedDate = forecastDate(date);
    const dateLabel = card.querySelector(".day-date");
    const { label, icon } = conditionFor(daily.weather_code[index]);
    card.querySelector(".weekday").textContent = index === 0 && date === today
      ? "امروز" : weekdayFormat.format(formattedDate);
    dateLabel.dateTime = date;
    dateLabel.textContent = dayFormat.format(formattedDate);
    card.querySelector(".day-icon").dataset.icon = icon;
    card.querySelector(".day-condition").textContent = label;
    setValue(card.querySelector(".maximum"), temperature(daily.temperature_2m_max[index]));
    setValue(card.querySelector(".minimum"), temperature(daily.temperature_2m_min[index]));
    setValue(card.querySelector(".rain"), measurement(daily.precipitation_probability_max[index], "٪"));
    cards.append(card);
  }
  ui.days.replaceChildren(cards);
}

// ساعت مشاهده را همراه با تاریخ کامل در عنوان عنصر نمایش می‌دهد.
function renderObservationTime(observation, state) {
  const element = ui["observation-time"];
  const parts = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::\d{2})?$/.exec(observation ?? "");
  const date = parts && forecastDate(parts[1]);
  element.hidden = !date || Number.isNaN(date.getTime());
  if (element.hidden) return;
  element.dateTime = observation;
  element.title = fullDateFormat.format(date);
  element.textContent = (state === "sample" ? "ساعت " : "به‌روزرسانی ") + localizedNumber(parts[2]);
}

// منبع و زمان دادهٔ نمونه یا دادهٔ ذخیره‌شده را در کنار داشبورد نشان می‌دهد.
function renderDataStatus({ data, state, ageLabel }) {
  const badge = ui["dashboard-status"];
  const cacheNote = ui["cache-note"];
  badge.dataset.state = state;
  cacheNote.classList.toggle("stale", state === "stale");
  badge.hidden = state !== "sample" && state !== "stale";
  badge.textContent = state === "sample"
    ? "دادهٔ نمونه · " + fullDateFormat.format(forecastDate(data.daily.time[0]))
    : state === "stale" ? "دادهٔ قدیمی" : "";
  cacheNote.textContent = state === "stale"
    ? "دریافت دادهٔ تازه ممکن نشد. این پیش‌بینی " + ageLabel + " دریافت شده است."
    : state === "cached" ? "از حافظهٔ موقت، دریافت‌شده " + ageLabel : "";
}

// همان دادهٔ دریافتی را با یکای انتخاب‌شده دوباره نمایش می‌دهد.
function renderWeather() {
  if (!displayedWeather) return;
  const { city, data, state } = displayedWeather;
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
  renderObservationTime(current.time, state);
  renderDataStatus(displayedWeather);
  renderDays(data, state);
  renderDashboardVisibility();
}

// نسخه‌های ذخیره‌شدهٔ معتبر، حتی در صورت قدیمی بودن، قابل بازیابی هستند.
function readCachedForecast(key) {
  const cached = readStorage(key);
  const age = Date.now() - cached?.receivedAt;
  if (!Number.isFinite(cached?.receivedAt) || age < 0 || !isForecast(cached.data)) return null;
  return { data: cached.data, age };
}

// حافظهٔ معتبر تا نیم ساعت بدون شبکه خوانده می‌شود و هنگام خطا نقش پشتیبان دارد.
async function loadCityForecast(city, signal) {
  const key = "weather:" + cityKey(city);
  const cached = readCachedForecast(key);
  const ageLabel = cached ? integer.format(Math.floor(cached.age / 60000)) + " دقیقه پیش" : "";
  if (cached && cached.age < cacheLifetime) {
    return { data: cached.data, state: "cached", ageLabel };
  }
  try {
    const data = await fetchForecast(city, signal);
    if (!signal?.aborted) writeStorage(key, { receivedAt: Date.now(), data });
    return { data, state: "live" };
  } catch (error) {
    if (!cached || signal?.aborted) throw error;
    return { data: cached.data, state: "stale", ageLabel };
  }
}

// ثبت دادهٔ جدید و بازچینی داشبورد در یک مرحله انجام می‌شود.
function displayForecast(city, forecast) {
  displayedWeather = { city, ...forecast };
  renderWeather();
}

// اگر دادهٔ آغازین در دسترس نبود، فایل نمونه با برچسب جداگانه نمایش داده می‌شود.
async function showInitialSample() {
  try {
    const data = await requestJson("data/forecast.json", null, initialRequest.signal);
    if (!initialRequest.signal.aborted && !displayedWeather && isForecast(data)) {
      displayForecast(initialCity, { data, state: "sample" });
    }
  } catch {
    // اگر فایل نمونه هم در دسترس نبود، داشبورد امکان تلاش دوباره را می‌دهد.
  }
}

// داشبورد آغازین تبریز را بدون ثبت آن در تاریخچه آماده می‌کند.
async function initializeWeather() {
  try {
    const forecast = await loadCityForecast(initialCity, initialRequest.signal);
    if (!initialRequest.signal.aborted) displayForecast(initialCity, forecast);
  } catch {
    if (!initialRequest.signal.aborted) await showInitialSample();
    if (!initialRequest.signal.aborted && !displayedWeather) retryCity = initialCity;
  } finally {
    initializing = false;
    renderDashboardVisibility();
  }
}

// انتخاب یا جست‌وجوی کاربر از به‌روزرسانی آغازین اولویت بالاتری دارد.
function startUserRequest() {
  initialRequest.abort();
  initializing = false;
  retryCity = null;
}

// هنگام درخواست جدید دادهٔ قابل مشاهده باقی می‌ماند تا دریافت موفق تمام شود.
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
    retryCity = city;
    setMessage("دریافت وضعیت هوا ممکن نشد. دوباره تلاش کنید.", "error");
    return false;
  }
}

// پس از انتخاب، تمرکز صفحه‌کلید به عنوان شهر یا دکمهٔ همان نتیجه می‌رسد.
async function selectCity(city, button) {
  if (busy) return;
  const wasFocused = document.activeElement === button;
  startUserRequest();
  const success = await showCityWeather(city);
  setBusy(false);
  if (wasFocused && [button, document.body].includes(document.activeElement)) {
    if (success) ui.city.focus({ preventScroll: true });
    else button.focus({ preventScroll: true });
  }
}

// اگر کاربر هنگام انتظار جای تمرکز را تغییر داد، آن را جابه‌جا نمی‌کنیم.
function canMoveSearchFocus(query) {
  return ui.query.value.trim() === query &&
    [document.body, ui.query, ui.submit].includes(document.activeElement);
}

// ارسال فرم را بدون بازخوانی صفحه انجام می‌دهد.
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

  startUserRequest();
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

// یکای جاری را روی دکمه و عمل بعدی را در برچسب آن می‌گذارد.
function renderUnit() {
  setValue(ui.unit, "°" + unit);
  ui.unit.setAttribute("aria-label", unit === "C" ? "نمایش دما به فارنهایت" : "نمایش دما به سلسیوس");
}

// انتخاب کاربر را ذخیره می‌کند و بدون درخواست شبکه نمایش را تازه می‌کند.
function toggleUnit() {
  unit = unit === "C" ? "F" : "C";
  writeStorage("unit", unit);
  renderUnit();
  renderWeather();
}

ui.search.addEventListener("submit", handleSearch);
ui.query.addEventListener("input", () => {
  if (!ui.query.hasAttribute("aria-invalid")) return;
  ui.query.removeAttribute("aria-invalid");
  setMessage();
});
ui.unit.addEventListener("click", toggleUnit);
ui["retry-forecast"].addEventListener("click", () => {
  if (retryCity) void selectCity(retryCity, ui["retry-forecast"]);
});
renderUnit();
renderFeatured();
renderRecent();
renderDashboardVisibility();
void initializeWeather();
