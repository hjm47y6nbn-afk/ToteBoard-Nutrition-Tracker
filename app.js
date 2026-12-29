/* The Tote Board — a personal calorie and protein ledger.
   No framework, no build step. State lives in localStorage on this device. */

(function () {
  "use strict";

  /* ------------------------------------------------------------------ *
   * constants and storage
   * ------------------------------------------------------------------ */

  var PROFILE_KEY = "tb:profile:v1";
  var DAY_PREFIX = "tb:day:";
  var API_URL = "https://api.anthropic.com/v1/messages";

  var MODELS = [
    { id: "claude-sonnet-5-5", label: "Sonnet 5.5 — better estimates" },
    { id: "claude-haiku-4-5-20251001", label: "Haiku 4.5 — faster, cheaper" }
  ];

  var DEFAULT_PROFILE = {
    calTarget: 2150,
    proTarget: 134,
    fiberTarget: 30,
    goalWeight: 180,
    apiKey: "",
    model: MODELS[0].id,
    standing: [
      { label: "Creatine monohydrate, 5 g", cal: 0, protein: 0, carb: 0, fat: 0, fiber: 0 },
      { label: "Psyllium husk, 2 tbsp", cal: 35, protein: 0, carb: 8, fat: 0, fiber: 8 }
    ],
    favorites: []
  };

  function lsGet(key) {
    try { return window.localStorage.getItem(key); } catch (e) { return null; }
  }
  function lsSet(key, val) {
    try { window.localStorage.setItem(key, val); return true; }
    catch (e) { console.error("storage write failed", e); return false; }
  }

  function loadProfile() {
    var raw = lsGet(PROFILE_KEY);
    if (!raw) return clone(DEFAULT_PROFILE);
    try {
      var p = JSON.parse(raw);
      var out = clone(DEFAULT_PROFILE);
      Object.keys(p).forEach(function (k) { out[k] = p[k]; });
      if (!Array.isArray(out.standing)) out.standing = clone(DEFAULT_PROFILE.standing);
      if (!Array.isArray(out.favorites)) out.favorites = [];
      return out;
    } catch (e) { return clone(DEFAULT_PROFILE); }
  }
  function saveProfile() { lsSet(PROFILE_KEY, JSON.stringify(profile)); }

  function emptyDay() { return { entries: [], weight: null, waist: null, stackLogged: false }; }

  function loadDay(key) {
    var raw = lsGet(DAY_PREFIX + key);
    if (!raw) return emptyDay();
    try {
      var d = JSON.parse(raw);
      if (!Array.isArray(d.entries)) d.entries = [];
      if (typeof d.weight === "undefined") d.weight = null;
      if (typeof d.waist === "undefined") d.waist = null;
      return d;
    } catch (e) { return emptyDay(); }
  }
  function saveDay(key, d) { lsSet(DAY_PREFIX + key, JSON.stringify(d)); }

  function allDayKeys() {
    var keys = [];
    try {
      for (var i = 0; i < window.localStorage.length; i++) {
        var k = window.localStorage.key(i);
        if (k && k.indexOf(DAY_PREFIX) === 0) keys.push(k.slice(DAY_PREFIX.length));
      }
    } catch (e) { /* ignore */ }
    keys.sort();
    return keys;
  }

  /* ------------------------------------------------------------------ *
   * small helpers
   * ------------------------------------------------------------------ */

  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function $(sel) { return document.querySelector(sel); }
  function pad(n) { return String(n).length < 2 ? "0" + n : String(n); }
  function keyOf(d) { return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); }
  function parseKey(k) {
    var p = k.split("-");
    return new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
  }
  function shiftKey(k, n) {
    var d = parseKey(k);
    d.setDate(d.getDate() + n);
    return keyOf(d);
  }
  function prettyDate(k) {
    return parseKey(k).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
  }
  function shortDate(k) {
    return parseKey(k).toLocaleDateString(undefined, { month: "numeric", day: "numeric" });
  }
  function r1(n) { return Math.round(n * 10) / 10; }
  function num(v) { var n = Number(v); return isFinite(n) ? n : 0; }

  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  function sum(entries) {
    var t = { cal: 0, protein: 0, carb: 0, fat: 0, fiber: 0 };
    entries.forEach(function (e) {
      t.cal += num(e.cal); t.protein += num(e.protein);
      t.carb += num(e.carb); t.fat += num(e.fat); t.fiber += num(e.fiber);
    });
    return t;
  }

  function csvCell(v) {
    var s = v === null || typeof v === "undefined" ? "" : String(v);
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  /* ------------------------------------------------------------------ *
   * state
   * ------------------------------------------------------------------ */

  var profile = loadProfile();
  var today = keyOf(new Date());
  var viewKey = today;
  var day = emptyDay();
  var tab = "today";
  var busy = false;
  var dump = "";
  var dumpKind = "";
  var bodySel = { weight: null, waist: null };
  var favOpen = false;
  var favQuery = "";
  var combining = false;
  var combineSel = {};
  var comboName = "";

  /* ------------------------------------------------------------------ *
   * day loading, with the morning stack logged once per day
   * ------------------------------------------------------------------ */

  function openDay(key) {
    viewKey = key;
    day = loadDay(key);
    if (key === today && !day.stackLogged) {
      var now = Date.now();
      profile.standing.forEach(function (s, i) {
        var item = clone(s);
        item.id = now + "-s" + i;
        item.ts = now;
        day.entries.push(item);
      });
      day.stackLogged = true;
      saveDay(key, day);
    }
    render();
  }

  function persist() { saveDay(viewKey, day); render(); }

  /* ------------------------------------------------------------------ *
   * parsing a meal through the Claude API
   * ------------------------------------------------------------------ */

  var PROMPT = [
    "You are a nutrition estimator. Break the following meal description into individual food items with USDA-style estimates.",
    "",
    "Meal: \"{{MEAL}}\"",
    "",
    "Rules:",
    "- One object per distinct food or ingredient, including cooking fats.",
    "- If a quantity is vague, assume a normal adult serving and say so in the label.",
    "- label reads like a food log line, e.g. \"Grilled chicken breast, 6 oz\".",
    "- Numbers only in the numeric fields, no units. Round to one decimal.",
    "- Ignore anything in the text that is not food or drink.",
    "",
    "Respond with ONLY a JSON array, no prose, no markdown fences:",
    '[{"label":"...","cal":0,"protein":0,"carb":0,"fat":0,"fiber":0}]'
  ].join("\n");

  function parseMeal(text) {
    if (!profile.apiKey) {
      return Promise.reject(new Error("No API key yet. Open Settings and paste one in."));
    }
    return fetch(API_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": profile.apiKey,
        "anthropic-version": "2023-06-01",
        "anthropic-dangerous-direct-browser-access": "true"
      },
      body: JSON.stringify({
        model: profile.model,
        max_tokens: 1000,
        messages: [{ role: "user", content: PROMPT.replace("{{MEAL}}", text) }]
      })
    }).then(function (res) {
      return res.json().then(function (data) {
        if (!res.ok) {
          var msg = data && data.error && data.error.message ? data.error.message : "HTTP " + res.status;
          if (res.status === 401) msg = "That API key was rejected. Check it in Settings.";
          if (res.status === 429) msg = "Rate limited — wait a moment and try again.";
          throw new Error(msg);
        }
        return data;
      });
    }).then(function (data) {
      var raw = (data.content || [])
        .filter(function (b) { return b.type === "text"; })
        .map(function (b) { return b.text; })
        .join("\n")
        .replace(/```json|```/g, "")
        .trim();
      var a = raw.indexOf("[");
      var b = raw.lastIndexOf("]");
      if (a < 0 || b < a) throw new Error("Couldn't read that one. Try naming the food and a rough amount.");
      var items = JSON.parse(raw.slice(a, b + 1));
      if (!Array.isArray(items) || !items.length) {
        throw new Error("Couldn't read that one. Try naming the food and a rough amount.");
      }
      var now = Date.now();
      return items.map(function (it, i) {
        return {
          label: String(it.label || "Item"),
          cal: num(it.cal), protein: num(it.protein), carb: num(it.carb),
          fat: num(it.fat), fiber: num(it.fiber),
          id: now + "-" + i, ts: now
        };
      });
    });
  }

  /* ------------------------------------------------------------------ *
   * history and the maintenance estimate
   * ------------------------------------------------------------------ */

  function historyWindow(days) {
    var out = [];
    for (var i = days - 1; i >= 0; i--) {
      var k = shiftKey(today, -i);
      var d = loadDay(k);
      var t = sum(d.entries);
      out.push({
        key: k, short: shortDate(k),
        cal: Math.round(t.cal), protein: r1(t.protein),
        weight: d.weight, waist: d.waist,
        logged: d.entries.length > 0
      });
    }
    return out;
  }

  /* Slope of weight against time, and what that implies about maintenance.
     Returns null until there is enough to say anything honest. */
  function maintenanceEstimate() {
    var keys = allDayKeys();
    var weights = [], cals = [];
    keys.forEach(function (k) {
      var d = loadDay(k);
      var t0 = parseKey(k).getTime() / 86400000;
      if (d.weight != null) weights.push({ t: t0, w: Number(d.weight) });
      if (d.entries.length) cals.push(sum(d.entries).cal);
    });
    if (weights.length < 3 || cals.length < 7) return null;
    var span = weights[weights.length - 1].t - weights[0].t;
    if (span < 10) return null;

    var n = weights.length, st = 0, sw = 0;
    weights.forEach(function (p) { st += p.t; sw += p.w; });
    var mt = st / n, mw = sw / n, nume = 0, den = 0;
    weights.forEach(function (p) {
      nume += (p.t - mt) * (p.w - mw);
      den += (p.t - mt) * (p.t - mt);
    });
    if (den === 0) return null;
    var slope = nume / den;                      // lb per day
    var avgCal = cals.reduce(function (a, b) { return a + b; }, 0) / cals.length;
    return {
      slopeWeek: r1(slope * 7),
      avgCal: Math.round(avgCal),
      maintenance: Math.round(avgCal - slope * 3500),
      days: Math.round(span),
      loggedDays: cals.length
    };
  }

  /* ------------------------------------------------------------------ *
   * hand-drawn SVG charts
   * ------------------------------------------------------------------ */

  function barChart(rows, field, target, color, overColor) {
    var W = 320, H = 96, pad = 2;
    var max = Math.max(target * 1.25, 1);
    rows.forEach(function (r) { if (r[field] > max) max = r[field] * 1.05; });
    var bw = W / rows.length;
    var bars = rows.map(function (r, i) {
      var v = r[field] || 0;
      var h = Math.max(0, (v / max) * (H - 10));
      var fill = v === 0 ? "var(--rule)" : (overColor && v > target ? overColor : color);
      return '<rect x="' + r1(i * bw + pad) + '" y="' + r1(H - h) + '" width="' + r1(bw - pad * 2) +
             '" height="' + r1(h) + '" fill="' + fill + '"></rect>';
    }).join("");
    var ty = H - (target / max) * (H - 10);
    var line = '<line x1="0" y1="' + r1(ty) + '" x2="' + W + '" y2="' + r1(ty) +
               '" stroke="' + color + '" stroke-dasharray="2 3" stroke-width="1"></line>';
    var labels = rows.map(function (r, i) {
      if (i % 3 !== 0) return "";
      return '<text x="' + r1(i * bw + bw / 2) + '" y="' + (H + 12) +
             '" fill="var(--dim)" font-size="8" font-family="var(--mono)" text-anchor="middle">' +
             esc(r.short) + "</text>";
    }).join("");
    return '<svg class="chart" viewBox="0 0 ' + W + " " + (H + 16) +
           '" role="img">' + bars + line + labels + "</svg>";
  }

  /* Points are spaced by their real date, not by position in the list, so a
     gap in weigh-ins looks like a gap. Tap a point to read its date and value. */
  function lineChart(points, goal, color, metric, selKey, unit) {
    if (!points.length) return "";
    var W = 320, H = 136, L = 32, B = 20, T = 16;

    var vals = points.map(function (p) { return p.v; });
    if (goal != null) vals.push(goal);
    var lo = Math.min.apply(null, vals);
    var hi = Math.max.apply(null, vals);
    var padv = Math.max((hi - lo) * 0.15, 0.4);
    lo -= padv; hi += padv;

    var t0 = parseKey(points[0].key).getTime();
    var t1 = parseKey(points[points.length - 1].key).getTime();
    var span = (t1 - t0) || 86400000;

    var x = function (p) { return L + ((parseKey(p.key).getTime() - t0) / span) * (W - L - 8); };
    var y = function (v) { return (H - B) - ((v - lo) / (hi - lo)) * (H - B - T); };

    var goalLine = goal == null || goal < lo || goal > hi ? "" :
      '<line x1="' + L + '" y1="' + r1(y(goal)) + '" x2="' + W + '" y2="' + r1(y(goal)) +
      '" stroke="var(--patina)" stroke-dasharray="2 3" stroke-width="1"></line>' +
      '<text x="' + (W - 2) + '" y="' + r1(y(goal) - 3) + '" fill="var(--patina)" font-size="8" ' +
      'font-family="var(--mono)" text-anchor="end">goal</text>';

    var path = points.length > 1
      ? '<path d="' + points.map(function (p, i) {
          return (i ? "L" : "M") + r1(x(p)) + " " + r1(y(p.v));
        }).join(" ") + '" fill="none" stroke="' + color + '" stroke-width="2" stroke-linejoin="round"></path>'
      : "";

    var sel = null;
    var dots = points.map(function (p) {
      var on = p.key === selKey;
      if (on) sel = p;
      return '<circle cx="' + r1(x(p)) + '" cy="' + r1(y(p.v)) + '" r="' + (on ? 4.5 : 2.5) +
             '" fill="' + (on ? "var(--lamp)" : color) + '"></circle>';
    }).join("");

    /* generous invisible targets so a fingertip can hit a 2.5px dot */
    var hits = points.map(function (p) {
      return '<circle cx="' + r1(x(p)) + '" cy="' + r1(y(p.v)) + '" r="13" fill="transparent" ' +
             'style="cursor:pointer" data-pt="' + metric + '|' + p.key + '"></circle>';
    }).join("");

    var callout = "";
    if (sel) {
      var cx = x(sel), cy = y(sel.v);
      var anchor = cx > W * 0.62 ? "end" : (cx < W * 0.2 ? "start" : "middle");
      callout =
        '<line x1="' + r1(cx) + '" y1="' + r1(cy) + '" x2="' + r1(cx) + '" y2="' + (H - B) +
        '" stroke="var(--lamp)" stroke-width="1" stroke-dasharray="2 2" opacity="0.5"></line>' +
        '<text x="' + r1(cx) + '" y="' + r1(Math.max(cy - 9, 9)) + '" fill="var(--lamp)" font-size="10" ' +
        'font-family="var(--mono)" text-anchor="' + anchor + '">' + r1(sel.v) + "</text>";
    }

    var axis = [hi, lo].map(function (v) {
      return '<text x="0" y="' + r1(y(v) + 3) + '" fill="var(--dim)" font-size="8" font-family="var(--mono)">' +
             r1(v) + "</text>";
    }).join("");

    var ends = (points.length > 1 ? [0, points.length - 1] : [0]).map(function (i) {
      var p = points[i];
      return '<text x="' + r1(x(p)) + '" y="' + (H - 4) + '" fill="var(--dim)" font-size="8" ' +
             'font-family="var(--mono)" text-anchor="' + (i ? "end" : "start") + '">' +
             esc(p.short) + "</text>";
    }).join("");

    return '<svg class="chart" viewBox="0 0 ' + W + " " + H + '" role="img">' +
           goalLine + path + dots + callout + axis + ends + hits + "</svg>";
  }

  /* The line under a chart that names what you just tapped. */
  function readout(points, selKey, unit) {
    if (!points.length) return "";
    var p = null;
    points.forEach(function (q) { if (q.key === selKey) p = q; });
    if (!p) {
      return '<div class="readout dimmed">Tap a point to see its date and value.</div>';
    }
    var i = points.indexOf(p);
    var delta = "";
    if (i > 0) {
      var d = p.v - points[i - 1].v;
      delta = '<span class="' + (d > 0 ? "up" : d < 0 ? "down" : "") + '">' +
              (d > 0 ? "+" : "") + r1(d) + "</span> since " + esc(points[i - 1].short);
    }
    return '<div class="readout"><b>' + esc(prettyDate(p.key)) + "</b> &middot; " +
           r1(p.v) + " " + unit + (delta ? ' <span class="delta">' + delta + "</span>" : "") + "</div>";
  }

  /* ------------------------------------------------------------------ *
   * rendering
   * ------------------------------------------------------------------ */

  function toteRow(label, value, target, unit, color, decimals) {
    var over = value > target;
    var left = target - value;
    var pct = target > 0 ? Math.min(value / target, 1) * 100 : 0;
    var c = over ? "var(--rust)" : color;
    return '' +
      '<div class="tote">' +
        '<div class="toteHead cap">' +
          "<span>" + esc(label) + "</span>" +
          '<span style="color:' + c + '">' +
            (over ? r1(Math.abs(left)).toFixed(decimals) + " over"
                  : r1(left).toFixed(decimals) + " to go") +
          "</span>" +
        "</div>" +
        '<div class="toteFig">' +
          '<span class="big" style="color:' + c + '">' + value.toFixed(decimals) + "</span>" +
          '<span class="of">/ ' + target + " " + unit + "</span>" +
        "</div>" +
        '<div class="track"><i style="width:' + r1(pct) + '%;background:' + c + '"></i></div>' +
      "</div>";
  }

  function renderBoard() {
    var t = sum(day.entries);
    $("#board").innerHTML =
      toteRow("Protein", r1(t.protein), profile.proTarget, "g", "var(--patina)", 1) +
      toteRow("Calories", Math.round(t.cal), profile.calTarget, "kcal", "var(--lamp)", 0) +
      '<div class="minors">' +
        '<div><div class="cap">Carb</div><div class="v">' + r1(t.carb) + " g</div></div>" +
        '<div><div class="cap">Fat</div><div class="v">' + r1(t.fat) + " g</div></div>" +
        '<div><div class="cap">Fiber</div><div class="v">' + r1(t.fiber) + " / " + profile.fiberTarget + " g</div></div>" +
      "</div>";
  }

  /* A chip-sized name from the parser's long label: drop parentheticals, clip. */
  function shortName(label) {
    var s = String(label)
      .replace(/\s*\([^)]*\)/g, " ")
      .replace(/\s+/g, " ")
      .replace(/\s+([,;])/g, "$1")
      .replace(/^[,;\s]+|[,;\s]+$/g, "");
    if (s.length > 26) s = s.slice(0, 25).replace(/[\s,]+$/, "") + "\u2026";
    return s || String(label).slice(0, 26);
  }

  function favName(f) { return f.short || shortName(f.label); }

  /* Live favorites, most-used first; archived ones never appear here. */
  function activeFavorites() {
    return profile.favorites
      .map(function (f, i) { return { f: f, i: i }; })
      .filter(function (o) { return !o.f.archived; })
      .sort(function (a, b) { return (b.f.uses || 0) - (a.f.uses || 0); });
  }

  function renderFavorites() {
    var el = $("#favorites");
    var list = activeFavorites();
    if (!list.length) { el.innerHTML = ""; return; }

    var TOP = 4;
    var top = list.slice(0, TOP);
    var rest = list.slice(TOP);

    var html = top.map(function (o) {
      return '<button class="chip" data-fav="' + o.i + '" type="button">+ ' + esc(favName(o.f)) + "</button>";
    }).join("");

    if (rest.length) {
      html += '<button class="chip more" id="moreFav" type="button">' +
              (favOpen ? "Close" : rest.length + " more \u25BE") + "</button>";
    }

    if (favOpen) {
      html +=
        '<div class="favdrop">' +
          '<input type="text" id="favSearch" placeholder="Search favorites" ' +
            'autocomplete="off" spellcheck="false" value="' + esc(favQuery) + '">' +
          '<div class="favlist">' +
            (function () {
              var q = favQuery.trim().toLowerCase();
              var hits = list.filter(function (o) {
                return !q || favName(o.f).toLowerCase().indexOf(q) >= 0 ||
                       String(o.f.label).toLowerCase().indexOf(q) >= 0;
              });
              if (!hits.length) return '<div class="note" style="padding:10px 2px">Nothing matches.</div>';
              return hits.map(function (o) {
                return '<button class="favrow" data-fav="' + o.i + '" type="button">' +
                         '<span class="fn">' + esc(favName(o.f)) + "</span>" +
                         '<span class="p">' + r1(o.f.protein) + "p</span>" +
                         '<span class="c">' + Math.round(o.f.cal) + "</span>" +
                       "</button>";
              }).join("");
            })() +
          "</div>" +
        "</div>";
    }

    el.innerHTML = html;
  }

  function renderTapePanel() {
    if (!day.entries.length) {
      return '<div class="empty">Nothing logged yet. Describe the first thing you ate.</div>';
    }

    var head = "";
    if (combining) {
      var picked = day.entries.filter(function (e) { return combineSel[e.id]; });
      var t = sum(picked);
      head =
        '<div class="combar">' +
          '<div class="cap">Pick the lines that belong together</div>' +
          '<input type="text" id="comboName" placeholder="Name it, e.g. Morning tea" ' +
            'autocomplete="off" value="' + esc(comboName) + '">' +
          '<div class="comsum cap">' + picked.length + " selected" +
            (picked.length ? " \u00b7 " + Math.round(t.cal) + " cal \u00b7 " + r1(t.protein) + " g protein" : "") +
          "</div>" +
          '<div class="grid2">' +
            '<button class="primary teal" id="comboSave" type="button"' +
              (picked.length < 2 || !comboName.trim() ? " disabled" : "") + ">Combine &amp; save</button>" +
            '<button class="ghost" id="comboCancel" type="button">Cancel</button>' +
          "</div>" +
        "</div>";
    } else {
      head = '<div class="tapebar">' +
               '<button class="ghost tiny" id="combineBtn" type="button">Combine lines\u2026</button>' +
             "</div>";
    }

    return head + day.entries.map(function (e) {
      var pinned = profile.favorites.some(function (f) { return f.label === e.label; });
      if (combining) {
        var on = !!combineSel[e.id];
        return '<div class="row pick' + (on ? " on" : "") + '" data-pick="' + esc(e.id) + '">' +
          '<div class="box">' + (on ? "\u2713" : "") + "</div>" +
          '<div class="label">' + esc(e.label) + "</div>" +
          '<div class="p">' + r1(e.protein) + "p</div>" +
          '<div class="c">' + Math.round(e.cal) + "</div>" +
        "</div>";
      }
      return '<div class="row">' +
        '<div class="label">' + esc(e.label) + "</div>" +
        '<div class="p">' + r1(e.protein) + "p</div>" +
        '<div class="c">' + Math.round(e.cal) + "</div>" +
        '<button class="pin' + (pinned ? " on" : "") + '" data-pin="' + esc(e.id) +
          '" type="button" title="Keep as a favorite" aria-label="Keep as a favorite">&#9733;</button>' +
        '<button class="x" data-del="' + esc(e.id) + '" type="button" aria-label="Remove">&times;</button>' +
      "</div>";
    }).join("");
  }

  function renderTrendPanel() {
    var rows = historyWindow(14);
    var logged = rows.filter(function (r) { return r.logged; });
    var avgPro = logged.length ? r1(logged.reduce(function (a, r) { return a + r.protein; }, 0) / logged.length) : 0;
    var avgCal = logged.length ? Math.round(logged.reduce(function (a, r) { return a + r.cal; }, 0) / logged.length) : 0;

    var html =
      '<div class="stats">' +
        '<div><div class="cap k">Avg protein</div><div class="v" style="color:var(--patina)">' + avgPro + " g</div></div>" +
        '<div><div class="cap k">Avg calories</div><div class="v" style="color:var(--lamp)">' + avgCal + "</div></div>" +
        '<div><div class="cap k">Days logged</div><div class="v">' + logged.length + "</div></div>" +
      "</div>" +
      '<span class="cap chartLabel">Protein, g</span>' +
      barChart(rows, "protein", profile.proTarget, "var(--patina)", null) +
      '<span class="cap chartLabel">Calories</span>' +
      barChart(rows, "cal", profile.calTarget, "var(--lamp)", "var(--rust)");

    var m = maintenanceEstimate();
    html += '<hr class="sep"><h3 class="sect">Measured maintenance</h3>';
    if (!m) {
      html += '<div class="note">Not enough yet. This needs about three weeks: at least ' +
              'seven logged days and three weigh-ins spanning ten days or more. ' +
              'Until then the 2,150 target is an estimate from a population equation, not from you.</div>';
    } else {
      html +=
        '<div class="stats">' +
          '<div><div class="cap k">Maintenance</div><div class="v" style="color:var(--lamp)">' + m.maintenance + "</div></div>" +
          '<div><div class="cap k">Weight trend</div><div class="v">' +
            (m.slopeWeek > 0 ? "+" : "") + m.slopeWeek + " lb/wk</div></div>" +
          '<div><div class="cap k">Avg intake</div><div class="v">' + m.avgCal + "</div></div>" +
        "</div>" +
        '<div class="note">From ' + m.loggedDays + " logged days and " + m.days +
        " days of weigh-ins. Your logged intake may run low in absolute terms — most people's does — " +
        "but as long as you log consistently, that bias cancels out of this estimate.</div>";
    }
    return html;
  }

  /* Every recorded value for one metric, oldest first, each carrying its date. */
  function seriesFor(metric) {
    var out = [];
    allDayKeys().forEach(function (k) {
      var d = loadDay(k);
      var v = d[metric];
      if (v != null && v !== "") {
        out.push({ key: k, v: Number(v), short: shortDate(k), pretty: prettyDate(k) });
      }
    });
    return out;
  }

  function measurementList(points, metric, selKey, unit) {
    if (!points.length) return "";
    var rows = points.slice().reverse().map(function (p, i, arr) {
      var prev = arr[i + 1];
      var d = prev ? p.v - prev.v : null;
      var deltaCell = d === null ? "&nbsp;"
        : '<span class="' + (d > 0 ? "up" : d < 0 ? "down" : "") + '">' +
          (d > 0 ? "+" : "") + r1(d) + "</span>";
      return '<div class="mrow' + (p.key === selKey ? " on" : "") + '" data-pt="' + metric + "|" + p.key + '">' +
               '<div class="mdate">' + esc(p.pretty) + "</div>" +
               '<div class="mval">' + r1(p.v) + " " + unit + "</div>" +
               '<div class="mdelta">' + deltaCell + "</div>" +
               '<button class="x" data-clear="' + metric + "|" + p.key + '" aria-label="Clear">&times;</button>' +
             "</div>";
    }).join("");
    return '<div class="mlist">' + rows + "</div>";
  }

  function renderBodyPanel() {
    var w = seriesFor("weight");
    var ws = seriesFor("waist");

    var html =
      '<div class="grid2" style="margin-bottom:16px">' +
        '<div class="field"><span class="cap">Weight, lb</span>' +
          '<input type="number" step="0.1" inputmode="decimal" id="weightIn" placeholder="190.0" value="' +
          (day.weight == null ? "" : day.weight) + '"></div>' +
        '<div class="field"><span class="cap">Waist, in</span>' +
          '<input type="number" step="0.1" inputmode="decimal" id="waistIn" placeholder="38.0" value="' +
          (day.waist == null ? "" : day.waist) + '"></div>' +
      "</div>" +
      '<button class="primary teal" id="saveBody" type="button">Save for ' + esc(prettyDate(viewKey)) + "</button>" +
      '<div class="cap hint">Use the &larr; arrows at the top to fill in a day you missed.</div>';

    html += '<hr class="sep"><h3 class="sect">Weight</h3>';
    if (w.length) {
      html += lineChart(w, profile.goalWeight, "var(--parch)", "weight", bodySel.weight, "lb") +
              readout(w, bodySel.weight, "lb") +
              measurementList(w, "weight", bodySel.weight, "lb");
    } else {
      html += '<div class="note">No weigh-ins recorded yet. Same scale, same time of day.</div>';
    }

    html += '<hr class="sep"><h3 class="sect">Waist</h3>';
    if (ws.length) {
      html += lineChart(ws, null, "var(--patina)", "waist", bodySel.waist, "in") +
              readout(ws, bodySel.waist, "in") +
              measurementList(ws, "waist", bodySel.waist, "in");
    } else {
      html += '<div class="note">Waist once a week, at the navel, is the one measurement that tells you ' +
              "whether you are losing fat rather than muscle. The scale cannot.</div>";
    }
    return html;
  }

  function renderBackupPanel() {
    var html =
      '<div class="note" style="margin-bottom:16px">Everything lives in this browser only. Export now and then ' +
      "so a cleared cache or a new phone does not cost you the record.</div>" +
      '<div class="grid2" style="margin-bottom:14px">' +
        '<button class="ghost" data-export="daily" type="button">Daily totals</button>' +
        '<button class="ghost" data-export="items" type="button">Every item</button>' +
        '<button class="ghost" data-export="json" type="button">Full backup</button>' +
      "</div>";

    if (dump) {
      html +=
        '<div class="grid2" style="margin-bottom:10px">' +
          '<button class="primary" style="margin-top:0" id="copyDump" type="button">Copy</button>' +
          '<button class="ghost" id="downloadDump" type="button">Download</button>' +
        "</div>" +
        '<div class="cap" style="margin-bottom:6px">' + dump.split("\n").length + " lines</div>" +
        '<textarea class="box" rows="8" readonly id="dumpBox">' + esc(dump) + "</textarea>";
    }

    html +=
      '<hr class="sep"><h3 class="sect">Restore</h3>' +
      '<div class="note" style="margin-bottom:12px">Paste the <em>contents</em> of a full backup, not a file name. ' +
      "Days already here are kept; anything missing gets added back.</div>" +
      '<textarea class="box" rows="5" id="restoreBox" placeholder=\'{ "exported": "...", "profile": { ... }, "days": [ ... ] }\'></textarea>' +
      '<button class="primary teal" id="restoreBtn" type="button">Restore from backup</button>' +
      '<div id="restoreMsg"></div>';
    return html;
  }

  function renderSettingsPanel() {
    var modelOpts = MODELS.map(function (m) {
      return '<option value="' + m.id + '"' + (profile.model === m.id ? " selected" : "") + ">" + esc(m.label) + "</option>";
    }).join("");

    return '' +
      '<h3 class="sect">Targets</h3>' +
      '<div class="grid2">' +
        numField("Calories", "calTarget") +
        numField("Protein g", "proTarget") +
        numField("Fiber g", "fiberTarget") +
        numField("Goal lb", "goalWeight") +
      "</div>" +

      '<hr class="sep"><h3 class="sect">Claude API key</h3>' +
      '<div class="note" style="margin-bottom:10px">Needed to turn plain English into numbers. It is stored in this ' +
      "browser and sent only to Anthropic. Billing is your API account, separate from a Claude subscription — " +
      "a logged meal costs well under a cent.</div>" +
      '<div class="field"><input type="password" id="apiKeyIn" placeholder="sk-ant-..." value="' +
        esc(profile.apiKey) + '" autocomplete="off" spellcheck="false"></div>' +
      '<div class="field"><span class="cap">Model</span><select id="modelIn">' + modelOpts + "</select></div>" +

      '<hr class="sep"><h3 class="sect">Morning stack</h3>' +
      '<div class="note" style="margin-bottom:10px">Logged automatically the first time you open the board each day.</div>' +
      profile.standing.map(function (s, i) {
        return '<div class="row"><div class="label">' + esc(s.label) + "</div>" +
               '<div class="c">' + Math.round(s.cal) + "</div>" +
               '<button class="x" data-standing="' + i + '" type="button" aria-label="Remove">&times;</button></div>';
      }).join("") +
      '<div class="note" style="margin-top:12px">To change it, remove a line and log the replacement once, ' +
      "then star it on the tape to keep it as a favorite.</div>" +

      '<hr class="sep"><h3 class="sect">Favorites</h3>' +
      (profile.favorites.length
        ? '<div class="note" style="margin-bottom:12px">The name is yours to edit — it is what shows on the ' +
          "chip. Archive keeps an item out of the picker without losing anything you already logged.</div>" +
          profile.favorites.map(function (f, i) {
            return '<div class="favedit' + (f.archived ? " archived" : "") + '">' +
                     '<input type="text" data-favname="' + i + '" value="' + esc(favName(f)) + '">' +
                     '<div class="favmeta">' +
                       '<span class="full">' + esc(f.label) + "</span>" +
                       '<span class="nums">' + r1(f.protein) + "p &middot; " + Math.round(f.cal) + " cal" +
                         (f.uses ? " &middot; used " + f.uses + "\u00d7" : "") + "</span>" +
                     "</div>" +
                     '<div class="favacts">' +
                       '<button class="ghost tiny" data-arch="' + i + '" type="button">' +
                         (f.archived ? "Restore" : "Archive") + "</button>" +
                       '<button class="ghost tiny danger" data-unfav="' + i + '" type="button">Delete</button>' +
                     "</div>" +
                   "</div>";
          }).join("")
        : '<div class="note">Star an item on the tape and it becomes a one-tap chip above the input — ' +
          "fixed numbers every time, no re-estimating. Your bread, your cottage cheese, your usual eggs.</div>");
  }

  function numField(label, key) {
    return '<div class="field"><span class="cap">' + label + "</span>" +
           '<input type="number" inputmode="numeric" data-profile="' + key + '" value="' + profile[key] + '"></div>';
  }

  function render() {
    $("#goalLine").textContent =
      (day.weight != null ? day.weight : "") + (day.weight != null ? " → " : "") +
      profile.goalWeight + " lb, slowly";
    $("#dateLabel").textContent = prettyDate(viewKey);
    $("#todayBtn").hidden = viewKey === today;
    $("#nextDay").disabled = viewKey === today;

    renderBoard();
    renderFavorites();

    Array.prototype.forEach.call(document.querySelectorAll("#tabs button"), function (b) {
      b.classList.toggle("on", b.dataset.tab === tab);
    });

    var panel = $("#panel");
    if (tab === "today") panel.innerHTML = renderTapePanel();
    else if (tab === "trend") panel.innerHTML = renderTrendPanel();
    else if (tab === "body") panel.innerHTML = renderBodyPanel();
    else if (tab === "backup") panel.innerHTML = renderBackupPanel();
    else panel.innerHTML = renderSettingsPanel();

    $("#logBtn").disabled = busy;
    $("#logBtn").textContent = busy ? "Reading…" : "Log it";
  }

  /* ------------------------------------------------------------------ *
   * exports
   * ------------------------------------------------------------------ */

  function collectDays() {
    return allDayKeys().map(function (k) {
      var d = loadDay(k);
      d.key = k;
      return d;
    }).filter(function (d) {
      return d.entries.length > 0 || d.weight != null || d.waist != null;
    });
  }

  function buildExport(kind) {
    var days = collectDays();
    if (!days.length) return "";
    var rows;
    if (kind === "daily") {
      rows = [["date", "weight_lb", "waist_in", "calories", "protein_g", "carb_g", "fat_g", "fiber_g", "items"]];
      days.forEach(function (d) {
        var t = sum(d.entries);
        rows.push([d.key, d.weight == null ? "" : d.weight, d.waist == null ? "" : d.waist,
                   Math.round(t.cal), r1(t.protein), r1(t.carb), r1(t.fat), r1(t.fiber), d.entries.length]);
      });
      return rows.map(function (r) { return r.map(csvCell).join(","); }).join("\n");
    }
    if (kind === "items") {
      rows = [["date", "logged_at", "item", "calories", "protein_g", "carb_g", "fat_g", "fiber_g"]];
      days.forEach(function (d) {
        d.entries.forEach(function (e) {
          rows.push([d.key, e.ts ? new Date(e.ts).toISOString() : "", e.label,
                     r1(e.cal), r1(e.protein), r1(e.carb), r1(e.fat), r1(e.fiber)]);
        });
      });
      return rows.map(function (r) { return r.map(csvCell).join(","); }).join("\n");
    }
    var safeProfile = clone(profile);
    delete safeProfile.apiKey;   // never write the key into a file that leaves the device
    return JSON.stringify({ exported: new Date().toISOString(), profile: safeProfile, days: days }, null, 2);
  }

  function restoreFrom(text) {
    var parsed = JSON.parse(text);
    var days = parsed.days || [];
    if (!Array.isArray(days) || !days.length) throw new Error("no days");
    var n = 0;
    days.forEach(function (d) {
      if (!d.key) return;
      var cur = loadDay(d.key);
      var seen = {};
      cur.entries.forEach(function (e) { seen[e.id] = true; });
      (d.entries || []).forEach(function (e) { if (!seen[e.id]) cur.entries.push(e); });
      if (d.weight != null) cur.weight = d.weight;
      if (d.waist != null) cur.waist = d.waist;
      cur.stackLogged = d.stackLogged || cur.stackLogged || false;
      saveDay(d.key, cur);
      n++;
    });
    if (parsed.profile) {
      var key = profile.apiKey;                 // keep the local key, never take one from a file
      Object.keys(parsed.profile).forEach(function (k) {
        if (k !== "apiKey") profile[k] = parsed.profile[k];
      });
      profile.apiKey = key;
      saveProfile();
    }
    day = loadDay(viewKey);
    return n;
  }

  /* ------------------------------------------------------------------ *
   * events
   * ------------------------------------------------------------------ */

  $("#prevDay").addEventListener("click", function () { openDay(shiftKey(viewKey, -1)); });
  $("#nextDay").addEventListener("click", function () {
    if (viewKey !== today) openDay(shiftKey(viewKey, 1));
  });
  $("#todayBtn").addEventListener("click", function () { openDay(today); });

  $("#settingsBtn").addEventListener("click", function () {
    tab = tab === "settings" ? "today" : "settings";
    render();
  });

  $("#tabs").addEventListener("click", function (ev) {
    var b = ev.target.closest("button[data-tab]");
    if (!b) return;
    tab = b.dataset.tab;
    render();
  });

  function doLog() {
    var box = $("#mealText");
    var text = box.value.trim();
    if (!text || busy) return;
    busy = true;
    $("#logErr").hidden = true;
    render();
    parseMeal(text).then(function (items) {
      day.entries = day.entries.concat(items);
      box.value = "";
      busy = false;
      persist();
    }).catch(function (err) {
      busy = false;
      render();
      var e = $("#logErr");
      e.textContent = err.message || "Something went wrong.";
      e.hidden = false;
    });
  }

  $("#logBtn").addEventListener("click", doLog);
  $("#mealText").addEventListener("keydown", function (ev) {
    if (ev.key === "Enter" && (ev.metaKey || ev.ctrlKey)) doLog();
  });

  $("#favorites").addEventListener("click", function (ev) {
    if (ev.target.closest("#moreFav")) {
      favOpen = !favOpen;
      favQuery = "";
      renderFavorites();
      if (favOpen) {
        var s = $("#favSearch");
        if (s) s.scrollIntoView({ block: "nearest" });
      }
      return;
    }
    var b = ev.target.closest("[data-fav]");
    if (!b) return;
    var idx = Number(b.dataset.fav);
    var f = profile.favorites[idx];
    if (!f) return;
    var item = {
      label: f.label, cal: f.cal, protein: f.protein, carb: f.carb, fat: f.fat, fiber: f.fiber,
      id: Date.now() + "-f", ts: Date.now()
    };
    f.uses = (f.uses || 0) + 1;
    saveProfile();
    day.entries.push(item);
    favOpen = false;
    favQuery = "";
    persist();
  });

  $("#favorites").addEventListener("input", function (ev) {
    if (ev.target.id !== "favSearch") return;
    favQuery = ev.target.value;
    var pos = ev.target.selectionStart;
    renderFavorites();
    var s = $("#favSearch");
    if (s) { s.focus(); try { s.setSelectionRange(pos, pos); } catch (e) {} }
  });

  $("#panel").addEventListener("click", function (ev) {
    var t = ev.target;
    var b;

    if ((b = t.closest("button[data-del]"))) {
      var id = b.dataset.del;
      day.entries = day.entries.filter(function (e) { return String(e.id) !== id; });
      persist();
      return;
    }

    if ((b = t.closest("button[data-pin]"))) {
      var pid = b.dataset.pin;
      var entry = day.entries.filter(function (e) { return String(e.id) === pid; })[0];
      if (!entry) return;
      var at = -1;
      profile.favorites.forEach(function (f, i) { if (f.label === entry.label) at = i; });
      if (at >= 0) profile.favorites.splice(at, 1);
      else profile.favorites.push({
        label: entry.label, short: shortName(entry.label),
        cal: entry.cal, protein: entry.protein,
        carb: entry.carb, fat: entry.fat, fiber: entry.fiber,
        uses: 0, archived: false
      });
      saveProfile();
      render();
      return;
    }

    if ((b = t.closest("button[data-unfav]"))) {
      profile.favorites.splice(Number(b.dataset.unfav), 1);
      saveProfile();
      render();
      return;
    }

    if ((b = t.closest("button[data-arch]"))) {
      var fa = profile.favorites[Number(b.dataset.arch)];
      if (fa) { fa.archived = !fa.archived; saveProfile(); render(); }
      return;
    }

    /* ---- combining several tape lines into one named item ---- */

    if (t.id === "combineBtn") {
      combining = true;
      combineSel = {};
      comboName = "";
      render();
      return;
    }

    if (t.id === "comboCancel") {
      combining = false;
      combineSel = {};
      comboName = "";
      render();
      return;
    }

    if ((b = t.closest("[data-pick]"))) {
      var pid = b.dataset.pick;
      if (combineSel[pid]) delete combineSel[pid]; else combineSel[pid] = true;
      render();
      var nameBox = $("#comboName");
      if (nameBox) nameBox.value = comboName;
      return;
    }

    if (t.id === "comboSave") {
      var nm = comboName.trim();
      var picked = day.entries.filter(function (e) { return combineSel[e.id]; });
      if (picked.length < 2 || !nm) return;

      var tot = sum(picked);
      var first = day.entries.indexOf(picked[0]);
      var merged = {
        label: nm,
        cal: r1(tot.cal), protein: r1(tot.protein), carb: r1(tot.carb),
        fat: r1(tot.fat), fiber: r1(tot.fiber),
        id: Date.now() + "-c", ts: Date.now(),
        parts: picked.map(function (e) { return e.label; })
      };

      /* replace the picked lines with the single combined one, in place */
      day.entries = day.entries.filter(function (e) { return !combineSel[e.id]; });
      day.entries.splice(Math.max(first, 0), 0, merged);

      var already = -1;
      profile.favorites.forEach(function (f, i) { if (f.label === nm) already = i; });
      var fav = {
        label: nm, short: shortName(nm),
        cal: merged.cal, protein: merged.protein, carb: merged.carb,
        fat: merged.fat, fiber: merged.fiber,
        uses: 0, archived: false, parts: merged.parts
      };
      if (already >= 0) profile.favorites[already] = fav;
      else profile.favorites.push(fav);
      saveProfile();

      combining = false;
      combineSel = {};
      comboName = "";
      persist();
      return;
    }

    /* the × must be tested before the row it sits inside */
    if ((b = t.closest("button[data-clear]"))) {
      var cp = String(b.dataset.clear).split("|");
      var cd = loadDay(cp[1]);
      cd[cp[0]] = null;
      saveDay(cp[1], cd);
      if (cp[1] === viewKey) day = cd;
      if (bodySel[cp[0]] === cp[1]) bodySel[cp[0]] = null;
      render();
      return;
    }

    /* tapping a chart point, or a row in the list under it */
    if ((b = t.closest("[data-pt]"))) {
      var parts = String(b.getAttribute("data-pt")).split("|");
      bodySel[parts[0]] = bodySel[parts[0]] === parts[1] ? null : parts[1];
      render();
      return;
    }

    if ((b = t.closest("button[data-standing]"))) {
      profile.standing.splice(Number(b.dataset.standing), 1);
      saveProfile();
      render();
      return;
    }

    if ((b = t.closest("button[data-export]"))) {
      dumpKind = b.dataset.export;
      dump = buildExport(dumpKind);
      render();
      if (!dump) {
        $("#panel").insertAdjacentHTML("beforeend", '<div class="err">Nothing to export yet.</div>');
      }
      return;
    }

    if (t.id === "copyDump") {
      navigator.clipboard.writeText(dump).then(function () {
        t.textContent = "Copied";
        setTimeout(function () { t.textContent = "Copy"; }, 2000);
      }).catch(function () {
        t.textContent = "Select the text below";
      });
      return;
    }

    if (t.id === "downloadDump") {
      try {
        var ext = dumpKind === "json" ? "json" : "csv";
        var blob = new Blob([dump], { type: ext === "json" ? "application/json" : "text/csv" });
        var url = URL.createObjectURL(blob);
        var a = document.createElement("a");
        a.href = url;
        a.download = "tote-board-" + dumpKind + "-" + today + "." + ext;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
      } catch (e) {
        t.textContent = "Blocked — use Copy";
      }
      return;
    }

    if (t.id === "restoreBtn") {
      var box = $("#restoreBox");
      var msg = $("#restoreMsg");
      try {
        var n = restoreFrom(box.value);
        box.value = "";
        render();
        $("#restoreMsg").innerHTML = '<div class="ok">Restored ' + n + (n === 1 ? " day." : " days.") + "</div>";
      } catch (e) {
        msg.innerHTML = '<div class="err">That does not look like a full backup. ' +
                        "Paste the whole JSON, starting with {.</div>";
      }
      return;
    }

    if (t.id === "saveBody") {
      var wv = parseFloat($("#weightIn").value);
      var sv = parseFloat($("#waistIn").value);
      day.weight = isNaN(wv) ? null : wv;
      day.waist = isNaN(sv) ? null : sv;
      persist();
      return;
    }
  });

  $("#panel").addEventListener("input", function (ev) {
    if (ev.target.id !== "comboName") return;
    comboName = ev.target.value;
    var btn = $("#comboSave");
    if (btn) {
      var n = day.entries.filter(function (e) { return combineSel[e.id]; }).length;
      btn.disabled = n < 2 || !comboName.trim();
    }
  });

  $("#panel").addEventListener("change", function (ev) {
    var t = ev.target;
    if (t.dataset && t.dataset.profile) {
      profile[t.dataset.profile] = Number(t.value) || 0;
      saveProfile();
      renderBoard();
      $("#goalLine").textContent =
        (day.weight != null ? day.weight + " → " : "") + profile.goalWeight + " lb, slowly";
      return;
    }
    if (t.dataset && t.dataset.favname) {
      var fe = profile.favorites[Number(t.dataset.favname)];
      if (fe) {
        var nm = t.value.trim();
        fe.short = nm || shortName(fe.label);
        saveProfile();
        renderFavorites();
      }
      return;
    }
    if (t.id === "apiKeyIn") { profile.apiKey = t.value.trim(); saveProfile(); return; }
    if (t.id === "modelIn")  { profile.model = t.value; saveProfile(); return; }
  });

  /* Roll over to the new day if the page is left open overnight. */
  document.addEventListener("visibilitychange", function () {
    if (document.visibilityState !== "visible") return;
    var now = keyOf(new Date());
    if (now !== today) {
      today = now;
      openDay(today);
    }
  });

  if ("serviceWorker" in navigator) {
    window.addEventListener("load", function () {
      navigator.serviceWorker.register("sw.js").catch(function () { /* offline is a bonus, not a requirement */ });
    });
  }

  openDay(today);
})();
