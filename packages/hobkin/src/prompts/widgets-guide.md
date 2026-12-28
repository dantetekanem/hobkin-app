# Building Home's widgets

Home is the first screen of the user's window. It draws the widgets on its board in order, left to right and then down, each at its size. Change it only when the user asks.

## The commands

- `hobkin widgets` prints the board as JSON: every widget, and for each command widget how it last ran (`last`: when, how long, its error, and what it shows). `last` is null until the widget has run: the open app runs a new one within seconds, and `hobkin widgets refresh <id>` runs it at once.
- `hobkin widgets try` runs the widget on standard input once and prints what Home would show, or why it failed. It changes nothing. `hobkin widgets try <id>` does the same for a widget on the board.
- `hobkin widgets add` adds the widget on standard input, at the end. `--first`, `--before <id>` or `--after <id>` puts it elsewhere.
- `hobkin widgets change <id>` changes the fields on standard input, such as `{"size": "half"}`. A field set to `null` goes back to its default.
- `hobkin widgets move <id> --first | --last | --before <id> | --after <id>` moves one.
- `hobkin widgets remove <id>` takes one off Home. Removing one of hobkin's own sections hides it; adding it back shows it again.
- `hobkin widgets refresh <id>` runs a command widget now and keeps what it printed, so Home shows it at once.
- `hobkin widgets reset` restores the default board, including Subscriptions (`plans`), which runs `hobkin usage --widget` every five minutes.

Send the JSON with a quoted heredoc, so the shell leaves it alone:

```sh
hobkin widgets add --after stage <<'JSON'
{"id": "clock", "kind": "clock", "size": "third"}
JSON
```

A widget that is not right is refused with what is wrong, and the board stays as it was. Home follows the board as it changes, within a few seconds.

When a widget fails, Home offers the user "Ask hobkin", which brings its error to you. Read it with `hobkin widgets`, fix the widget, and check it with `hobkin widgets try <id>`.

## A widget

Every widget has an `id` (lowercase letters, digits and dashes, at most 40), a `kind` and a `size`: a percentage of Home’s width, such as `"37.5%"` (greater than 0 through 100%), or a preset: `full`, `half`, `third` or `sixth`. Use `sixth` for a compact widget such as a clock.

Widgets fill rows left to right. On a wide board a sixth, a third and a half fill one row. A widget that does not fit starts the next row. On a medium board, thirds and sixths each take half a row. Place and size widgets so their rows fill, and when one can't, say so to the user. Presets that fill half the width stack in two columns, and Home may put one in the other column so both end near each other. Each column keeps the board's order from the top. A narrow window draws preset sizes full width. An explicit percentage keeps its share at every window width.

