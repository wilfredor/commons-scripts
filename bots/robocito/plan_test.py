#!/usr/bin/python3
"""Builds the plan for Robocito's test edits (Commons:Bots/Requests/Robocito (2)).

Task: {{Temperature}} and {{Elevation}} on Wilfredor's own photos that have
precise camera coordinates and lack them. Same templates, sources and format as
the 3,693 temperatures and 3,650 elevations already on the user's photos.

Rules checked here for every file, and the file is left out when one fails:
- own photo: the author field names the user and nobody else, and the file was
  uploaded by Wilfredor (the former account The Photographer was renamed);
- no {{Temperature}} or {{Elevation}} on the page yet;
- camera coordinates on the page, not 0 0, 90 or 180, and within 100 m of the
  camera GPS in the file and of the SDC coordinates of the point of view (P1259);
- elevation: SRTM 30 m at the camera coordinates;
- temperature, only for outdoor photos with a reliable time: the hourly
  observation nearest to the photo time, at most 40 minutes away, from the same
  station used for the user's other photos of that place, and within 15 °C of
  that day's median at the station.

Reads only; nothing is saved here.

    /usr/bin/python3 plan_test.py test_plan.json
"""
import datetime as dt
import json
import math
import re
import statistics
import sys
import time
from zoneinfo import ZoneInfo

import requests

API = "https://commons.wikimedia.org/w/api.php"
UA_WIKI = "Robocito/0.1 (https://commons.wikimedia.org/wiki/User:Robocito) python-requests"
UA_DATA = "commons-tools/0.1 python-requests"
REQUEST = "[[Commons:Bots/Requests/Robocito (2)]]"

NOAA_SOURCE = "NOAA National Centers for Environmental Information"
NOAA_PAGE = "https://www.ncei.noaa.gov/access/search/data-search/global-hourly?stations=%s"
SRTM_SOURCE = "SRTM 30 m elevation model (NASA)"
SRTM_PAGE = "https://lpdaac.usgs.gov/products/srtmgl1v003/"

LOWI = dict(station="11120099999", label="Innsbruck (LOWI)", tz="Europe/Vienna")
EDMO = dict(station="10864499999", label="Oberpfaffenhofen (EDMO)", tz="Europe/Berlin")
SVMC = dict(station="80407099999", label="La Chinita Intl (SVMC)", tz="America/Caracas")

# clock: how to read the photo time.
#   "America/Toronto": camera clock left on Quebec time while travelling (Z 7II, 2024 trip);
#   "gps": the UTC time written by the camera GPS, cross-checked with the camera clock.
ITEMS = [
    dict(pageid=145478983, temp=LOWI, clock="America/Toronto"),  # Hofgasse (Innsbruck), street
    dict(pageid=146463668, temp=EDMO, clock="America/Toronto"),  # Feldherrnhalle München13, square
    dict(pageid=25428166, temp=SVMC, clock="gps"),               # Venzuela flag, street
    dict(pageid=25152401, temp=SVMC, clock="gps"),               # Guard custody of the Virgen de la Chinita, procession
    dict(pageid=87605990, temp=None, why="interior"),            # Church in Recife downtown 2
    dict(pageid=145466492, temp=None, why="interior"),           # Antiquarium, Münchner Residenz
]

OWN_RE = re.compile(r"Creator:Wilfredo Rafael Rodr[ií]guez|User:Wilfredor\b|User:The Photographer\b")
NOT_OWN_RE = re.compile(r"derivative|User:(?!Wilfredor\b|The Photographer\b)", re.I)

wiki = requests.Session()
wiki.headers.update({"User-Agent": UA_WIKI})
data = requests.Session()
data.headers.update({"User-Agent": UA_DATA})


def api(**p):
    p.update(format="json", formatversion=2)
    r = wiki.get(API, params=p, timeout=60)
    r.raise_for_status()
    return r.json()


def metres(lat1, lon1, lat2, lon2):
    r = 6371000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(a))


def info_span(text):
    """Start and end of the {{Information}} call, and its top-level pipe positions."""
    m = re.search(r"\{\{\s*[Ii]nformation\s*\n?\s*\|", text)
    if not m:
        return None
    start = m.start()
    depth, link, i, pipes = 0, 0, start, []
    while i < len(text):
        two = text[i:i + 2]
        if two == "{{":
            depth += 1; i += 2; continue
        if two == "}}":
            depth -= 1; i += 2
            if depth == 0:
                return start, i, pipes
            continue
        if two == "[[":
            link += 1; i += 2; continue
        if two == "]]":
            link = max(0, link - 1); i += 2; continue
        if text[i] == "|" and depth == 1 and link == 0:
            pipes.append(i)
        i += 1
    return None


def param(text, span, names):
    """(value start, value end, value) of the first top-level parameter in names."""
    start, end, pipes = span
    bounds = pipes + [end - 2]
    for a, b in zip(bounds, bounds[1:]):
        seg = text[a + 1:b]
        if "=" not in seg:
            continue
        name = seg.split("=", 1)[0].strip().lower().replace("_", " ")
        if name in names:
            vstart = a + 1 + seg.index("=") + 1
            return vstart, b, text[vstart:b]
    return None


