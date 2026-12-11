'use strict';
/* SkyCast – everything lives in one IIFE so nothing leaks onto window. */
(() => {
  const $ = s => document.querySelector(s);
  const $$ = s => [...document.querySelectorAll(s)];
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  // Anything from an API goes through esc() before innerHTML, so a odd city name can't inject markup.
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => '&#' + c.charCodeAt() + ';');
  const clamp = (n, a = 0, b = 100) => Math.min(b, Math.max(a, n));

  /* ---------- Storage: wrapped because localStorage can throw (private mode, quota) ---------- */
  const store = {
    get(k, d) { try { return JSON.parse(localStorage.getItem('skycast.' + k)) ?? d; } catch { return d; } },
    set(k, v) { try { localStorage.setItem('skycast.' + k, JSON.stringify(v)); } catch { /* ignore */ } }
  };
  const S = {
    unit: store.get('unit', 'C'),
    theme: store.get('theme', matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'),
    fx: store.get('fx', true),
    favs: store.get('favs', []),
    place: null, data: null, aqi: null
  };

  /* ---------- API layer: no DOM code in here ---------- */
  const API = {
    async get(url, signal) {
      const r = await fetch(url, { signal });
      if (!r.ok) throw new Error(`Weather service error (${r.status}). Please try again.`);
      return r.json();
    },
    async geocode(q, signal) {
      const d = await API.get(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=6&language=en`, signal);
      return d.results || [];
    },
    forecast: (la, lo) => API.get('https://api.open-meteo.com/v1/forecast?latitude=' + la + '&longitude=' + lo +
      '&current=temperature_2m,relative_humidity_2m,apparent_temperature,is_day,weather_code,cloud_cover,pressure_msl,wind_speed_10m,wind_direction_10m' +
      '&hourly=temperature_2m,precipitation_probability,weather_code,visibility,dew_point_2m,uv_index' +
      '&daily=weather_code,temperature_2m_max,temperature_2m_min,sunrise,sunset,uv_index_max,precipitation_probability_max' +
      '&timezone=auto&forecast_days=7&wind_speed_unit=kmh'),
    air: (la, lo) => API.get(`https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${la}&longitude=${lo}&current=us_aqi,pm2_5`),
    // One request for many cities: Open-Meteo accepts comma-separated coordinates and returns an array.
    async minis(ps) {
      const d = await API.get(`https://api.open-meteo.com/v1/forecast?latitude=${ps.map(p => p.lat)}&longitude=${ps.map(p => p.lon)}&current=temperature_2m,weather_code,is_day&timezone=auto`);
      return Array.isArray(d) ? d : [d];
    }
  };

  /* ---------- Weather code mapping (WMO) ---------- */
  const WMO = {
    0: ['Clear sky', '☀️', '🌙'], 1: ['Mainly clear', '🌤️', '🌙'], 2: ['Partly cloudy', '⛅', '☁️'], 3: ['Overcast', '☁️'],
    45: ['Fog', '🌫️'], 48: ['Freezing fog', '🌫️'], 51: ['Light drizzle', '🌦️'], 53: ['Drizzle', '🌦️'], 55: ['Heavy drizzle', '🌧️'],
    56: ['Freezing drizzle', '🌧️'], 57: ['Freezing drizzle', '🌧️'], 61: ['Light rain', '🌦️'], 63: ['Rain', '🌧️'], 65: ['Heavy rain', '🌧️'],
    66: ['Freezing rain', '🌧️'], 67: ['Freezing rain', '🌧️'], 71: ['Light snow', '🌨️'], 73: ['Snow', '🌨️'], 75: ['Heavy snow', '❄️'],
    77: ['Snow grains', '🌨️'], 80: ['Rain showers', '🌦️'], 81: ['Heavy showers', '🌧️'], 82: ['Violent showers', '⛈️'],
    85: ['Snow showers', '🌨️'], 86: ['Heavy snow showers', '❄️'], 95: ['Thunderstorm', '⛈️'], 96: ['Thunderstorm, hail', '⛈️'], 99: ['Severe thunderstorm, hail', '⛈️']
  };
  const wx = (code, day = 1) => { const [desc, i, n] = WMO[code] || ['Unknown', '🌡️']; return { desc, icon: day ? i : (n || i) }; };
  const kind = (c, day) => c >= 95 ? 'storm' : (c >= 71 && c <= 77) || c === 85 || c === 86 ? 'snow'
    : (c >= 51 && c <= 67) || (c >= 80 && c <= 82) ? 'rain' : c === 45 || c === 48 ? 'fog' : c === 3 ? 'cloudy' : day ? 'clear-day' : 'clear-night';

  /* ---------- Formatting helpers ---------- */
  // Open-Meteo returns *local* ISO strings. Appending 'Z' and formatting in UTC prints them untouched,
  // avoiding the browser shifting them into the viewer's timezone.
  const fmt = (iso, o) => new Date(iso + 'Z').toLocaleString([], { ...o, timeZone: 'UTC' });
  const time = iso => fmt(iso, { hour: 'numeric', minute: '2-digit' });
  const conv = c => S.unit === 'F' ? c * 9 / 5 + 32 : c;
  const T = c => Math.round(conv(c)) + '°';
  const DIRS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
  const flag = cc => cc ? [...cc.toUpperCase()].map(ch => String.fromCodePoint(127397 + ch.charCodeAt())).join('') : '';
  const aqiInfo = v => v <= 50 ? ['Good', '#22c55e'] : v <= 100 ? ['Moderate', '#eab308'] : v <= 150 ? ['Unhealthy for sensitive groups', '#f97316']
    : v <= 200 ? ['Unhealthy', '#ef4444'] : v <= 300 ? ['Very unhealthy', '#a855f7'] : ['Hazardous', '#9f1239'];
  const uvInfo = v => v < 3 ? 'Low' : v < 6 ? 'Moderate' : v < 8 ? 'High' : v < 11 ? 'Very high' : 'Extreme';
  const hourIdx = () => Math.max(0, S.data.hourly.time.findIndex(t => t >= S.data.current.time.slice(0, 13)));

  /* ---------- UI helpers ---------- */
  let toastTimer;
  function toast(msg) {
    const t = $('#toast'); t.textContent = msg; t.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 6000);
  }
  const debounce = (fn, ms) => { let id; return (...a) => { clearTimeout(id); id = setTimeout(() => fn(...a), ms); }; };

  // Counts the big number up/down instead of snapping; the previous value is kept on the element.
  function tween(el, to) {
    const from = parseFloat(el.dataset.v);
    el.dataset.v = to;
    if (reduce || isNaN(from)) { el.textContent = Math.round(to); return; }
    const t0 = performance.now();
    const step = now => {
      const k = clamp((now - t0) / 600, 0, 1), e = 1 - Math.pow(1 - k, 3);
      el.textContent = Math.round(from + (to - from) * e);
      if (k < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  /* ---------- Rain / snow canvas ---------- */
  const fx = (() => {
    const cv = $('#fx'), g = cv.getContext('2d');
    let mode = null, ps = [], raf = 0, W = 0, H = 0;
    const size = () => { W = cv.width = innerWidth; H = cv.height = innerHeight; };
    const spawn = () => {
      ps = Array.from({ length: mode === 'snow' ? 90 : 130 }, () => ({
        x: Math.random() * W, y: Math.random() * H, d: Math.random() * 6, r: Math.random() * 2 + 1,
        v: mode === 'snow' ? .6 + Math.random() * 1.2 : 9 + Math.random() * 7
      }));
    };
    function tick() {
      g.clearRect(0, 0, W, H);
      g.strokeStyle = 'rgba(190,215,255,.55)'; g.fillStyle = 'rgba(255,255,255,.85)';
      for (const p of ps) {
        if (mode === 'snow') { p.d += .01; p.x += Math.sin(p.d) * .6; p.y += p.v; g.beginPath(); g.arc(p.x, p.y, p.r, 0, 6.3); g.fill(); }
        else { p.y += p.v; p.x -= 1.5; g.beginPath(); g.moveTo(p.x, p.y); g.lineTo(p.x + 1.5, p.y - p.v * 1.4); g.stroke(); }
        if (p.y > H) { p.y = -10; p.x = Math.random() * W; }
        if (p.x < 0) p.x = W;
      }
      raf = requestAnimationFrame(tick);
    }
    return {
      set(k) {
        cancelAnimationFrame(raf); g.clearRect(0, 0, W, H);
        mode = k === 'rain' || k === 'storm' ? 'rain' : k === 'snow' ? 'snow' : null;
        if (!mode || reduce || !S.fx) return;
        size(); spawn(); tick();
      },
      resize() { if (mode && !reduce && S.fx) { size(); spawn(); } }
    };
  })();

  /* ---------- Rendering: each function paints one section from S ---------- */
  const card = (ico, label, val, sub, pct) =>
    `<article class="glass stat"><span class="si" aria-hidden="true">${ico}</span><p class="lbl">${label}</p><p class="val">${val}</p><p class="sub">${sub}</p><i class="bar"><b style="width:${clamp(pct)}%"></b></i></article>`;

  function renderHero() {
    const { current: c, daily: d } = S.data, p = S.place, w = wx(c.weather_code, c.is_day);
    const k = kind(c.weather_code, c.is_day);
    document.documentElement.dataset.weather = k; fx.set(k);
    $('#city').textContent = p.name + (p.country ? ', ' + p.country : '');
    tween($('#temp'), conv(c.temperature_2m));
    $('#unit').textContent = '°' + S.unit;
    $('#desc').textContent = w.desc;
    $('#icon').textContent = w.icon; $('#icon').setAttribute('aria-label', w.desc);
    $('#feels').textContent = T(c.apparent_temperature);
    $('#hi').textContent = T(d.temperature_2m_max[0]); $('#lo').textContent = T(d.temperature_2m_min[0]);
    $('#rise').textContent = time(d.sunrise[0]); $('#set').textContent = time(d.sunset[0]);
    $('#upd').textContent = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    document.title = `${T(c.temperature_2m)} ${p.name} · SkyCast`;
    const f = S.favs.some(x => x.id === p.id);
    const b = $('#fav'); b.textContent = f ? '★ Saved' : '☆ Save city'; b.setAttribute('aria-pressed', f);
    tickClock();
  }

  function renderStats() {
    const { current: c, hourly: h } = S.data, i = hourIdx();
    const vis = (h.visibility[i] ?? 0) / 1000, uv = h.uv_index[i] ?? 0, dew = h.dew_point_2m[i];
    $('#stats').innerHTML =
      card('💧', 'Humidity', `${c.relative_humidity_2m}<small>%</small>`, c.relative_humidity_2m > 70 ? 'Humid' : c.relative_humidity_2m < 30 ? 'Dry' : 'Comfortable', c.relative_humidity_2m) +
      card('🌬️', 'Wind speed', `${Math.round(c.wind_speed_10m)}<small> km/h</small>`, c.wind_speed_10m < 12 ? 'Light breeze' : c.wind_speed_10m < 39 ? 'Moderate' : 'Strong', c.wind_speed_10m * 1.5) +
      card('🧭', 'Wind direction', `${DIRS[Math.round(c.wind_direction_10m / 22.5) % 16]}<small> ${Math.round(c.wind_direction_10m)}°</small>`, 'Blowing from', c.wind_direction_10m / 3.6) +
      card('⏲️', 'Pressure', `${Math.round(c.pressure_msl)}<small> hPa</small>`, c.pressure_msl < 1009 ? 'Low' : c.pressure_msl > 1022 ? 'High' : 'Normal', (c.pressure_msl - 980) / .6) +
      card('👁️', 'Visibility', `${vis.toFixed(1)}<small> km</small>`, vis < 1 ? 'Very poor' : vis < 5 ? 'Reduced' : 'Clear', vis * 5) +
      card('🔆', 'UV index', uv.toFixed(1), uvInfo(uv), uv * 9) +
      card('☁️', 'Cloud cover', `${c.cloud_cover}<small>%</small>`, c.cloud_cover < 25 ? 'Mostly clear' : c.cloud_cover < 75 ? 'Partly cloudy' : 'Overcast', c.cloud_cover) +
      card('🌡️', 'Dew point', T(dew) + `<small>${S.unit}</small>`, dew > 21 ? 'Muggy' : dew > 10 ? 'Comfortable' : 'Dry', (dew + 10) * 2.5);
  }

  function renderHourly() {
    const { hourly: h, daily: d } = S.data, i = hourIdx();
    $('#hourly').innerHTML = h.time.slice(i, i + 24).map((t, k) => {
      const j = i + k, di = Math.floor(j / 24);                       // hourly array starts at 00:00 of day 0
      const day = t >= d.sunrise[di] && t < d.sunset[di], w = wx(h.weather_code[j], day);
      return `<div class="h"><small>${k ? fmt(t, { hour: 'numeric' }) : 'Now'}</small><div class="i" title="${w.desc}">${w.icon}</div><div class="t">${T(h.temperature_2m[j])}</div><small>💧${h.precipitation_probability[j] ?? 0}%</small></div>`;
    }).join('');
    $('#hourly').scrollLeft = 0;
  }

  function renderDaily() {
    const d = S.data.daily, lo = Math.min(...d.temperature_2m_min), hi = Math.max(...d.temperature_2m_max), span = hi - lo || 1;
    $('#daily').innerHTML = d.time.map((t, k) => {
      const w = wx(d.weather_code[k]), l = (d.temperature_2m_min[k] - lo) / span * 100, r = (d.temperature_2m_max[k] - lo) / span * 100;
      return `<div class="row"><span class="dn">${k ? fmt(t + 'T00:00', { weekday: 'short' }) : 'Today'}<small>${fmt(t + 'T00:00', { month: 'short', day: 'numeric' })}</small></span><span class="di">${w.icon}</span><span class="dd">${w.desc}</span><span class="dp">💧${d.precipitation_probability_max[k] ?? 0}%</span><span class="rng"><em>${T(d.temperature_2m_min[k])}</em><i><b style="left:${l}%;width:${Math.max(r - l, 6)}%"></b></i><em>${T(d.temperature_2m_max[k])}</em></span></div>`;
    }).join('');
  }

  function renderInsights() {
    const { current: c, hourly: h, daily: d } = S.data, i = hourIdx();
    const a = S.aqi, [cat, col] = a ? aqiInfo(a.us_aqi) : ['Unavailable', '#94a3b8'];
    const now = Date.parse(c.time + 'Z'), rise = Date.parse(d.sunrise[0] + 'Z'), set = Date.parse(d.sunset[0] + 'Z');
    const pos = clamp((now - rise) / (set - rise) * 100), isDay = now >= rise && now <= set;
    const rain = Math.max(...h.precipitation_probability.slice(i, i + 12).map(x => x ?? 0)), uv = d.uv_index_max[0];
    // Wind direction is where wind comes FROM; the arrow (↑) points where it is going, hence +180.
    $('#insights').innerHTML =
      `<article class="glass"><h2>Air quality</h2><div class="flex"><div class="ring" style="--p:${a ? clamp(a.us_aqi / 3) : 0};--c:${col}"><b>${a ? a.us_aqi : '–'}</b></div><div><p class="val" style="font-size:1.2rem">${cat}</p><p class="sub">US AQI${a && a.pm2_5 != null ? ' · PM2.5 ' + a.pm2_5.toFixed(0) + ' µg/m³' : ''}</p></div></div></article>` +
      `<article class="glass"><h2>Sun timeline</h2><div class="track"><span style="left:${isDay ? pos : (now < rise ? 0 : 100)}%">${isDay ? '☀️' : '🌙'}</span></div><div class="row2"><span>🌅 ${time(d.sunrise[0])}</span><span>🌇 ${time(d.sunset[0])}</span></div></article>` +
      `<article class="glass"><h2>Wind conditions</h2><div class="flex"><div class="compass" role="img" aria-label="Wind from ${DIRS[Math.round(c.wind_direction_10m / 22.5) % 16]}"><span class="cn">N</span><span class="ce">E</span><span class="cs">S</span><span class="cw">W</span><i style="transform:rotate(${c.wind_direction_10m + 180}deg)">↑</i></div><div><p class="val">${Math.round(c.wind_speed_10m)}<small> km/h</small></p><p class="sub">from ${DIRS[Math.round(c.wind_direction_10m / 22.5) % 16]}</p></div></div></article>` +
      `<article class="glass"><h2>Rain &amp; UV exposure</h2><p class="lbl">Rain chance, next 12 h · ${rain}%</p><i class="bar"><b style="width:${rain}%"></b></i><p class="lbl" style="margin-top:14px">Peak UV today · ${uv.toFixed(1)} (${uvInfo(uv)})</p><i class="bar"><b style="width:${clamp(uv * 9)}%;background:linear-gradient(90deg,#22c55e,#eab308,#ef4444,#a855f7)"></b></i></article>`;
  }

  // Advisories are derived from forecast values (Open-Meteo has no official alerts feed), so they are labelled as such.
  function renderAlerts() {
    const { current: c, hourly: h, daily: d } = S.data, i = hourIdx(), out = [];
    if (c.weather_code >= 95) out.push(['⛈️', 'Thunderstorms in the area. Stay indoors and away from open ground.']);
    if (c.wind_speed_10m >= 50) out.push(['💨', 'Strong winds. Secure loose objects.']);
    if (d.temperature_2m_max[0] >= 38) out.push(['🥵', 'Extreme heat today. Drink water and avoid midday sun.']);
    if (d.temperature_2m_min[0] <= 0) out.push(['🥶', 'Freezing temperatures. Watch for ice.']);
    if (Math.max(...h.precipitation_probability.slice(i, i + 12).map(x => x ?? 0)) >= 80) out.push(['☔', 'Rain is very likely in the next 12 hours. Carry an umbrella.']);
    if (d.uv_index_max[0] >= 8) out.push(['🧴', 'Very high UV today. Use sunscreen and cover up.']);
    if (S.aqi && S.aqi.us_aqi > 150) out.push(['😷', 'Unhealthy air quality. Limit time outdoors.']);
    $('#alerts').innerHTML = out.map(([e, m]) => `<div class="alert" role="status"><span aria-hidden="true">${e}</span><span><b>Advisory:</b> ${esc(m)}</span></div>`).join('');
  }

  let favToken = 0;
  async function renderFavs() {
    const box = $('#favs'), token = ++favToken;
    if (!S.favs.length) { box.innerHTML = '<p class="empty">No saved cities yet. Search for a city and choose “Save city”.</p>'; return; }
    const shell = (p, m) => `<div class="fav"><button class="go" data-id="${esc(p.id)}"><b>${esc(p.name)}</b><small>${esc(p.country)}</small><br>${m ? `<span>${m.icon}</span> <b>${T(m.t)}</b>` : ''}</button><button class="x" data-rm="${esc(p.id)}" aria-label="Remove ${esc(p.name)}">✕</button></div>`;
    box.innerHTML = S.favs.map(p => shell(p)).join('');
    try {
      const list = await API.minis(S.favs);
      if (token !== favToken) return;                                  // a newer render superseded this one
      box.innerHTML = S.favs.map((p, k) => { const c = list[k]?.current; return shell(p, c && { t: c.temperature_2m, icon: wx(c.weather_code, c.is_day).icon }); }).join('');
    } catch { /* names alone are still useful */ }
  }

  function renderAll() { renderHero(); renderStats(); renderHourly(); renderDaily(); renderInsights(); renderAlerts(); renderFavs(); }

  /* ---------- Local clock for the selected city ---------- */
  function tickClock() {
    if (!S.data) return;
    const d = new Date(Date.now() + S.data.utc_offset_seconds * 1000);
    $('#date').textContent = d.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' });
    $('#clock').textContent = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
  }
  setInterval(tickClock, 15000);

  /* ---------- Loading a place ---------- */
  let loadId = 0;
  async function load(p) {
    const id = ++loadId;                                               // guards against slow responses arriving out of order
    p.id = `${(+p.lat).toFixed(2)},${(+p.lon).toFixed(2)}`;
    $('#app').classList.add('loading');
    try {
      const [d, aq] = await Promise.all([API.forecast(p.lat, p.lon), API.air(p.lat, p.lon).catch(() => null)]);
      if (id !== loadId) return;
      if (!p.name) p.name = (d.timezone || 'My location').split('/').pop().replace(/_/g, ' ');
      S.place = p; S.data = d; S.aqi = aq && aq.current || null;
      store.set('last', p);
      renderAll();
    } catch (e) {
      if (id !== loadId) return;
      toast(navigator.onLine ? (e.message || 'Could not load weather.') : 'You appear to be offline. Check your connection and try again.');
    } finally {
      if (id === loadId && S.data) $('#app').classList.remove('loading');
    }
  }

  /* ---------- Search with suggestions ---------- */
  const q = $('#q'), sugg = $('#sugg');
  let results = [], active = -1, ctrl;
  const closeSugg = () => { sugg.hidden = true; q.setAttribute('aria-expanded', 'false'); active = -1; };
  const mark = () => $$('#sugg li').forEach((li, k) => { li.classList.toggle('on', k === active); li.setAttribute('aria-selected', k === active); });
  const pick = r => { closeSugg(); q.value = ''; load({ name: r.name, country: r.country || '', lat: r.latitude, lon: r.longitude }); };

  const search = debounce(async () => {
    const term = q.value.trim();
    if (term.length < 2) { closeSugg(); return; }
    ctrl?.abort(); ctrl = new AbortController();                       // cancel the previous in-flight request
    try {
      results = await API.geocode(term, ctrl.signal);
      sugg.innerHTML = results.length
        ? results.map((r, k) => `<li role="option" data-k="${k}">${flag(r.country_code)} ${esc(r.name)}<small>${esc([r.admin1, r.country].filter(Boolean).join(', '))}</small></li>`).join('')
        : `<li role="option" aria-disabled="true">No city found for “${esc(term)}”<small>Check the spelling or try a larger nearby city.</small></li>`;
      sugg.hidden = false; q.setAttribute('aria-expanded', 'true'); active = -1;
    } catch (e) { if (e.name !== 'AbortError') toast('Search failed. Check your connection and try again.'); }
  }, 300);

  q.addEventListener('input', search);
  q.addEventListener('keydown', e => {
    const n = results.length;
    if (e.key === 'ArrowDown' && n) { e.preventDefault(); active = (active + 1) % n; mark(); }
    else if (e.key === 'ArrowUp' && n) { e.preventDefault(); active = (active - 1 + n) % n; mark(); }
    else if (e.key === 'Escape') closeSugg();
    else if (e.key === 'Enter') {
      e.preventDefault();
      if (n && !sugg.hidden) pick(results[Math.max(active, 0)]);
      else if (q.value.trim()) API.geocode(q.value.trim()).then(r => r.length ? pick(r[0]) : toast(`No city found for “${q.value.trim()}”. Check the spelling.`)).catch(() => toast('Search failed. Check your connection.'));
    }
  });
  sugg.addEventListener('click', e => { const li = e.target.closest('li[data-k]'); if (li) pick(results[li.dataset.k]); });
  document.addEventListener('click', e => { if (!e.target.closest('.search')) closeSugg(); });

  /* ---------- Controls (event delegation keeps listener count low) ---------- */
  $('#geo').addEventListener('click', () => {
    if (!navigator.geolocation) return toast('This browser does not support location. Search for a city instead.');
    navigator.geolocation.getCurrentPosition(
      p => load({ name: '', country: '', lat: +p.coords.latitude.toFixed(3), lon: +p.coords.longitude.toFixed(3) }),
      e => toast(e.code === 1 ? 'Location permission denied. Allow it in your browser, or search for a city.' : 'Could not find your location. Try searching instead.'),
      { timeout: 10000, maximumAge: 300000 });
  });

  function setTheme(t) { S.theme = t; document.documentElement.dataset.theme = t; $('#theme').textContent = t === 'dark' ? '🌙' : '☀️'; store.set('theme', t); }
  $('#theme').addEventListener('click', () => setTheme(S.theme === 'dark' ? 'light' : 'dark'));

  function setUnit(u) { S.unit = u; store.set('unit', u); if (S.data) { renderHero(); renderStats(); renderHourly(); renderDaily(); renderFavs(); } }
  $('#unit').addEventListener('click', () => setUnit(S.unit === 'C' ? 'F' : 'C'));

  $('#fav').addEventListener('click', () => {
    const p = S.place; if (!p) return;
    S.favs = S.favs.some(f => f.id === p.id) ? S.favs.filter(f => f.id !== p.id) : [...S.favs, { id: p.id, name: p.name, country: p.country, lat: p.lat, lon: p.lon }];
    store.set('favs', S.favs); renderHero(); renderFavs();
  });
  $('#favs').addEventListener('click', e => {
    const go = e.target.closest('[data-id]'), rm = e.target.closest('[data-rm]');
    if (rm) { S.favs = S.favs.filter(f => f.id !== rm.dataset.rm); store.set('favs', S.favs); renderFavs(); if (S.place) renderHero(); }
    else if (go) { const f = S.favs.find(x => x.id === go.dataset.id); if (f) { load({ ...f }); scrollTo({ top: 0 }); } }
  });
  $('.head div').addEventListener('click', e => { const b = e.target.closest('[data-s]'); if (b) $('#hourly').scrollBy({ left: b.dataset.s * 320, behavior: reduce ? 'auto' : 'smooth' }); });

  const dlg = $('#settings');
  $('#gear').addEventListener('click', () => { $('#s-unit').value = S.unit; $('#s-fx').checked = S.fx; dlg.showModal(); });
  $('#s-unit').addEventListener('change', e => setUnit(e.target.value));
  $('#s-fx').addEventListener('change', e => { S.fx = e.target.checked; store.set('fx', S.fx); if (S.data) fx.set(kind(S.data.current.weather_code, S.data.current.is_day)); });
  $('#s-clear').addEventListener('click', () => { S.favs = []; store.set('favs', []); renderFavs(); if (S.place) renderHero(); });
  window.addEventListener('resize', debounce(() => fx.resize(), 200));

  /* ---------- Boot ---------- */
  setTheme(S.theme);
  $('#stats').innerHTML = '<div class="glass"></div>'.repeat(8);       // skeleton cards until the first response
  $('#insights').innerHTML = '<div class="glass"></div>'.repeat(4);
  load(store.get('last', { name: 'Chennai', country: 'India', lat: 13.0827, lon: 80.2707 }));
})();