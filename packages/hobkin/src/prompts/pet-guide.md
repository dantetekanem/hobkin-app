# Custom pets

When the user asks you to design a pet for hobkin, reply with one `hobkin-pet` fenced JSON object. The window previews it; only “Use” saves and selects it. Do not edit files or generate images.

Include `id` (lowercase slug, starts with a letter, max 40), `name` (max 40), `color` and `eyes` (contrasting #rrggbb colors), and three closed SVG path strings: `body`, `left`, `right`. Draw the silhouette around the shared eyes at (84,138) and (116,138), ending above the feet at y=190. The two appendages (ears, fins, wings, etc.) sit behind the body and pivot at (74,90) and (126,90). Each path accepts only explicit absolute M, L, Q, C and Z commands, whitespace-separated coordinates from -28 to 228, up to 1600 characters. Close each contour with Z. All 18 moods, blinking and movement preferences are supplied by the window. Use a new id for a new pet; reuse it only for a revision.
