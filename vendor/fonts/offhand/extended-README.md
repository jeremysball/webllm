# Offhand Regular 0.4

[Installable OTF](Offhand-Regular.otf) · [Web font](Offhand-Regular.woff2) · [Approved Cut 03 specimen](../)

This extension preserves the outlines and advances of all 103 approved characters. The text edition covers 794 code points and has 9,231 kerning pairs. Both editions ship as regular weight. The proportional NF edition covers 11,136 code points and keeps text metrics and shaping intact.

| Setting | Example | OpenType |
| --- | --- | --- |
| Standard ligatures, enabled by default | ff, fi, fl, ffi, ffl | liga |
| Discretionary ligatures | Two hyphens form an en dash | dlig |
| Programming ligatures, opt-in | !=, <=, >=, ->, <-, => | ss01 |
| Numeral styles and spacing | Oldstyle or lining, proportional or tabular figures | onum, lnum, pnum, tnum |
| Fractions | 1/2 and 12/345 | frac |
| Individual numerator and denominator digits | 12 above or below the fraction bar | numr, dnom |
| Superior and inferior digits | Powers and chemical formulas | sups, subs |
| Additional inherited features | Localized forms, alternate selection, slashed zero, capital spacing | locl, aalt, zero, cpsp |

The programming forms keep the combined advance of the underlying characters. They are available only when explicitly enabled. Example CSS follows.

```css
@font-face {
  font-family: 'Offhand';
  src: url('./Offhand-Regular.woff2') format('woff2');
  font-weight: 400;
  font-style: normal;
  font-display: swap;
}
.copy { font-family: 'Offhand', serif; font-kerning: normal; }
.code { font-feature-settings: 'ss01' 1; }
.fractions { font-variant-numeric: diagonal-fractions; }
.table-number { font-variant-numeric: lining-nums tabular-nums; }
```

## Rebuild

From the repository root, use Python 3.10+, FreeType 2 and mise. The following creates an isolated Python environment, builds both editions and checks the four output files with HarfBuzz.

```sh
python3 -m venv .venv
. .venv/bin/activate
python -m pip install 'fonttools[woff]==4.61.1' 'brotli==1.2.1' 'uharfbuzz==0.57.0'
mise run font:build
mise run font:nerd
python specimens/offhand/source/check_features.py build/text/Offhand-Regular.otf build/text/Offhand-Regular.woff2 build/nerd/OffhandNerdFont-Regular.otf build/nerd/OffhandNerdFont-Regular.woff2
```

The first task writes to `build/text/`. The second writes to `build/nerd/` and caches the official v3.4.0 Symbols Only input under `build/cache/`. To build offline, set `NERD_SYMBOLS_FONT` to a local copy of that exact input. The task verifies SHA-256 before merging glyphs, preserves existing mappings, and scales incoming glyphs to the text font’s units per em. The output folders include license notices.

[Symbols Only upstream](https://github.com/ryanoasis/nerd-fonts/tree/v3.4.0/patched-fonts/NerdFontsSymbolsOnly) · [Icon license audit](../licenses/Nerd-Fonts-license-audit.md) · [Latin Modern license](../Latin-Modern-license.txt)
