# Adult League schedule & scores

Reads the league's Google Sheet and shows the schedule, posted scores, and
standings. It can be published two ways from the same parsing code:

- **Static site on GitHub Pages** (`build.py`): free, works with a custom domain,
  never sleeps, and loads instantly. The page reads the sheet live in the
  browser, so new scores show up as soon as someone reloads.
- **Streamlit app** (`app.py`): the original version. Reads the sheet live.

The sheet must be shared **"Anyone with the link can view."**

## Static site

### One-time setup

1. Merge this into `main`.
2. On GitHub, go to **Settings → Pages → Build and deployment → Source** and pick
   **GitHub Actions**.
3. Open the **Actions** tab, choose **Publish site**, and click **Run workflow**
   (or push any commit to `main`). The site appears at
   `https://mhendri.github.io/basketball/`.

**Custom domain:** under **Settings → Pages → Custom domain**, enter the domain.
Then add the DNS record GitHub shows you (a `CNAME` pointing at
`mhendri.github.io` for a subdomain like `league.example.com`).

### How it works

`build.py` writes one self-contained page, `_site/index.html`. When someone
opens it, the page downloads the sheet as CSV straight from Google and parses it
with `web/league.js`, a line-for-line port of `league.py`. `web/app.js` then
renders the same HTML as the render functions in `app.py`, so the two versions
look the same.

- **No update delay.** Each visit reads the sheet, and an open page re-reads it
  every 5 minutes (the Streamlit app also caches for 5 minutes). **Refresh now**
  at the bottom reads it right away.
- **Backup copy.** The build also embeds a copy of the data. If the sheet can't
  be reached, the page shows that copy with a notice saying how old it is. The
  workflow refreshes the copy once a day and on every push to `main`.
- **Off-season pause.** GitHub turns off scheduled workflows in a repo with no
  activity for 60 days. That only stops the daily backup refresh; the live page
  keeps working. To turn it back on, go to **Actions → Publish site → Enable
  workflow**.
- **Changing the parser.** `league.py` and `web/league.js` must parse the same
  way. Change both together.

### New season or new sheet

No code change needed. Under **Settings → Secrets and variables → Actions →
Variables**, set `LEAGUE_SHEET_URL` to the new sheet's link. Set `LEAGUE_TZ` too
if the league isn't in `America/New_York`. Then run the workflow. The sheet
link is baked into the page, so the page keeps reading the old sheet until the
workflow runs.

### Build and preview locally

```bash
pip install requests tzdata
python build.py                      # live sheet -> _site/index.html
python build.py --source league.csv  # or a local CSV export of the sheet
```

A page built from a local CSV doesn't read anything live unless you give it a
URL with `--live-url` (for example a local server serving the CSV).

Open `_site/index.html` in a browser. Two URL parameters help with checking:

- `?team=Kaplan` opens the page filtered to one team. Picking a team updates
  the URL, so a filtered link can be shared.
- `?now=2026-10-01T20:45` shows the page as it would look at that moment.

## Streamlit app

```bash
pip install -r requirements.txt
streamlit run app.py
```

Environment overrides: `LEAGUE_SHEET_URL` (sheet link or local CSV path),
`LEAGUE_TZ`, and `LEAGUE_NOW` (ISO datetime, to preview the app as of a given
moment).

## Files

| Path | What it is |
| --- | --- |
| `league.py` | Loading and parsing the sheet, and computing standings. Shared by both versions |
| `build.py` | Builds the static site |
| `web/` | The static page: HTML template, styles, the sheet parser (`league.js`) and rendering (`app.js`) |
| `.github/workflows/pages.yml` | Builds and publishes the site on push to `main` and daily |
| `app.py`, `.streamlit/`, `requirements.txt` | The Streamlit app |

The parser looks for a row of dates (like `9/8`) with game times (like `8:30`)
in the first column, division tables with W–L records, and a `Scores` block
below. Standings are computed from posted scores, except that the sheet's own
W–L column is used when it isn't behind the scores.