def insert_other_fields(text, block):
    span = info_span(text)
    if not span:
        raise ValueError("no {{Information}}")
    found = param(text, span, {"other fields"})
    if found:
        vstart, vend, value = found
        if value.strip() == "":
            return text[:vstart] + block + text[vstart:]
        stripped_end = vstart + len(value.rstrip())
        return text[:stripped_end] + "\n" + block + text[stripped_end:]
    close = span[1] - 2
    lead = "" if text[close - 1] == "\n" else "\n"
    return text[:close] + lead + "|other fields=" + block + "\n" + text[close:]


def fmt_temp(c):
    s = ("%.1f" % c).rstrip("0").rstrip(".")
    return "0" if s in ("-0", "") else s


def noaa_day(station, day):
    url = "https://www.ncei.noaa.gov/access/services/data/v1"
    p = dict(dataset="global-hourly", stations=station, startDate=day + "T00:00:00",
             endDate=day + "T23:59:59", dataTypes="TMP,REPORT_TYPE", format="json")
    r = data.get(url, params=p, timeout=120)
    r.raise_for_status()
    obs = []
    for row in r.json():
        tmp = (row.get("TMP") or "").split(",")
        if len(tmp) != 2 or tmp[0] in ("+9999", "-9999") or tmp[1] not in ("0", "1", "4", "5", "9"):
            continue
        t = dt.datetime.fromisoformat(row["DATE"]).replace(tzinfo=dt.timezone.utc)
        obs.append((t, int(tmp[0]) / 10.0, row.get("REPORT_TYPE", "").strip()))
    return obs


def rational(v):
    if isinstance(v, (int, float)):
        return float(v)
    a, b = str(v).split("/")
    return float(a) / float(b)


def photo_utc(md, clock, tzname):
    camera = dt.datetime.strptime(md["DateTimeOriginal"][:19], "%Y:%m:%d %H:%M:%S")
    if clock == "gps":
        d = dt.datetime.strptime(md["GPSDateStamp"], "%Y:%m:%d")
        parts = md["GPSTimeStamp"]
        if isinstance(parts, dict):
            parts = list(parts.values())
        vals = [rational(x["value"] if isinstance(x, dict) else x) for x in parts]
        utc = (d + dt.timedelta(hours=vals[0], minutes=vals[1], seconds=vals[2])).replace(tzinfo=dt.timezone.utc)
        local_from_camera = camera.replace(tzinfo=ZoneInfo(tzname))
        gap = abs((utc - local_from_camera).total_seconds())
        if gap > 300:
            raise ValueError("camera clock and GPS time differ by %d s" % gap)
        return utc
    return camera.replace(tzinfo=ZoneInfo(clock)).astimezone(dt.timezone.utc)


