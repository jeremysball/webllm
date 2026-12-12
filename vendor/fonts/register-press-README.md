# Register Press

Register Press sets the block headings. Offhand sets reading copy, labels and help text. Cut 02 completes the numeral set and spaces the diagonal and overhanging capitals. The 26 original uppercase drawings are preserved. At 32 px, compare the gaps in AVENUE and WATER, then switch back to SETTINGS to judge a less conspicuous heading.

[Interactive Settings and Letter proof](../type-proof.html) · [390 px phone image](../type-proof-phone.png) · [Desktop TTF](RegisterPress-Regular.ttf) · [Web WOFF2](RegisterPress-Regular.woff2) · [Editable outlines](RegisterPress-Regular.ttx)

## Drawings and spacing

The original had A-Z, digits 0-3, a period and a space. The revised cut adds 4-9, comma, colon, exclamation, plus, slash, hyphen, en dash and em dash. The 46 code points are intended for uppercase headings. Use uppercase styling and a fallback for other characters. Tracking in the proof is -0.035em on phones and -0.045em on desktop. Enable kerning.

| Text | At Offhand’s 17.5376 px reference | At the 32 px phone heading size |
| --- | ---: | ---: |
| AVENUE | -1.32 px | -2.40 px |
| TODAY | -1.77 px | -3.23 px |
| WATER | -1.68 px | -3.07 px |
| MORNING | 0 px | 0 px |

Values are changes in shaped width when enabling kerning in Chromium. The original had zero kerning pairs. Cut 02 has 23. For both shipped formats HarfBuzz checks every supported pair against the kerning table. The raster test places the two ink masks at their shaped positions at 240 px/em with desktop tracking. All 2,116 placements passed. The interactive proof keeps Offhand, layout and Spectrum constant when alternating header cuts. Browser checks covered 320, 390 and 960 CSS px viewports.

## Rebuild and check

From the repository root, run these commands with Python, fontTools, Brotli, uharfbuzz, Pillow and NumPy installed.

```sh
mise run font:press
python specimens/register-press/check.py
```

[Cut 01](archive/RegisterPress-Cut01.ttf) is the source for the existing outlines. The new polygons and pair values are in [build.py](build.py).
