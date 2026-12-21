import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { QuranText } from "./quran";
import { fit, normalizeArabic } from "./quran-find";

// Letters only, in the spelling Whisper and Uthmani script share.
assert.equal(normalizeArabic("ٱلرَّحْمَٰنِ ٱلرَّحِيمِ"), "الرحمنالرحيم");
assert.equal(normalizeArabic("إِنَّ رَحْمَتَ"), "انرحمت");
assert.equal(normalizeArabic("خَزَآئِنُ"), normalizeArabic("خزائن"));

// The fit: fewest edits to some stretch of the text, and where it lies.
assert.deepEqual(fit("bcd", "abcde"), { cost: 0, start: 1, end: 4 });
assert.equal(fit("bxd", "abcde").cost, 1);

// Real transcripts of Abdul Basit's recital by Tarteel's model (8 s from each ayah's start).
const text = new QuranText(fileURLToPath(new URL("../../data/quran", import.meta.url)));
const refs = (r: ReturnType<typeof text.find>) => r.matches.map(m => `${m.surah}:${m.ayah}`);
// Clear: straight there, through a misheard letter or two.
let r = text.find("قَالَ رَبِّ إِنِّي أَخَافُ");
assert.equal(r.status, "found"); assert.deepEqual(refs(r), ["26:12"]);
r = text.find("قَالُوا يَا نُوحُ قَدْ جَاءَتَ الْتَمَى");
assert.equal(r.status, "found"); assert.deepEqual(refs(r), ["11:32"]);
// Words that run on from one ayah into the next belong to the one holding most of them.
r = text.find("كَدَفَ فَرَرْتُ مِنْكُمْ لَمَّا خِفْتُكُمْ");
assert.equal(r.status, "found"); assert.deepEqual(refs(r), ["26:21"]);
// Starting on a short ayah lands on it, not on the longer one after it.
r = text.find("يس وَالْقُرْآنِ الْحَكِيمِ");
assert.equal(r.status, "found"); assert.deepEqual(refs(r), ["36:1"]);
r = text.find("طه مَا أَنْزَلْنَا عَلَيْكَ الْقُرْآنَ لِتَشْقَى");
assert.equal(r.status, "found"); assert.deepEqual(refs(r), ["20:1"]);
// A take can span four short ayahs, away from the current reading location.
r = text.find("وَالْقُرْآنِ الْحَكِيمِ إِنَّكَ لَمِنَ الْمُرْسَلِينَ عَلَى سِرَاطٍ مُسْتَقِيمٍ تَنْزِيلُ الْعَزِيزِ الرَّحِيمِ", { surah: 11, ayah: 110 });
assert.equal(r.status, "found"); assert.deepEqual(refs(r), ["36:2"]);
// Following along: the ayah the words end in, from where he is, never back.
r = text.follow("وَالْقُرْآنِ الْحَكِيمِ إِنَّكَ لَمِنَ الْمُرْسَلِينَ", { surah: 36, ayah: 1 });
assert.equal(r.status, "found"); assert.deepEqual(refs(r), ["36:3"]);
r = text.follow("يس وَالْقُرْآنِ الْحَكِيمِ", { surah: 36, ayah: 5 });
assert.ok(r.status === "none" || refs(r)[0] === "36:5");
// He starts the ayah before over (or it stepped on too early): back he goes.
r = text.follow("إِنَّكَ لَمِنَ الْمُرْسَلِينَ", { surah: 36, ayah: 4 });
assert.deepEqual(refs(r), ["36:3"]);
// A refrain he's on stays put, though the same words sit two ayahs back.
r = text.follow("فَبِأَيِّ آلَاءِ رَبِّكُمَا تُكَذِّبَانِ", { surah: 55, ayah: 18 });
assert.deepEqual(refs(r), ["55:18"]);
// Words from the middle of a later ayah, with no way in, don't move him.
r = text.follow("لَمِنَ الْمُرْسَلِينَ", { surah: 36, ayah: 1 });
assert.deepEqual(refs(r), ["36:1"]);
// A refrain steps to the next one, not a later one.
r = text.follow("فَبِأَيِّ آلَاءِ رَبِّكُمَا تُكَذِّبَانِ", { surah: 55, ayah: 12 });
assert.deepEqual(refs(r), ["55:13"]);
// Into the next surah, bismillah and all.
r = text.follow("بِسْمِ اللَّهِ الرَّحْمَنِ الرَّحِيمِ قُلْ أَعُوذُ بِرَبِّ النَّاسِ", { surah: 113, ayah: 5 });
assert.deepEqual(refs(r), ["114:1"]);
// An opening bismillah, even half heard, doesn't sink the ayah after it
// (Alex's own take of Ya-Sin, as the model heard it).
r = text.find("بِسْمِ اللَّهِ رَحْمَنُ وَحِيِّيَّاتِهِمْ وَالْقُرْآنِ الْحَكِيمِ");
assert.equal(r.status, "found"); assert.deepEqual(refs(r), ["36:1"]);
// After a bismillah, a surah's opening wins: Ta-Sin-Mim alone would list 26:1 and 28:1.
r = text.find("بِسْمِ اللَّهِ الرَّحْمَنِ الرَّحِيمِ تَبَارَكَ الَّذِي بِيَدِهِ الْمُلْكُ");
assert.equal(r.status, "found"); assert.deepEqual(refs(r), ["67:1"]);
// Al-Fatiha keeps its bismillah: that is its first ayah.
r = text.find("بِسْمِ اللَّهِ الرَّحْمَنِ الرَّحِيمِ الْحَمْدُ لِلَّهِ رَبِّ الْعَالَمِينَ");
assert.equal(r.status, "found"); assert.deepEqual(refs(r), ["1:1"]);
// The same words in two surahs: a pick list, the surah he's reading first.
r = text.find("وَنَزَعَ يَدَهُ فَإِذَا هِيَ بَيْضًا", { surah: 26, ayah: 30 });
assert.equal(r.status, "choose"); assert.deepEqual(refs(r), ["26:33", "7:108"]);
r = text.find("وَنَزَعَ يَدَهُ فَإِذَا هِيَ بَيْضًا", { surah: 7, ayah: 100 });
assert.deepEqual(refs(r), ["7:108", "26:33"]);
// A phrase the Quran repeats often: at most four, nearest first.
r = text.find("إِنَّ فِي ذَلِكَ لَآيَةً", { surah: 26, ayah: 60 });
assert.equal(r.status, "choose"); assert.equal(r.matches.length, 4); assert.equal(refs(r)[0], "26:67");
// The bismillah opens 112 surahs but is the words of only two ayahs.
assert.deepEqual(refs(text.find("بِسْمِ اللَّهِ الرَّحْمَنِ الرَّحِيمِ")).sort(), ["1:1", "27:30"]);
// Two words, or what it heard isn't in the Quran: say so, don't guess.
assert.equal(text.find("إِنَّ هَؤُلَاءِ").status, "short");
assert.equal(text.find("وَلَا جَانُوا يُنْرَبَّهُ فَقَعًا").status, "none");
assert.equal(text.find("").status, "short");

console.log("quran-find: ok");