- hobkin's own sections: `stage` (hobkin, the card that matters most and the agents at work), `today`, `needs`, `yolo`, `problems`, `week` and `projects`. Each takes only `size`, and its id is its kind, such as `{"id": "week", "kind": "week", "size": "third"}`.
- `clock`: the time and date. `zone` is a time zone such as `"America/Edmonton"`; without it, this Mac's. `title` names it, such as the city; without it, the zone's city. It ticks in the window, so it needs no command. Third by default.
- `computer`: this Mac's CPU, memory, disk and battery, read every few seconds while Home is on screen. `title` is "This Mac" by default. Third by default.
- `command`: what a shell command prints. `title` (needed), `run` (the command), `every` (how often it runs: `"30s"`, `"15m"`, `"2h"`, `"1d"`; from 30 seconds to a day, 15 minutes by default) and `cwd` (the folder it runs in; hobkin's home by default). Half by default.

## What a command prints

A command runs with `bash -lc`, in hobkin's home, with `HOBKIN_HOME` set, while hobkin is open: when it is added or changed, then every `every`, and when the user presses Refresh. `node` and `hobkin` in it run on the Node hobkin itself runs on. It has 30 seconds and 256 KiB of output. When it fails, Home shows its last line of errors, and what it showed last stays under it.

Print one of these, as one JSON object:

- `{"view": "stat", "value": "12°", "label": "Fog", "detail": "Feels like 10°"}`: one value, big. A bare number or string, such as `42`, is a stat too.
- `{"view": "facts", "rows": [{"label": "Sunrise", "value": "7:48"}]}`: labels and values, up to 12.
- `{"view": "list", "rows": [{"title": "Fix the login", "detail": "storefront", "aside": "2h", "url": "https://…"}]}`: rows, up to 10. A row with a `url` opens it in the browser.
- `{"view": "meters", "rows": [{"label": "Disk", "value": 412, "max": 994, "note": "412 of 994 GB"}]}`: bars of a whole, up to 8. `max` is 100 by default.
- `{"view": "gauges", "columns": [{"label": "5 hours", "text": "left", "note": "resets"}, "7 days"], "rows": [{"label": "Claude", "cells": [{"value": 23, "text": "23%", "note": "in 50m"}, null]}, {"label": "Gemini in Pi", "status": "Limit not reached, status unknown", "tone": "quiet"}]}`: one line a row, up to 8, with a bar for each of 1 to 3 columns (or `status` and optional `tone` across the columns when no numeric reading exists). `text` and `note` follow the bar under their own heads, `null` is a column the row has nothing in. `max` is 100 by default.
- `{"view": "bars", "rows": [{"label": "Mon", "value": 3}]}`: a small chart, up to 24 bars.
- `{"view": "text", "text": "…"}`: words. Anything that is not JSON shows as text too.

Any view may have a `note`, a line under it, such as where the numbers come from. A stat, and each row of facts, a list or meters, may have a `tone`: `ok`, `warn`, `bad`, `info`, `accent` or `quiet`. A list, facts, meters or bars may say `more`, the rows it left out, and Home says "+N more". Longer lists are cut and long words clipped.

Turn JSON into one of these with `jq`, which macOS has in `/usr/bin`, or with `python3`. Keep a command longer than a line in a script, `widgets/scripts/<id>.sh` in hobkin's home, and run it with `"run": "bash widgets/scripts/<id>.sh"`. Remove the script when you remove its widget.

## hobkin's own records

Every `hobkin` command reads the home the widget runs in. These print JSON:

| Command | What it prints |
| --- | --- |
| `hobkin pending` | What waits on the user: `total`, and `groups` with each `label` and `count` |
| `hobkin reports` | Every report: `id`, `title`, `at`, `short`, `outcome`, and `read`: `unread`; `read`, opened; or `caught-up`, not opened but covered by a catch-up report. It takes a few seconds, so run it every few minutes at most. |
| `hobkin wins --days 7` | Work merged and decisions made each day: `today`, `streak`, and `days` with `day`, `merged`, `decided` and `good` |
| `hobkin usage --json` | What is left of each subscription, Claude, OpenAI (through Pi) and Antigravity, in its five-hour and seven-day windows. `hobkin usage --widget` prints it as gauges. It spends no tokens. |
| `hobkin work status` | Work mode: `on`, `paused`, `running`, `queued`, `tokens` (`today`, `thisHour`) and `next` |
| `hobkin work running`, `hobkin work queue`, `hobkin work attention` | The agents at work, the queue, and what is left for the user |
| `hobkin telemetry --days 7` | What happened in hobkin, counted |
| `hobkin routines` | The routines and when each runs next, as text |

The home's files are there too: `routines/`, `reports/`, `work/`, `decisions.jsonl` and the rest. Read them; never write them from a widget.

## Recipes

A clock for another city, under the stage, with `hobkin widgets add --after stage`:

```json
{"id": "clock-tokyo", "kind": "clock", "zone": "Asia/Tokyo", "title": "Tokyo"}
```

This Mac:

```json
{"id": "mac", "kind": "computer"}
```

The weather now, from Open-Meteo, which needs no key. Find the place first with `curl -s 'https://geocoding-api.open-meteo.com/v1/search?name=Tokyo&count=1'`, then put its latitude and longitude in `widgets/scripts/weather.sh`:

```sh
curl -sf --max-time 10 'https://api.open-meteo.com/v1/forecast?latitude=35.69&longitude=139.69&current=temperature_2m,weather_code&timezone=auto' |
  jq -c 'def deg: round | if . == 0 then 0 else . end;
    .current | {view: "stat", value: "\(.temperature_2m | deg)°",
    label: (.weather_code | if . == 0 then "Clear" elif . == 1 then "Mostly clear" elif . == 2 then "Partly cloudy" elif . == 3 then "Overcast" elif . <= 48 then "Fog" elif . <= 57 then "Drizzle" elif . <= 67 then "Rain" elif . <= 77 then "Snow" elif . <= 82 then "Showers" elif . <= 86 then "Snow showers" else "Thunderstorm" end),
    note: "°C, from Open-Meteo"}'
```

```json
{"id": "weather", "kind": "command", "title": "Tokyo", "size": "third", "every": "15m", "run": "bash widgets/scripts/weather.sh"}
```

`deg` keeps a value just under zero from showing as `-0°`. For °F, add `&temperature_unit=fahrenheit` and say °F in the note. Add more, such as `apparent_temperature` for "feels like" or the day's `temperature_2m_min` and `temperature_2m_max` with `&daily=temperature_2m_max,temperature_2m_min`, only when the user asks for it, and name what each number is.

Unread reports, as one number with its words:

```json
{"id": "unread", "kind": "command", "title": "Unread reports", "size": "third", "every": "5m", "run": "hobkin reports | jq -c '{view: \"stat\", value: ([.[] | select(.read == \"unread\")] | length), label: \"not opened yet\"}'"}
```

What waits on the user:

```json
{"id": "waiting", "kind": "command", "title": "Waiting on you", "every": "5m", "run": "hobkin pending | jq -c '{view: \"facts\", rows: [.groups[] | {label: .label, value: .count}]}'"}
```

Work merged each day this week:

```json
{"id": "merged", "kind": "command", "title": "Merged this week", "every": "1h", "run": "hobkin wins --days 7 | jq -c '{view: \"bars\", rows: [.days[] | {label: (.day | strptime(\"%Y-%m-%d\") | mktime | strftime(\"%a\")), value: .merged}]}'"}
```

Links that never change, as a list the user clicks. The command only prints them, so once a day is plenty:

```json
{"id": "links", "kind": "command", "title": "Links", "every": "1d", "run": "echo '{\"view\": \"list\", \"rows\": [{\"title\": \"Wikipedia\", \"url\": \"https://www.wikipedia.org\"}, {\"title\": \"Hacker News\", \"url\": \"https://news.ycombinator.com\"}]}'"}
```

## Good widgets

- Show what the user asked for, and nothing else. One widget, one subject.
- Try it until it shows what they want, then add it. After adding a command widget, run `hobkin widgets refresh <id>` so Home shows it at once, and `hobkin widgets` says how it ran.
- Run it as often as its numbers change, and no more: the weather every 15 minutes, a count every few minutes, a day's summary every hour.
- A web request has `--max-time` and `-f`, so a slow or failed site fails the widget instead of hanging it.
- Never put a key, a token or a password in the board or a script. Read one from the keychain, such as `security find-generic-password -s <name> -w`, after the user put it there.
- A widget only reads. A command that changes anything, such as one that sends, deletes or pays, never goes in a widget.
