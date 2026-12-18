Game UI regression crops only; no broadcaster portraits or chat.

TDLHqXZXCY (public CHZZK clip): title, 5:48:34 result line, two clean badges.
edFg3CEJpz (public CHZZK clip): 2:32:15 result line.
ZpyfE207yH (public CHZZK clip): 7:12:28 result line with thin compressed strokes.
qs8Q8zjp8V (public CHZZK clip): scrolling 3:24:32 line whose binary crop reads 3:24:52.
mW9HafO49s (public CHZZK clip): cropped 7:03:31 result label/time only. The clip's
title is briefly obscured by an alert; no alert, chat or broadcaster is in this crop.
xVesSKVEEg (public CHZZK clip): Loading badge without main-game badge.

The image matcher reference main-clear-clean.png uses a separate clean badge crop
from edFg3CEJpz. The positive two-badge regression crop is from TDLHqXZXCY.
Existing main-clear.png remains as a compatibility reference for hovered badges.
Run from server/: python3 -m unittest discover -s test -p ocr_regression_test.py

p1pcZudKzf: cropped game title bar and three menu badges in a portrait clip.
The regression crop is from an earlier frame than the portrait matcher references.
No captions, chat or broadcaster portraits are included. Portrait fallback still
requires a blue game window and three specific badges in order in the same frame.

Desktop fallback references: clean game UI only.
- desktop-icons.png: Dajji/Help strip from xVesSKVEEg.
- desktop-icons-heldout.png: the same desktop from kmywllNsxH at another scale.
- time-80001.png: result label/time from EsAzaiQFO8; chat and portrait excluded.
Desktop matching requires both known icons in order, a blue window header, a gray
window border, a dark result area, a result label and existing numeric consensus.
A partial folder must retain its base and label; Help or a label alone is rejected.
This fallback never supplies badge proof or changes ending-only verification.


pnC1hDTdtS (public CHZZK clip): result label/time crops only, no chat or overlays.
- label-21710.png: weak sparse label OCR followed by correctly segmented 2:17:10.
- time-21710.png: pixel-font 1 misread as invalid 77 minutes by normal segmentation;
  raw-line segmentation must independently produce threshold consensus.

Qk1DC7g1Vz: outside-window yellow chat is reproduced synthetically in mode tests.
yM1ZvhNYP3: digits-72321.png is only the 7:23:21 result digits, preprocessed.
COvOODEkGt: digits-21731.png is only the 2:17:31 result digits, preprocessed.
No chat, overlays or broadcaster portraits are included in these numeric fixtures.
