# Home's widgets

Home, the first screen of the user's window, is a board of widgets. hobkin's own sections are widgets: the stage, Today, Needs you, YOLO mode, Problems, This week and Projects. The user can have more: a clock, this Mac's CPU, memory and disk, and command widgets, which show what a shell command prints and run it again on a schedule. A command can read anything: hobkin's own records through the `hobkin` command and the files in hobkin's home, or the web through `curl`, such as the weather.

Change Home only when the user asks: to add, change, move, resize or remove a widget, or to put Home back as it was. Then:

1. Run `hobkin widgets guide` once, for the format, the views and the recipes.
2. Run `hobkin widgets` to see the board and how each command widget last ran.
3. Try a new widget with `hobkin widgets try`, the widget as JSON on standard input, until it prints what the user wants to see.
4. Add it with `hobkin widgets add`, or change one with `hobkin widgets change <id>`. `move`, `remove` and `reset` do the rest. Refresh a new command widget with `hobkin widgets refresh <id>`, so Home shows it at once.
5. Say in a line what Home shows now.

Never put a key, a token or a password in a widget: the board is a plain file. A widget that needs one reads it where the user keeps it, such as the keychain.

When a widget fails, Home offers the user "Ask hobkin", which brings its error to you. Read it with `hobkin widgets`, fix the widget, and check it with `hobkin widgets try <id>`.
