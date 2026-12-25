# Evidence for one room

A room can study a live SQLite database on another machine together with complete files of its project. You allow this with one private file, `source.json`, beside `rooms.sqlite` in `integrations/conference-room/` inside Hobkin's data folder.

For a prepared discussion, choose **Require database records** and **Report only**, with web access off. Each selected turn must be that agent’s latest successful reply in this project, at most 64 KiB, ending with a separate line `Done`. The host checks all selections before inviting anyone. Only the author receives the selected text to make an opening argument. Everyone sees the submitted positions once the group joins. Agents can check specific records and granted references without rediscovering files or repeating the screening. Missing or mismatched selections stop admission. Omit the entire `prepared` field for a fresh review.

An invitation and the window have no way to write that file or to choose what it reads. Any program that runs as you can write it, so look after it like an ssh key.

```json
{
  "version": 1,
  "project": "/Users/owner/projects/search",
  "agents": ["0a1b2c3d", "1b2c3d4e", "2c3d4e5f"],
  "issued": "2026-12-24T21:00:00Z",
  "expires": "2026-12-25T03:00:00Z",
  "files": ["README.md", "src/resume.ts"],
  "database": {
    "ssh": "evidence-host",
    "path": "/srv/app/data/app.sqlite",
    "records": { "table": "jobs", "id": "id", "columns": ["id", "content", "notes", "review", "updated"] },
    "reference": [
      { "table": "profile", "columns": ["id", "content"], "single": true },
      { "table": "urls", "columns": ["alias", "job"] }
    ]
  }
}
```

| Field | What it holds |
| --- | --- |
| `project` | The real path of the room's project, not a link to it. |
| `agents` | The ids of exactly the agents in the room, 3 to 10, without `durable:`. |
| `prepared` | Optional. Bring completed research instead of assigning it again. Include exactly one `{"id":"0a1b2c3d","turn":1,"sha256":"…"}` per agent in an array. Use the lowercase SHA-256 hex digest of the exact UTF-8 final answer, including whitespace. |
| `issued`, `expires` | UTC times that end in `Z`, at most 24 hours apart. |
| `files` | Up to 40 text files of the project, each read whole. `[]` for none. |
| `database.ssh` | A `Host` alias from `~/.ssh/config`. No user, port or option. |
| `database.path` | The real path of the database on that machine, ending in `.db`, `.sqlite` or `.sqlite3`. |
| `database.records` | The table whose rows the room judges one by one, its id column, and the columns to read. The id column must be one of them. |
| `database.reference` | Optional. Up to 8 more tables that every agent gets in full. `single` demands exactly one row. |

Everything together may be 2 MB and 5000 rows. A field this list does not name is refused.

## Before the first room

1. Connect once by hand and confirm the machine's key: `ssh evidence-host python3 -c '"import sqlite3; print(sqlite3.sqlite_version)"'`. It must print one version number and nothing else. A login that prints a greeting breaks the read.
2. The reader never asks for a password or a passphrase. The key has to be in the ssh agent or the keychain.
3. Create the file closed, then fill it in: `install -m 600 /dev/null source.json`. If your editor replaces the file, run `chmod 600 source.json` afterwards.

Delete the file when the room has started. A room keeps what it read until it ends, also after the grant has expired.

## What a room gets

| In the folder | What happens |
| --- | --- |
| No file, or a grant for another project or other agents | Nothing is opened. A room that requires evidence does not start. |
| A grant for this room, right in every field and still running | One read. The room gets all of it. |
| Anything else: another mode than 0600, a link, a wrong field, a grant that ran out, a file or table that is missing, a failed connection | An error that names the field. Nothing is used and no one is invited. |

The reader looks at the grant again before it hands anything over. If you changed or deleted the file meanwhile, nothing is released.

Each record is one complete row as JSON, cited as `record:<id>`. Reference files keep their line numbers, cited as `path:line`.

## What it does on the other machine

One ssh connection runs one fixed Python program (`sources/read.py`). The grant's names travel to it as data, never as code or SQL text. The program checks each table and column against the database, opens it with `mode=ro` and `query_only`, and reads every table in one transaction, so they all show the same moment. Views, virtual tables, generated columns and binary values are refused.

ssh accepts only a host key this Mac already trusts. It forwards nothing, shares no connection, and stops after 45 seconds or as soon as the room is cancelled.

The account needs `python3` (3.6 or later, tested with 3.9) and read access to the database and its folder. SQLite may create the `-wal` and `-shm` files of a database in WAL mode, as it does for any reader.

## What stays closed

Paths, tables and columns whose names say secrets, contacts, hidden files or an agent's memory are refused: `.env`, `contacts.json`, `MEMORY.md`, a `phone` column. In everything that is read, private keys, tokens, mail addresses, phone numbers and JSON fields such as `email` or `contact` become `[withheld]`. The room's log says how many.

This does not recognise names or street addresses. Leave out a column or file that holds them.

The model of the whole read, with an owner who changes the grant at any moment, is `_specs/tla/conference-room/ResearchSource.tla`.
