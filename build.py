"""
Build the static site: one self-contained page. In the browser the page reads
the league sheet itself every few minutes (web/league.js is a port of
league.py's parser), so scores show up without a rebuild. The copy of the data
embedded here is what the page shows if the sheet can't be reached.

Each league in leagues.json gets a page: the first at the site root, the rest
at /<slug>/, with a switcher between them.

Run:
    pip install requests tzdata
    python build.py                              # every league -> _site/
    python build.py --source league.csv --out /tmp/site   # one page from one sheet
    python build.py --source league.csv --live-url http://localhost:8000/league.csv

Uses the same LEAGUE_TZ override as the Streamlit app.
Exits non-zero, without writing anything, if any sheet can't be read or has
no schedule, so a bad fetch never replaces a good published site.
"""
from __future__ import annotations

import argparse
import html
import json
import sys
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path

from league import TZ, League, csv_url, load_rows, parse_league, standings

ROOT = Path(__file__).resolve().parent
WEB = ROOT / "web"
CONFIG = ROOT / "leagues.json"


@dataclass
class Site:
    slug: str           # "" for the site root, else the page lives at /<slug>/
    name: str           # label in the league switcher
    sheet: str          # Google Sheets link or local CSV path
    title: str = ""     # shown instead of the title found in the sheet
    season: str = ""    # shown instead of the season found in the sheet
    home: bool = True   # mark the second team in each matchup as home


def load_config(path: Path = CONFIG) -> list[Site]:
    sites = [Site(**x) for x in json.loads(path.read_text(encoding="utf-8"))["leagues"]]
    slugs = [s.slug for s in sites]
    if not sites or slugs[0] != "" or "" in slugs[1:] or len(set(slugs)) != len(slugs):
        sys.exit(f"{path.name}: the first league needs slug \"\" and the others unique slugs.")
    return sites


def nav_html(sites: list[Site], here: Site) -> str:
    if len(sites) < 2:
        return ""
    up = "../" if here.slug else ""
    links = "".join(
        f'<a href="{html.escape((up + (s.slug + "/" if s.slug else "")) or "./")}"'
        + (' aria-current="page"' if s is here else "") + f">{html.escape(s.name)}</a>"
        for s in sites)
    return f'<nav class="leagues" aria-label="Leagues">{links}</nav>'


def league_data(lg: League, fetched: datetime, source: str, live: str | None = None,
                override: dict | None = None, home: bool = True) -> dict:
    index = {id(r): i for i, r in enumerate(lg.results)}
    hm = lambda t: t.strftime("%H:%M") if t else None  # noqa: E731
    return {
        "title": lg.title,
        "season": lg.season,
        "tz": TZ.key,
        "fetched": fetched.isoformat(timespec="minutes"),
        "sheet": source if source.startswith("http") else None,
        "csv": live,  # where the page reads the sheet live; None turns that off
        "home": home,  # mark the home team (listed second in the sheet)
        "override": override or {},  # title/season from leagues.json, kept over live data
        "teams": lg.teams,
        "games": [dict(date=g.date.isoformat(), time=hm(g.time), kind=g.kind, label=g.label,
                       t1=g.t1, t2=g.t2, stage=g.stage,
                       result=index[id(g.result)] if g.result else None) for g in lg.games],
        "results": [dict(date=r.date.isoformat(), time=hm(r.time), t1=r.t1, p1=r.p1,
                         t2=r.t2, p2=r.p2, note=r.note) for r in lg.results],
        "notes": {d.isoformat(): n for d, n in sorted(lg.notes.items())},
        "standings": [[div, rows] for div, rows in standings(lg).items()],
    }


def render_page(lg: League, data: dict, nav: str = "") -> str:
    # "<" is escaped so nothing in the sheet can close the <script> block early
    blob = json.dumps(data, ensure_ascii=False, separators=(",", ":")).replace("<", "\\u003c")
    subtitle = f"{lg.season} schedule and scores" if lg.season else "Schedule and scores"
    page = (WEB / "index.html").read_text(encoding="utf-8")
    for key, value in (
        ("{{PAGE_TITLE}}", html.escape(f"{lg.title} {subtitle.lower()}")),
        ("{{NAV}}", nav),
        ("{{TITLE}}", html.escape(lg.title)),
        ("{{SUBTITLE}}", html.escape(subtitle)),
        ("/*STYLE*/", (WEB / "style.css").read_text(encoding="utf-8")),
        ("/*SCRIPT*/", "\n".join((WEB / f).read_text(encoding="utf-8") for f in ("league.js", "app.js"))),
        ("{{DATA}}", blob),  # last, so sheet text is never scanned for placeholders
    ):
        page = page.replace(key, value)
    return page


def build_page(site: Site, sites: list[Site], live_url: str | None = None) -> tuple[str, str]:
    live = live_url or (csv_url(site.sheet) if site.sheet.startswith("http") else None)
    if live == "none":
        live = None
    try:
        rows = load_rows(site.sheet)
    except Exception as ex:
        sys.exit(f"{site.name}: couldn't read the sheet. {ex} Nothing was published.")
    fetched = datetime.now(TZ)
    lg = parse_league(rows, fetched.date())
    if not lg.games and not lg.results:
        sys.exit(f"{site.name}: couldn't find a schedule in the sheet. It needs a row of dates (like 9/8) "
                 "with game times (like 8:30) in the first column. Nothing was published.")
    override = {k: v for k, v in (("title", site.title), ("season", site.season)) if v}
    lg.title, lg.season = override.get("title", lg.title), override.get("season", lg.season)
    page = render_page(lg, league_data(lg, fetched, site.sheet, live, override, site.home), nav_html(sites, site))
    summary = (f"{lg.title} {lg.season}, {len(lg.games)} schedule entries, {len(lg.results)} scores, "
               f"{len(lg.teams)} teams ({len(page) // 1024} KB)" + (f", reads {live} live" if live else ", no live reading"))
    return page, summary


def main(argv: list[str] | None = None) -> None:
    ap = argparse.ArgumentParser(description="Build the static league site.")
    ap.add_argument("--source", help="build one page from this Google Sheets link or local CSV path "
                                     "instead of every league in leagues.json")
    ap.add_argument("--config", default=CONFIG, type=Path, help="list of leagues (default: leagues.json)")
    ap.add_argument("--out", default=ROOT / "_site", type=Path, help="output directory")
    ap.add_argument("--live-url", help="with --source: CSV the page reads live (default: the sheet's "
                                       "CSV export; 'none' to turn live reading off)")
    args = ap.parse_args(argv)

    sites = [Site("", "League", args.source)] if args.source else load_config(args.config)
    # Read every sheet before writing anything, so one bad sheet publishes nothing
    pages = [(s, *build_page(s, sites, args.live_url if args.source else None)) for s in sites]
    for site, page, summary in pages:
        path = args.out / site.slug / "index.html"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(page, encoding="utf-8")
        print(f"Built {path}: {summary}")


if __name__ == "__main__":
    main()
