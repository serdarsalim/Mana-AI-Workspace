<!-- doc-mode: overwrite -->
# tajweed.json

Tajweed annotations from quran-tajweed by Collin Fair,
https://github.com/cpfair/quran-tajweed (its file
output/tajweed.hafs.uthmani-pause-sajdah.json), licensed under the Creative
Commons Attribution 4.0 International License,
https://creativecommons.org/licenses/by/4.0/. Provided as is, without
warranty.

Changed by Mana: the source's offsets index the Tanzil Uthmani text 1.0.2
(downloaded by cpfair around 6 April 2017). `tools/quran/build-tajweed.py`
re-aligns them to the Tanzil Uthmani text 1.1 with pause marks in
`dashboard/data/quran/quran-uthmani.txt` and drops the annotations on letters
that differ between the two texts. Offsets are UTF-16 code units into each
ayah as the reader serves it. The file stores rule names once and, per surah, spans as
`[ayah, start, end, rule index]`.

The file holds no Quran text, only positions in it. It carries Tanzil's
copyright block in its `tanzil` field, as Tanzil's terms ask of files derived
from the text. Rebuild it rather than editing it by hand.
