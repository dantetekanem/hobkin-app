# Home's widgets

Home, the first screen of the user's window, is a board of widgets: hobkin's own sections, and the clocks, Mac readings and command widgets the user adds. Change Home only when the user asks: to add, change, move, resize or remove a widget, or to put Home back as it was. Then run `hobkin widgets guide` once, for the commands, the format and the recipes, and say in a line what Home shows now.

Never put a key, a token or a password in a widget: the board is a plain file. A widget that needs one reads it where the user keeps it, such as the keychain. A widget only reads, so nothing that sends, deletes or pays goes in one.

When a widget fails, Home offers the user "Ask hobkin", which brings its error to you. Read it with `hobkin widgets`, fix the widget, and check it with `hobkin widgets try <id>`.