def main(out_path):
    ids = [x["pageid"] for x in ITEMS]
    q = api(action="query", pageids="|".join(map(str, ids)),
            prop="revisions|coordinates|imageinfo|templates",
            rvprop="ids|timestamp|content", rvslots="main", colimit="max", coprop="type|dim",
            coprimary="all", iiprop="commonmetadata|user", iilimit=50,
            tltemplates="Template:Temperature|Template:Elevation", tllimit="max")
    pages = {p["pageid"]: p for p in q["query"]["pages"]}
    ents = api(action="wbgetentities", ids="|".join("M%d" % i for i in ids), props="claims")["entities"]

    rows, plan = [], []
    for item in ITEMS:
        p = pages[item["pageid"]]
        title = p["title"]
        rev = p["revisions"][0]
        text = rev["slots"]["main"]["content"]
        why = []
        span = info_span(text)
        author = param(text, span, {"author"}) if span else None
        author = author[2].strip() if author else ""
        if not OWN_RE.search(author) or NOT_OWN_RE.search(author):
            why.append("author is not the user: " + author[:60])
        versions = p.get("imageinfo", [])
        if not versions or versions[-1].get("user") != "Wilfredor":
            why.append("not uploaded by Wilfredor")
        if p.get("templates"):
            why.append("already has " + ", ".join(t["title"] for t in p["templates"]))
        cam = [c for c in p.get("coordinates", []) if c.get("type") == "camera" or c.get("primary")]
        if not cam:
            why.append("no camera coordinates")
            lat = lon = None
        else:
            lat, lon = cam[0]["lat"], cam[0]["lon"]
            if (abs(lat) < 1e-6 and abs(lon) < 1e-6) or abs(lat) >= 90 or abs(lon) >= 180:
                why.append("implausible coordinates")
        md = {}
        for m in (versions[0].get("commonmetadata", []) if versions else []):
            md[m["name"]] = m["value"]
        if lat is not None:
            if "GPSLatitude" in md:
                d_exif = metres(lat, lon, float(md["GPSLatitude"]), float(md["GPSLongitude"]))
                if d_exif > 100:
                    why.append("camera GPS %d m away" % d_exif)
            else:
                why.append("no camera GPS in the file")
            ent = ents.get("M%d" % item["pageid"], {})
            st = (ent.get("statements") or {}).get("P1259", [])
            if st:
                v = st[0]["mainsnak"]["datavalue"]["value"]
                d_sdc = metres(lat, lon, v["latitude"], v["longitude"])
                if d_sdc > 100:
                    why.append("SDC point of view %d m away" % d_sdc)
        row = dict(pageid=item["pageid"], title=title, revid=rev["revid"], lat=lat, lon=lon, skip=why)
        rows.append((item, p, text, row, md))

    # elevations, one request for all
    good = [r for r in rows if not r[3]["skip"]]
    if good:
        locs = "|".join("%.6f,%.6f" % (r[3]["lat"], r[3]["lon"]) for r in good)
        res = data.get("https://api.opentopodata.org/v1/srtm30m", params={"locations": locs}, timeout=60).json()
        for r, e in zip(good, res.get("results", [])):
            r[3]["elevation"] = None if e.get("elevation") is None else int(round(e["elevation"]))

    days = {}
    for item, p, text, row, md in rows:
        if row["skip"]:
            continue
        if row.get("elevation") is None:
            row["skip"].append("outside the SRTM model")
            continue
        temp = None
        if item.get("temp"):
            st = item["temp"]
            try:
                utc = photo_utc(md, item["clock"], st["tz"])
            except (KeyError, ValueError) as e:
                row["note"] = "no temperature: %s" % e
                utc = None
            if utc:
                key = (st["station"], utc.strftime("%Y-%m-%d"))
                if key not in days:
                    days[key] = noaa_day(*key)
                    time.sleep(1)
                obs = days[key]
                if obs:
                    best = min(obs, key=lambda o: abs((o[0] - utc).total_seconds()))
                    gap = abs((best[0] - utc).total_seconds()) / 60
                    median = statistics.median(o[1] for o in obs)
                    if gap <= 40 and abs(best[1] - median) <= 15:
                        local = best[0].astimezone(ZoneInfo(st["tz"]))
                        temp = dict(value=fmt_temp(best[1]),
                                    time="%s local time (%s UTC)" % (local.strftime("%H:%M"), best[0].strftime("%H:%M")),
                                    station=st["label"], url=NOAA_PAGE % st["station"],
                                    photo_utc=utc.strftime("%Y-%m-%d %H:%M"), gap_min=round(gap))
                    else:
                        row["note"] = "no temperature: nearest observation %d min away" % gap
                else:
                    row["note"] = "no temperature: no observations that day"
        else:
            row["note"] = "no temperature: " + item.get("why", "")
        if NO_LINKS:
            elev = "{{Elevation|%d|point=camera position|source=%s}}" % (row["elevation"], SRTM_SOURCE)
        else:
            elev = "{{Elevation|%d|point=camera position|source=%s|url=%s}}" % (row["elevation"], SRTM_SOURCE, SRTM_PAGE)
        if temp:
            if NO_LINKS:
                tline = "{{Temperature|%s|time=%s|station=%s|source=%s}}" % (
                    temp["value"], temp["time"], temp["station"], NOAA_SOURCE)
            else:
                tline = "{{Temperature|%s|time=%s|station=%s|source=%s|url=%s}}" % (
                    temp["value"], temp["time"], temp["station"], NOAA_SOURCE, temp["url"])
            block = tline + "\n" + elev
            summary = ("Bot test edit (%s): add air temperature %s °C (%s observation at %s, %s) and elevation "
                       "%d m (camera position, %s) with {{Temperature}}/{{Elevation}}") % (
                REQUEST, temp["value"], temp["time"], temp["station"], NOAA_SOURCE, row["elevation"], SRTM_SOURCE)
            row["temperature"] = temp
        else:
            block = elev
            summary = "Bot test edit (%s): add elevation %d m (camera position, %s) with {{Elevation}}" % (
                REQUEST, row["elevation"], SRTM_SOURCE)
        new = insert_other_fields(text, block)
        plan.append(dict(pageid=row["pageid"], title=row["title"], baserevid=row["revid"],
                         old_text=text, new_text=new, summary=summary, minor=False))

    for item, p, text, row, md in rows:
        line = "%s: " % row["title"]
        if row["skip"]:
            line += "LEFT OUT (" + "; ".join(row["skip"]) + ")"
        else:
            t = row.get("temperature")
            line += "elevation %d m" % row["elevation"]
            line += (", %s °C at %s (%s, photo %s UTC, %d min apart)" % (
                t["value"], t["time"], t["station"], t["photo_utc"], t["gap_min"])) if t else ""
            line += ("; " + row["note"]) if row.get("note") else ""
        print(line)
    with open(out_path, "w") as f:
        json.dump(plan, f, ensure_ascii=False, indent=1)
    print("\n%d edits planned in %s" % (len(plan), out_path))


# --no-links: leave out url= (the source stays named). Robocito has only 8 edits
# and no skipcaptcha right yet, so an edit that adds an external link asks for
# a CAPTCHA; with the bot flag the links go in as on the other photos.
NO_LINKS = "--no-links" in sys.argv

if __name__ == "__main__":
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    main(args[0] if args else "test_plan.json")
