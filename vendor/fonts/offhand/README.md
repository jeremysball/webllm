# Offhand Cut 03

Jaz approved Cut 03 on December 9, 2026 for reading copy, settings labels and supporting copy. The original face is **Latin Modern Mono Prop 10 Regular** by Bogusław Jackowski and Janusz M. Nowacki. Its proportional widths give the text a typewriter rhythm. Lexica Ultralegible was the legibility reference. Reading speed and comprehension have yet to be measured.

![Cut 03 at the phone proof width](phone-proof.png)

[Live settings](https://jb-trace-register.jeremyball898.chatgpt.site/contrast/paired.html?study=revision&face=third#settings) · [Live letter](https://jb-trace-register.jeremyball898.chatgpt.site/contrast/paired.html?study=revision&face=third#letter)

## What changed

The first cut raised the lowercase, narrowed the proportions, added stroke weight, hooked the lowercase l and used a slashed zero. Cut 02 opened the e, shortened the r shoulder, widened word spacing, added space between r and n, and confined the slash inside the zero. In Cut 03 the lowercase e keeps its advance width. Its crossbar goes from 74 to 59 font units, its eye is larger, and the lower bowl ends at a soft angle.

Cut 03 restores 269 source kerning pairs at 92.5% of their original adjustment and retains the custom +25-unit rn adjustment. The font uses 1,000 units per em. A raster check at 240 pixels per em found no intersecting ink in the 270 tested pairs.

| Sample | Width with kerning enabled minus disabled |
| --- | ---: |
| AVENUE | −1.91 CSS px |
| Today | −1.41 CSS px |
| Water | −1.42 CSS px |
| morning | +0.44 CSS px |

These measurements come from Chromium at 17.5376 CSS px in a 390-pixel-wide viewport. The positive value in “morning” keeps rn distinct from m.

## Applying the proof

Use the [Cut 03 regular OTF](Offhand-Cut03.otf), internally named `Offhand Cut 03`. It maps 103 code points, including printable ASCII and selected punctuation. The proof falls back to [Latin Modern Mono Prop](lmmonoprop10-regular.otf) and then serif. Keep kerning enabled and synthetic weights off. The specimen pairs the text with Register Press for headings and Register Index for compact metadata.

| Mobile role | Size with a 16 px root |
| --- | ---: |
| Settings label | 18.31 px |
| Helper copy | 16.30 px |
| Letter and reading preview | 17.54 px |

Use the smaller mobile scale when assessing copy. The compact, standard and open line heights are 1.36, 1.58 and 1.95 rem. The line-spacing control updates the reading preview and letter together and remembers the choice.

## Spectrum in other interfaces

Use inky black surfaces and near-white text. In the reference, one narrow register uses 36 marks across 12 hues. An item carries three adjacent hues into its detail view. Selection uses monochrome inversion so the item can keep its color. The settings and letter share this treatment across different content. Maximum contrast applies to type size, weight, spacing, surfaces and states as well as color. Use original vector forms and real interface controls. Omit musical motifs, decorative arrows and emoji. The final mark, semantic color tokens and full component theme are open.

## Font source and license

The original and derivative ship with the [license](Latin-Modern-license.txt) and [modification notice](Offhand-notice.txt). With Python, fontTools and FreeType 2 installed, run these commands from this directory to rebuild the outlines and kerning.

```sh
python source/make_signal_text.py --second-cut
python source/make_signal_text_three.py
```

SHA-256 of the approved OTF: `e593bb5d16ece99260b7de9b1a672c4b381df3176adb812619772b6c186c3184`.
