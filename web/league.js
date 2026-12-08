// League sheet parsing and standings, ported line for line from league.py so
// the page can read the sheet live in the browser. Keep the two in step: the
// parity tests compare them on real and mangled copies of the sheet.
// Works in the browser (global LeagueParser) and in Node (require).
const LeagueParser = (() => {
"use strict";

const DATE_RE = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/;
const TIME_RE = /^(\d{1,2}):(\d{2})\s*([ap])?\.?m?\.?$/i;
const SEP_RE = /\s+(?:vs?\.?|versus|@)\s+/i;
const SEP_RE_ALL = /\s+(?:vs?\.?|versus|@)\s+/gi;
const NO_GAME_RE = /\bno\s+games?\b/i;
const TBD_RE = /\b(tbd|tba|playoffs?|semis?|finals?|championship)\b/i;
const SCORE_RE = /^(.*?\S)\s*[-:]?\s+(\d{1,3})$/;
const RECORD_RE = /^(\d+)\s*[-–]\s*(\d+)$/;
const DIV_RE = /^(division|div\.?)\s+\S+$/i;
const STANDINGS_RE = /^standings?$/i;
const SCORES_RE = /^(?:scores?|results?)$/i;
// Python's str.split() whitespace, so cells are cleaned the same way
const PY_SPACE = /[\t\n\v\f\r\x1c-\x1f \x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+/;

// Python's str.strip(): unlike String.trim(), it keeps U+FEFF
const PY_STRIP = new RegExp(`^${PY_SPACE.source}|${PY_SPACE.source}$`, "g");
const pyStrip = (s) => s.replace(PY_STRIP, "");

class SheetError extends Error {}

// ------------------------------------------------------------------ csv
// Python's csv.reader (excel dialect, non-strict), fed one line at a time
// like io.StringIO, so odd quoting splits the same way.
function parseCsv(text) {
  const rows = [];
  let fields = [], field = "", state = "start_record", fieldLen = 0;
  const save = () => { fields.push(field); field = ""; fieldLen = 0; };
  const add = (c) => { field += c; fieldLen++; };
  const EOL = null;
  function step(c) {
    const nl = c === "\n" || c === "\r";
    switch (state) {
      case "start_record":
        if (c === EOL) return;                       // empty line -> []
        if (nl) { state = "eat_crnl"; return; }
        state = "start_field";
        // falls through
      case "start_field":
        if (nl || c === EOL) { save(); state = c === EOL ? "start_record" : "eat_crnl"; }
        else if (c === '"') state = "in_quoted_field";
        else if (c === ",") save();
        else { add(c); state = "in_field"; }
        return;
      case "in_field":
        if (nl || c === EOL) { save(); state = c === EOL ? "start_record" : "eat_crnl"; }
        else if (c === ",") { save(); state = "start_field"; }
        else add(c);
        return;
      case "in_quoted_field":
        if (c === EOL) return;
        if (c === '"') state = "quote_in_quoted_field";
        else add(c);
        return;
      case "quote_in_quoted_field":
        if (c === '"') { add(c); state = "in_quoted_field"; }
        else if (c === ",") { save(); state = "start_field"; }
        else if (nl || c === EOL) { save(); state = c === EOL ? "start_record" : "eat_crnl"; }
        else { add(c); state = "in_field"; }
        return;
      case "eat_crnl":
        if (nl) return;
        if (c === EOL) { state = "start_record"; return; }
        throw new SheetError("new-line character seen in unquoted field");
    }
  }
  const lines = text.match(/[^\n]*\n|[^\n]+$/g) || [];
  for (const line of lines) {
    for (const c of line) step(c);
    step(EOL);
    if (state === "start_record") { rows.push(fields); fields = []; }
  }
  if (fieldLen !== 0 || state === "in_quoted_field") { save(); rows.push(fields); }
  return rows;
}

function cleanRows(text) {
  return parseCsv(text).map((r) => r.map((c) => c.replace(/\xa0/g, " ").split(PY_SPACE).filter(Boolean).join(" ")));
}

// --------------------------------------------------------------- difflib
// difflib.SequenceMatcher(None, a, b).ratio(), including its autojunk rule.
function ratio(a, b) {
  a = [...a]; b = [...b];  // code points, like Python strings
  const b2j = new Map();
  b.forEach((ch, j) => { if (!b2j.has(ch)) b2j.set(ch, []); b2j.get(ch).push(j); });
  if (b.length >= 200) {
    const ntest = Math.floor(b.length / 100) + 1;
    for (const [ch, idxs] of [...b2j]) if (idxs.length > ntest) b2j.delete(ch);
  }
  function longest(alo, ahi, blo, bhi) {
    let besti = alo, bestj = blo, bestsize = 0, j2len = new Map();
    for (let i = alo; i < ahi; i++) {
      const next = new Map();
      for (const j of b2j.get(a[i]) || []) {
        if (j < blo) continue;
        if (j >= bhi) break;
        const k = (j2len.get(j - 1) || 0) + 1;
        next.set(j, k);
        if (k > bestsize) { besti = i - k + 1; bestj = j - k + 1; bestsize = k; }
      }
      j2len = next;
    }
    while (besti > alo && bestj > blo && a[besti - 1] === b[bestj - 1]) { besti--; bestj--; bestsize++; }
    while (besti + bestsize < ahi && bestj + bestsize < bhi && a[besti + bestsize] === b[bestj + bestsize]) bestsize++;
    return [besti, bestj, bestsize];
  }
  let matches = 0;
  const queue = [[0, a.length, 0, b.length]];
  while (queue.length) {
    const [alo, ahi, blo, bhi] = queue.pop();
    const [i, j, k] = longest(alo, ahi, blo, bhi);
    if (k) {
      matches += k;
      if (alo < i && blo < j) queue.push([alo, i, blo, j]);
      if (i + k < ahi && j + k < bhi) queue.push([i + k, ahi, j + k, bhi]);
    }
  }
  const len = a.length + b.length;
  return len ? (2 * matches) / len : 1;
}

// difflib.get_close_matches(word, possibilities, n=1, cutoff)
function closeMatch(word, possibilities, cutoff) {
  let best = null;
  for (const x of possibilities) {
    const s = ratio(x, word);
    if (s >= cutoff && (!best || s > best[0] || (s === best[0] && x > best[1]))) best = [s, x];
  }
  return best ? best[1] : null;
}

// ---------------------------------------------------------------- parsing
const cell = (rows, r, c) => (r < rows.length && c < rows[r].length ? rows[r][c] : "");
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\\/-]/g, "\\$&");

function resolveTeam(name, teams) {
  const n = pyStrip(name).toLowerCase();
  if (!n) return null;
  const lower = new Map();
  for (const t of teams) lower.set(t.toLowerCase(), t);
  if (lower.has(n)) return lower.get(n);
  const pref = [...n].length >= 3 ? teams.filter((t) => t.toLowerCase().startsWith(n)) : [];
  if (pref.length === 1) return pref[0];
  const close = closeMatch(n, [...lower.keys()], 0.8);
  return close === null ? null : lower.get(close);
}

function teamsInText(text, teams) {
  const hits = [];
  for (const t of teams) {
    const m = new RegExp(`\\b${escapeRe(t)}\\b`, "i").exec(text);
    if (m) hits.push([m.index, t]);
  }
  hits.sort((x, y) => x[0] - y[0] || (x[1] < y[1] ? -1 : x[1] > y[1] ? 1 : 0));
  return hits.map((h) => h[1]);
}

// re.split(SEP_RE, v, maxsplit=1)
function splitOnce(v) {
  const m = SEP_RE.exec(v);
  return m ? [v.slice(0, m.index), v.slice(m.index + m[0].length)] : [v];
}

const pad = (n, w) => String(n).padStart(w, "0");
const isLeap = (y) => y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
function isoDate(y, mo, d) {  // datetime.date(), which rejects impossible dates
  const days = [31, isLeap(y) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (y < 1 || y > 9999 || mo < 1 || mo > 12 || d < 1 || d > days[mo - 1]) {
    throw new SheetError(`Not a real date: ${mo}/${d}/${y}`);
  }
  return `${pad(y, 4)}-${pad(mo, 2)}-${pad(d, 2)}`;
}
function hhmm(h, mi) {        // datetime.time()
  if (h > 23 || mi > 59) throw new SheetError(`Not a real time: ${h}:${mi}`);
  return `${pad(h, 2)}:${pad(mi, 2)}`;
}

// today: league-local date as "YYYY-MM-DD" (used only when the sheet has no year)
function parseLeague(rows, today) {
  const todayYear = +today.slice(0, 4), todayMonth = +today.slice(5, 7);

  // Title / season
  let title = "League schedule";
  outer: for (const r of rows.slice(0, 10)) for (const c of r) if (/[A-Za-z]{3}/.test(c)) { title = c; break outer; }
  const sm = /\b(Fall|Autumn|Spring|Summer|Winter)\s+(\d{4})/i.exec(title);
  const season = sm ? sm[0] : "";
  const name = title.split(season).join("").replace(/\bschedules?\b/gi, "").replace(/^[ \-–:]+|[ \-–:]+$/g, "") || title;
  const yearM = /\b(20\d{2})\b/.exec(title);

  // Divisions + official W-L
  const divisions = new Map(), records = new Map();
  function teamTable(r, c) {
    const teams = [];
    let rr = r + 1;
    while (cell(rows, rr, c)) {
      const t = cell(rows, rr, c);
      teams.push(t);
      const rec = RECORD_RE.exec(cell(rows, rr, c + 1));
      if (rec) records.set(t, [+rec[1], +rec[2]]);
      rr++;
    }
    return teams;
  }
  rows.forEach((row, r) => row.forEach((v, c) => {
    if (DIV_RE.test(v)) divisions.set(v, teamTable(r, c));
  }));
  if (!divisions.size) {  // no divisions: a single "Standings" table listing the teams
    rows.forEach((row, r) => row.forEach((v, c) => {
      if (STANDINGS_RE.test(v) && !divisions.size) {
        const teams = teamTable(r, c);
        if (teams.length) divisions.set("Standings", teams);
      }
    }));
  }
  const known = [...divisions.values()].flat();  // filled from the grid below if empty

  // Date header rows (2+ date cells, above the Scores block)
  let scoreAnchor = rows.findIndex((row) => row.some((c) => SCORES_RE.test(c)));
  if (scoreAnchor < 0) scoreAnchor = rows.length;
  const headers = [];
  for (let r = 0; r < scoreAnchor; r++) {
    const cols = [];
    rows[r].forEach((v, c) => { const m = DATE_RE.exec(v); if (m) cols.push([c, m]); });
    if (cols.length >= 2) headers.push([r, cols]);
  }
  if (!known.length) {  // no team tables filled in yet: use the names paired side by side in the grid
    const lower = new Set();
    for (const [r, cols] of headers) {
      const minCol = Math.min(...cols.map(([c]) => c));
      for (let rr = r + 1; rr < rows.length && rows[rr].some((v, c) => c < minCol && TIME_RE.test(v)); rr++) {
        for (const [c] of cols) {
          const v = cell(rows, rr, c), w = cols.some(([k]) => k === c + 1) ? "" : cell(rows, rr, c + 1);
          if (v && w && ![NO_GAME_RE, SEP_RE, TBD_RE].some((rx) => rx.test(v) || rx.test(w))) {
            for (const t of [v, w]) {
              if (!lower.has(t.toLowerCase())) { lower.add(t.toLowerCase()); known.push(t); }
            }
          }
        }
      }
    }
  }
  const startMonth = headers.length ? +headers[0][1][0][1][1] : todayMonth;
  // No year in the title: a season starting in a month more than half a year
  // after today's began last year (a Nov-Feb season seen in January)
  const baseYear = yearM ? +yearM[1] : todayYear - (startMonth - todayMonth > 6 ? 1 : 0);

  function toDate(dm) {
    const mo = +dm[1], dy = +dm[2], yr = dm[3];
    const y = yr ? +yr + (yr.length === 2 ? 2000 : 0) : baseYear + (mo < startMonth ? 1 : 0);
    return isoDate(y, mo, dy);
  }
  const gameish = (v) => Boolean(v) &&
    (NO_GAME_RE.test(v) || SEP_RE.test(v) || TBD_RE.test(v) || teamsInText(v, known).length >= 2);
  // The game in a date's column, either "A vs B" in one cell or A and B in
  // that cell and the one to its right.
  function slotText(x, c, cols) {
    const v = cell(rows, x, c);
    const w = cols.some(([k]) => k === c + 1) ? "" : cell(rows, x, c + 1);
    if (v && w && !gameish(v)) {
      const a = resolveTeam(v, known), b = resolveTeam(w, known);
      if (a && b && a !== b) return `${v} vs ${w}`;
    }
    return v;
  }

  const games = [], notes = new Map(), slotTimes = [];
  const notesFor = (d) => { if (!notes.has(d)) notes.set(d, []); return notes.get(d); };
  for (const [r, cols] of headers) {
    let stage = "";
    const blockRows = [];
    let rr = r + 1;
    while (cols.some(([c]) => gameish(slotText(rr, c, cols)))) { blockRows.push(rr); rr++; }
    if (blockRows.some((x) => cols.some(([c]) => /playoff/i.test(slotText(x, c, cols))))) stage = "Playoffs";
    const minCol = Math.min(...cols.map(([c]) => c));
    blockRows.forEach((x, slot) => {
      const label = rows[x].find((v, c) => c < minCol && TIME_RE.test(v));
      let t;
      if (label) {
        const tm = TIME_RE.exec(label);
        const h = +tm[1], mi = +tm[2], ap = (tm[3] || "p").toLowerCase();
        t = hhmm((h % 12) + (ap === "p" ? 12 : 0), mi);
        if (slotTimes.length <= slot) slotTimes.push(t);
      } else {
        t = slot < slotTimes.length ? slotTimes[slot] : null;
      }
      for (const [c, dm] of cols) {
        const v = slotText(x, c, cols);
        if (!v) continue;
        const d = toDate(dm);
        if (NO_GAME_RE.test(v)) { games.push({ date: d, time: t, kind: "off", label: v, t1: null, t2: null, stage }); continue; }
        const parts = splitOnce(v);
        const pair = parts.length === 2 ? parts.map((p) => resolveTeam(p, known)) : teamsInText(v, known);
        if (pair.length === 2 && pair.every(Boolean) && pair[0] !== pair[1]) {
          games.push({ date: d, time: t, kind: "game", label: v, t1: pair[0], t2: pair[1], stage });
        } else if (gameish(v)) {
          games.push({ date: d, time: t, kind: "tbd", label: v.replace(SEP_RE_ALL, " vs "), t1: null, t2: null, stage });
        } else {
          notesFor(d).push(v);
        }
      }
    });
    // footnote rows directly under the grid
    while (cols.some(([c]) => cell(rows, rr, c))) {
      const texts = cols.filter(([c]) => cell(rows, rr, c))
        .map(([c, dm]) => [dm, pyStrip(cell(rows, rr, c).replace(/^[* ]+|[* ]+$/g, ""))]);
      const first = (texts.find(([, t]) => t) || [null, ""])[1];
      for (const [dm, t] of texts) {
        const note = t || first;
        if (note && !notesFor(toDate(dm)).includes(note)) notesFor(toDate(dm)).push(note);
      }
      rr++;
    }
  }

  // Scores
  const results = [];
  let cur = null;
  for (const row of rows.slice(scoreAnchor + 1)) {
    const dv = row.find((v) => DATE_RE.test(v));
    if (dv !== undefined) cur = toDate(DATE_RE.exec(dv));
    const pts = [];
    row.forEach((v, i) => { const m = SCORE_RE.exec(v); if (m && !DATE_RE.test(v)) pts.push([i, m]); });
    if (cur && pts.length >= 2) {
      const [[i1, a], [i2, b]] = pts;
      const extra = row.filter((v, i) => v && i !== i1 && i !== i2 && !DATE_RE.test(v)).join(" ");
      const t1 = resolveTeam(a[1], known) || a[1];
      const t2 = resolveTeam(b[1], known) || b[1];
      const res = { date: cur, time: null, t1, p1: +a[2], t2, p2: +b[2], note: extra };
      for (const g of games) {
        if (g.kind === "game" && g.date === cur && !g.result &&
            new Set([g.t1, g.t2]).size === new Set([t1, t2]).size &&
            [g.t1, g.t2].every((t) => t === t1 || t === t2) && [t1, t2].every((t) => t === g.t1 || t === g.t2)) {
          g.result = res;
          res.time = g.time;
          break;
        }
      }
      results.push(res);
    }
  }

  if (!divisions.size) {  // fallback: one table of every team seen
    const seen = new Set();
    for (const g of games) if (g.kind === "game") { seen.add(g.t1); seen.add(g.t2); }
    for (const r of results) { seen.add(r.t1); seen.add(r.t2); }
    divisions.set("Standings", [...seen].sort(cmp));
  }

  games.sort((x, y) => cmp(x.date, y.date) || cmp(x.time || "00:00", y.time || "00:00"));
  const teams = [...new Set([...divisions.values()].flat())].sort(cmp);
  return { title: name, season, divisions, records, games, results, notes, teams };
}

function cmp(a, b) { return a < b ? -1 : a > b ? 1 : 0; }

// ---------------------------------------------------------------- standings
function standings(lg) {
  const stats = new Map(lg.teams.map((t) => [t, { w: 0, l: 0, pf: 0, pa: 0, seq: [] }]));
  const byDate = lg.results.map((r, i) => [r, i]).sort((x, y) => cmp(x[0].date, y[0].date) || x[1] - y[1]).map((x) => x[0]);
  for (const r of byDate) {
    for (const [team, us, them] of [[r.t1, r.p1, r.p2], [r.t2, r.p2, r.p1]]) {
      const s = stats.get(team);
      if (!s) continue;
      s.pf += us; s.pa += them;
      s.seq.push(us > them ? "W" : "L");
      if (us > them) s.w++; else s.l++;
    }
  }
  const out = [];
  for (const [div, teams] of lg.divisions) {
    const rows = teams.map((t) => {
      const s = stats.get(t);
      let w = s.w, l = s.l;
      const rec = lg.records.get(t);
      if (rec && rec[0] + rec[1] >= w + l) [w, l] = rec;  // the sheet's W-L wins unless it's behind
      let streak = "";
      if (s.seq.length) {
        const last = s.seq[s.seq.length - 1];
        let n = 0;
        for (let i = s.seq.length - 1; i >= 0 && s.seq[i] === last; i--) n++;
        streak = `${last}${n}`;
      }
      return { team: t, w, l, pf: s.pf, pa: s.pa, diff: s.pf - s.pa, streak };
    });
    const pct = (x) => (x.w + x.l ? -(x.w / (x.w + x.l)) : 0);
    rows.sort((x, y) => pct(x) - pct(y) || y.diff - x.diff || cmp(x.team, y.team));
    if (rows.length) {
      const lw = rows[0].w, ll = rows[0].l;
      for (const x of rows) x.gb = ((lw - x.w) + (x.l - ll)) / 2;
    }
    out.push([div, rows]);
  }
  return out;
}

// The same shape build.py embeds (league_data), so the page renders either.
function leagueData(text, today) {
  const lg = parseLeague(cleanRows(text), today);
  const index = new Map(lg.results.map((r, i) => [r, i]));
  return {
    title: lg.title,
    season: lg.season,
    teams: lg.teams,
    games: lg.games.map((g) => ({
      date: g.date, time: g.time, kind: g.kind, label: g.label, t1: g.t1, t2: g.t2, stage: g.stage,
      result: g.result ? index.get(g.result) : null,
    })),
    results: lg.results.map(({ date, time, t1, p1, t2, p2, note }) => ({ date, time, t1, p1, t2, p2, note })),
    notes: Object.fromEntries([...lg.notes].sort((x, y) => cmp(x[0], y[0]))),
    standings: standings(lg),
  };
}

return { SheetError, parseCsv, cleanRows, ratio, resolveTeam, parseLeague, standings, leagueData };
})();

if (typeof module !== "undefined") module.exports = LeagueParser;
