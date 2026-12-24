# Reads the granted columns of the granted tables of one SQLite file, and nothing else.
# This text is the same for every grant. What to read comes as JSON on stdin and is never run.
# It travels to the other machine inside single quotes, so it holds none, and no backslash.
import json, os, signal, sqlite3, sys
from urllib.parse import quote

# Ends this process even when nobody is left to read its answer.
signal.alarm(20)


class Refused(Exception):
    pass


def named(text):
    # In brackets SQLite always takes a name for a name. In double quotes it may take one for text.
    if not text.isidentifier():
        raise Refused("name")
    return "[" + text + "]"


def cell(value):
    if value is None or isinstance(value, str):
        return value
    if isinstance(value, (int, float)):
        return str(value)
    raise Refused("value")


def read(request):
    path = request["database"]
    if os.path.realpath(path) != path or not os.path.isfile(path):
        raise Refused("path")
    db = sqlite3.connect("file:" + quote(path) + "?mode=ro", uri=True, timeout=5, isolation_level=None)
    db.execute("PRAGMA query_only = ON")
    db.execute("PRAGMA trusted_schema = OFF")
    # One read transaction, so every table is from the same moment.
    db.execute("BEGIN")
    size = count = 0
    tables = []
    for table in request["tables"]:
        # An ordinary table has pages of its own. A view or a virtual table does not.
        real = db.execute("SELECT name FROM sqlite_master WHERE type = ? AND name = ? AND rootpage > 0", ("table", table["name"])).fetchone()
        if real is None:
            raise Refused("table")
        # Hidden and generated columns have a mark in the last place.
        ordinary = [row[1] for row in db.execute("PRAGMA table_xinfo(" + named(real[0]) + ")") if row[6] == 0]
        if any(column not in ordinary for column in table["columns"]):
            raise Refused("column")
        columns = ", ".join(named(column) for column in table["columns"])
        rows = []
        for row in db.execute("SELECT " + columns + " FROM main." + named(real[0]) + " ORDER BY " + named(table["order"])):
            line = json.dumps([cell(value) for value in row], ensure_ascii=False).encode("utf-8")
            size += len(line) + 1
            count += 1
            if size > request["bytes"] or count > request["rows"]:
                raise Refused("size")
            rows.append(line)
        tables.append(b"[" + b",".join(rows) + b"]")
    # The application gets its database back before anything is sent.
    db.close()
    return b"[" + b",".join(tables) + b"]"


try:
    answer = read(json.loads(sys.stdin.buffer.read().decode("utf-8")))
except Refused as refusal:
    answer = json.dumps(refusal.args[0]).encode("utf-8")
except sqlite3.Error:
    answer = json.dumps("database").encode("utf-8")
sys.stdout.buffer.write(answer)
