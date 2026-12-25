import "./owner-env.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import { mkdtempSync, readFileSync, writeFileSync, existsSync, statSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as voice from "../lib/voice.mjs";
import { El } from "./fake-dom.mjs";
import { fakeWhisper, TRANSCRIPT } from "./fake-whisper.mjs";

const {
  DONE_MARK, PENDING_TEXT, FETCH_ATTEMPTS, FETCH_SPACING_MS, RETRY_MS, doneText, failedText, shortReason, clock, seconds, voiceOnArrival, voiceToFetch, nextFetchAt,
  voiceFetched, voiceFetchFailed, nextVoiceJob, voiceRunFailed, voiceDone, holdsThread, expireVoice, countPending, encodeWav, mixDown,
  toBase64, isWav, PAGE_WAV, JS_FETCH_VOICE, voiceFile, saveWav, sweepVoiceFiles, fetchVoiceNotes, whisperArgs, whisperText, detectArgs, detectedLanguages,
  whisperMissing, transcribe, transcribeNext, postBack, postsBack,
  voiceSwitchedOff, voiceGate, wavSeconds, fixtureVoice, fetchSummary, voiceQueue, postBacker, isPostedBack, HAND_OVER_WAITS_MS,
} = voice;

const G = "Automation Check";
const MIN = 60_000;
const NOW = Date.UTC(2026, 11, 7, 3, 0);
const tmp = () => mkdtempSync(join(tmpdir(), "wa-voice-"));

// A stored message with a voice note, seen minutesAgo.
function note(id, minutesAgo, v = {}, extra = {}) {
  return { id, group: G, sender: "Elif", ts: NOW - minutesAgo * MIN, text: PENDING_TEXT, links: [], out: false, seenAt: NOW - minutesAgo * MIN, triagedAt: null, voice: { status: "pending", since: NOW - minutesAgo * MIN, attempts: 0, runs: 0, ...v }, ...extra };
}

test("nextFetchAt: when the group's next note without audio may be tried, so its chat is read then", () => {
  const tried = note("t", 3, { attempts: 1, triedAt: NOW - 20_000 });
  const later = note("l", 2, { attempts: 2, triedAt: NOW });
  const saved = note("s", 1, { wav: "/tmp/s.wav" });
  const done = note("d", 1, { status: "done" });
  const other = { ...note("o", 1, { triedAt: NOW - 50_000 }), group: "Elsewhere" };
  assert.equal(nextFetchAt([tried, later, saved, done, other], G), NOW - 20_000 + FETCH_SPACING_MS, "the earliest of the waiting notes");
  assert.equal(nextFetchAt([saved, done, other], G), null, "audio saved or note done: nothing owed");
  assert.equal(nextFetchAt([note("n", 1)], G), FETCH_SPACING_MS, "never tried: due at once");
});

test("the markers", () => {
  assert.equal(DONE_MARK, "[voice, transcribed]");
  assert.equal(PENDING_TEXT, "[voice note, transcribing]");
  assert.equal(doneText("  Merhaba\n Alex  "), "[voice, transcribed] Merhaba Alex");
  assert.equal(failedText("took too long"), "[voice note, not transcribed: took too long]");
  assert.equal(failedText(""), "[voice note, not transcribed: unknown]");
  assert.equal(shortReason("x".repeat(200)).length, 80);
  assert.equal(shortReason("a\n  b"), "a b");
});

test("lengths: 168 seconds is 2:48, and back", () => {
  assert.deepEqual([clock(168), clock(5), clock(59.6), clock(3600), clock(undefined), clock(-1)], ["2:48", "0:05", "1:00", "60:00", "?:??", "?:??"]);
  assert.deepEqual([seconds("2:48"), seconds("0:05"), seconds(" 12:30 "), seconds("1:02:03")], [168, 5, 750, 3723]);
  assert.ok(Number.isNaN(seconds("")) && Number.isNaN(seconds("2:4")) && Number.isNaN(seconds(null)));
});

test("a note's text goes back into its chat only when the chat says everyone", () => {
  assert.deepEqual([{ voice: "everyone" }, { voice: "me" }, {}, undefined].map(postsBack), [true, false, false, false]);
});

test("a voice note arrives pending, or failed when its chat doesn't transcribe; fixture rows bring a status", () => {
  assert.equal(voiceOnArrival({ id: "a", text: "hi" }, NOW), null);
  assert.deepEqual(voiceOnArrival({ id: "a", voice: true, duration: "2:48" }, NOW), { voice: { since: NOW, attempts: 0, runs: 0, seconds: 168, status: "pending" }, text: PENDING_TEXT });
  assert.deepEqual(voiceOnArrival({ id: "a", voice: true }, NOW, "whisper not installed"), { voice: { since: NOW, attempts: 0, runs: 0, status: "failed", error: "whisper not installed" }, text: "[voice note, not transcribed: whisper not installed]" });
  const done = voiceOnArrival({ id: "a", voice: { status: "done" }, text: "[voice, transcribed] Merhaba" }, NOW, "transcription is switched off");
  assert.deepEqual(done, { voice: { since: NOW, attempts: 0, runs: 0, status: "done" }, text: "[voice, transcribed] Merhaba" }, "a transcript the fixture brings stays, whatever the chat's setting");
  assert.equal(voiceOnArrival({ id: "a", voice: { status: "done" }, text: "Merhaba" }, NOW).text, "[voice, transcribed] Merhaba", "the marker is added when missing");
  assert.equal(voiceOnArrival({ id: "a", voice: { status: "failed", error: "too quiet" } }, NOW).text, "[voice note, not transcribed: too quiet]");
});

test("fetching: a group's pending notes without audio, oldest first, a few a read; the fifth miss fails", () => {
  const messages = [note("c", 1), note("a", 3), note("saved", 5, { wav: "/x.wav" }), note("b", 2), note("other", 4, {}, { group: "Other" }), note("done", 6, { status: "done" })];
  assert.deepEqual(voiceToFetch(messages, G, 2).map((m) => m.id), ["a", "b"]);
  assert.deepEqual(voiceToFetch(messages, G).map((m) => m.id), ["a", "b", "c"]);
  const m = note("n", 1, { error: "old" });
  voiceFetched(m, "/w/n.wav", 167.83, NOW);
  assert.deepEqual(m.voice, { status: "pending", since: NOW - MIN, attempts: 0, runs: 0, wav: "/w/n.wav", fetchedAt: NOW, seconds: 167.8 });
  const miss = note("m", 1);
  for (let i = 1; i < FETCH_ATTEMPTS; i++) assert.equal(voiceFetchFailed(miss, "no audio yet", NOW), "retry");
  assert.equal(miss.voice.attempts, FETCH_ATTEMPTS - 1);
  assert.equal(miss.text, PENDING_TEXT);
  assert.equal(voiceFetchFailed(miss, "no audio yet", NOW), "failed");
  assert.deepEqual([miss.voice.status, miss.voice.attempts, miss.text], ["failed", FETCH_ATTEMPTS, "[voice note, not transcribed: no audio yet]"]);
});

test("fetching: a miss rests a minute before the next try, however soon the next read comes", () => {
  const miss = note("m", 1);
  assert.equal(voiceFetchFailed(miss, "no audio yet", NOW), "retry");
  assert.equal(miss.voice.triedAt, NOW);
  const ids = (now) => voiceToFetch([miss], G, undefined, now).map((m) => m.id);
  assert.deepEqual(ids(NOW + 5000), [], "a read seconds later skips it");
  assert.deepEqual(ids(NOW + FETCH_SPACING_MS - 1), []);
  assert.deepEqual(ids(NOW + FETCH_SPACING_MS), ["m"], "a minute on, it's tried again");
  assert.deepEqual(voiceToFetch([miss], G).map((m) => m.id), ["m"], "without a time, no rest");
  assert.deepEqual(voiceToFetch([note("fresh", 1)], G, undefined, NOW).map((m) => m.id), ["fresh"], "a note never tried goes at once");
});

test("the queue: saved notes oldest first, a failed run tried once more after a pause, then given up", () => {
  const messages = [note("later", 1, { wav: "/l.wav" }), note("first", 5, { wav: "/f.wav" }), note("nowav", 9), note("done", 9, { status: "done", wav: "/d.wav" })];
  assert.equal(nextVoiceJob(messages, NOW).id, "first");
  const first = messages[1];
  assert.equal(voiceRunFailed(first, "whisper exited 1", NOW), "retry");
  assert.deepEqual([first.voice.runs, first.voice.retryAt, first.voice.wav], [1, NOW + RETRY_MS, "/f.wav"]);
  assert.equal(nextVoiceJob(messages, NOW).id, "later", "the one in its pause waits");
  assert.equal(nextVoiceJob(messages, NOW + RETRY_MS).id, "first");
  assert.equal(voiceRunFailed(first, "whisper exited 1", NOW), "failed");
  assert.deepEqual([first.voice.status, first.voice.runs, first.voice.wav, first.text], ["failed", 2, undefined, "[voice note, not transcribed: whisper exited 1]"]);
  assert.equal(nextVoiceJob([], NOW), null);
});

test("done sets the text, unless the note was given up on meanwhile", () => {
  const m = note("a", 1, { wav: "/a.wav", error: "x", retryAt: 5 });
  assert.equal(voiceDone(m, " Merhaba Alex ", NOW), true);
  assert.deepEqual(m.voice, { status: "done", since: NOW, attempts: 0, runs: 0 });
  assert.equal(m.text, "[voice, transcribed] Merhaba Alex");
  const late = note("b", 30);
  expireVoice([late], NOW, 20 * MIN);
  assert.equal(voiceDone(late, "too late", NOW), false);
  assert.equal(late.text, "[voice note, not transcribed: took too long]");
});

test("a pending note holds its thread for the wait, then fails with took too long", () => {
  const young = note("young", 5);
  const old = note("old", 25, { wav: "/o.wav" });
  const done = note("done", 40, { status: "done" });
  assert.equal(holdsThread(young, NOW, 20 * MIN), true);
  assert.equal(holdsThread(old, NOW, 20 * MIN), false);
  assert.equal(holdsThread(done, NOW, 20 * MIN), false);
  assert.equal(holdsThread({ id: "plain", seenAt: NOW }, NOW, 20 * MIN), false);
  const gone = expireVoice([young, old, done], NOW, 20 * MIN);
  assert.deepEqual(gone.map((m) => m.id), ["old"]);
  assert.deepEqual([old.voice.status, old.voice.error, old.voice.wav, old.text], ["failed", "took too long", undefined, "[voice note, not transcribed: took too long]"]);
  assert.equal(young.voice.status, "pending");
  assert.equal(countPending([young, old, done, note("x", 1, {}, { group: "Other" })], G), 1);
});

test("encodeWav: a 16-bit mono PCM header and the samples, clamped", () => {
  const wav = encodeWav(new Float32Array([0, 1, -1, 0.5, 2, Number.NaN]), 16000);
  const b = Buffer.from(wav);
  assert.equal(b.length, 44 + 6 * 2);
  assert.equal(b.toString("ascii", 0, 4), "RIFF");
  assert.equal(b.readUInt32LE(4), 36 + 12);
  assert.equal(b.toString("ascii", 8, 16), "WAVEfmt ");
  assert.deepEqual([b.readUInt32LE(16), b.readUInt16LE(20), b.readUInt16LE(22), b.readUInt32LE(24), b.readUInt32LE(28), b.readUInt16LE(32), b.readUInt16LE(34)], [16, 1, 1, 16000, 32000, 2, 16]);
  assert.equal(b.toString("ascii", 36, 40), "data");
  assert.equal(b.readUInt32LE(40), 12);
  assert.deepEqual([0, 1, 2, 3, 4, 5].map((i) => b.readInt16LE(44 + i * 2)), [0, 32767, -32768, 16384, 32767, 0]);
  assert.equal(isWav(b), true);
  assert.equal(isWav(b.subarray(0, 50)), false, "data shorter than the header says");
  assert.equal(isWav(Buffer.from("RIFF....not a wav at all, just text padding it out to length")), false);
  assert.equal(Buffer.from(encodeWav(new Float32Array(16000 * 180), 16000)).length, 5_760_044, "three minutes: 5.8 MB");
});

test("mixDown averages channels; toBase64 matches Buffer's", () => {
  assert.deepEqual([...mixDown([new Float32Array([1, 0.5]), new Float32Array([0, -0.5, 9])])], [0.5, 0]);
  const one = new Float32Array([0.25]);
  assert.equal(mixDown([one]), one);
  const bytes = new Uint8Array(100_000).map((_, i) => (i * 7) % 256);
  assert.equal(toBase64(bytes), Buffer.from(bytes).toString("base64"));
  assert.equal(toBase64(new Uint8Array(0)), "");
});

test("PAGE_WAV is self-contained: the text sent into the page encodes like the module", () => {
  const page = new Function(`${PAGE_WAV}; return { encodeWav, mixDown, toBase64 };`)();
  const samples = new Float32Array([0, 0.3, -0.7, 1]);
  assert.deepEqual(page.encodeWav(samples, 16000), encodeWav(samples, 16000));
  assert.equal(page.toBase64(new Uint8Array([1, 2, 3, 250])), toBase64(new Uint8Array([1, 2, 3, 250])));
});

// JS_FETCH_VOICE in a fake page: a chat with one voice row, a fetch that hands back bytes and an
// OfflineAudioContext that "decodes" them into two channels. kind: "audio" (an <audio> in the row, older
// builds), "download" (older builds, not downloaded yet), "play" (today's: the play button hands a
// detached <audio> its blob and calls play()), "none".
function voicePage({ kind = "audio", decodeError = null, appears = true } = {}) {
  const calls = { fetch: [], decode: 0, clicks: 0, played: 0, rejected: 0 };
  class HTMLMediaElement {
    play() { calls.played++; return Promise.resolve(); }
  }
  const originalPlay = HTMLMediaElement.prototype.play;
  const row = new El("div", { "data-id": "3B6CFEDF157CEFE571C2" }, [new El("div", { "data-testid": "ptt_audio_body" }, [])]);
  if (kind === "audio") row.append(new El("audio", { src: "blob:https://web.whatsapp.com/voice-1" }));
  if (kind === "download") {
    const btn = new El("button", { "aria-label": "Download voice message" }, [new El("span", { "data-icon": "audio-download" })]);
    btn.click = () => { calls.clicks++; if (appears) row.append(new El("audio", { src: "blob:https://web.whatsapp.com/voice-2" })); };
    row.append(btn);
  }
  if (kind === "play") {
    const speed = new El("button", { "aria-label": "Change playback speed, currently 1×" });
    speed.click = () => { throw new Error("the speed button isn't play"); };
    const btn = new El("button", { "aria-label": "Play voice message", type: "button" });
    btn.click = () => {
      calls.clicks++;
      const player = Object.assign(new HTMLMediaElement(), { src: "blob:https://web.whatsapp.com/voice-3" }); // not in the page
      player.play().catch((e) => { calls.rejected++; calls.error = e.name; });
    };
    row.append(speed);
    row.append(btn);
  }
  const doc = new El("html", {}, [new El("body", {}, [new El("div", { id: "main" }, [row])])]);
  const left = new Float32Array([0.5, -0.5, 1, 0]);
  const right = new Float32Array([0.5, 0.5, 0, 0]);
  class OfflineAudioContext {
    constructor(ch, len, rate) { this.rate = rate; }
    async decodeAudioData(buf) {
      calls.decode++;
      if (decodeError) throw new Error(decodeError);
      assert.equal(buf.byteLength, 3);
      return { numberOfChannels: 2, sampleRate: this.rate, duration: 4 / this.rate, getChannelData: (c) => (c ? right : left) };
    }
  }
  const fetch = async (url) => { calls.fetch.push(url); return { arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer }; };
  const run = (id = "3B6CFEDF157CEFE571C2") => new Function("document", "fetch", "OfflineAudioContext", "HTMLMediaElement", "DOMException", "btoa", "setTimeout", `return ${JS_FETCH_VOICE(id)};`)(doc, fetch, OfflineAudioContext, HTMLMediaElement, DOMException, btoa, (f) => f());
  return { run, calls, restored: () => HTMLMediaElement.prototype.play === originalPlay };
}

test("JS_FETCH_VOICE: an <audio> in the row, decoded at 16 kHz, mixed to one channel, as a WAV", async () => {
  const p = voicePage();
  const r = await p.run();
  assert.equal(r.ok, true);
  assert.equal(r.how, "audio");
  assert.equal(r.seconds, 4 / 16000);
  assert.equal(r.bytes, 3);
  assert.deepEqual(p.calls.fetch, ["blob:https://web.whatsapp.com/voice-1"]);
  const wav = Buffer.from(r.wav, "base64");
  assert.equal(isWav(wav), true);
  assert.equal(wav.readUInt32LE(24), 16000);
  assert.deepEqual([0, 1, 2, 3].map((i) => wav.readInt16LE(44 + i * 2)), [16384, 0, 16384, 0], "the two channels averaged");
});

test("JS_FETCH_VOICE, today's build: the play button's blob is taken with play() refused, so nothing plays", async () => {
  const p = voicePage({ kind: "play" });
  const r = await p.run();
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.how, "play-blocked");
  assert.deepEqual(p.calls.fetch, ["blob:https://web.whatsapp.com/voice-3"]);
  assert.equal(p.calls.clicks, 1);
  assert.equal(p.calls.played, 0, "the real play() never ran");
  assert.deepEqual([p.calls.rejected, p.calls.error], [1, "NotAllowedError"], "the player hears what a browser says when it won't autoplay");
  assert.equal(p.restored(), true, "play() is put back");
});

test("JS_FETCH_VOICE: an older build's download button, and the ways it comes back empty", async () => {
  const p = voicePage({ kind: "download" });
  const r = await p.run();
  assert.equal(r.ok, true);
  assert.equal(r.how, "download");
  assert.equal(p.calls.clicks, 1);
  assert.deepEqual(p.calls.fetch, ["blob:https://web.whatsapp.com/voice-2"]);
  assert.deepEqual(await voicePage({ kind: "download", appears: false }).run(), { ok: false, reason: "downloading" });
  assert.deepEqual(await voicePage({ kind: "none" }).run(), { ok: false, reason: "no audio yet" });
  assert.deepEqual(await voicePage().run("false_gone"), { ok: false, reason: "not on screen" });
  assert.deepEqual(await voicePage({ decodeError: "Unable to decode audio data" }).run(), { ok: false, reason: "decode: Unable to decode audio data" });
});

test("VOICE_ROW and VOICE_LENGTH read today's voice row, and older builds' icons", () => {
  const row = (children) => new El("div", { "data-id": "x" }, children);
  const isVoice = (r) => new Function(`return (${voice.VOICE_ROW})`)()(r);
  const length = (r) => new Function(`return (${voice.VOICE_LENGTH})`)()(r);
  const today = row([new El("div", { "data-testid": "ptt_audio_body" }, [
    new El("button", { "aria-label": "Play voice message" }),
    new El("div", { role: "slider", "aria-label": "Voice note progress slider", "aria-valuetext": "0:00/2:48", "aria-valuemax": "168" }),
  ])]);
  assert.equal(isVoice(today), true);
  assert.equal(length(today), "2:48");
  assert.equal(isVoice(row([new El("span", { "data-icon": "audio-play" })])), true);
  assert.equal(isVoice(row([new El("span", { "aria-label": "Voice message" })])), true);
  assert.equal(isVoice(row([new El("img", { src: "blob:x" }), new El("span", { "aria-label": "Forward media" })])), false, "a photo isn't a voice note");
  assert.equal(length(row([new El("div", { role: "slider", "aria-valuemax": "75" })])), "1:15");
  assert.equal(length(row([])), "");
});

test("saveWav: a private file named by a hash of the id; anything else is refused", () => {
  const dir = tmp();
  try {
    const vdir = join(dir, "work", "voice");
    const b64 = Buffer.from(encodeWav(new Float32Array(10), 16000)).toString("base64");
    const { file, bytes } = saveWav(vdir, "false_g@g.us_3EB0_60123456789@c.us", b64);
    assert.equal(file, voiceFile(vdir, "false_g@g.us_3EB0_60123456789@c.us"));
    assert.match(file, /\/[0-9a-f]{24}\.wav$/);
    assert.doesNotMatch(file, /60123456789/, "no phone number in the file name");
    assert.equal(bytes, 64);
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal(statSync(vdir).mode & 0o777, 0o700);
    assert.throws(() => saveWav(vdir, "x", Buffer.from("not a wav").toString("base64")), /isn't a WAV/);
    assert.notEqual(voiceFile(vdir, "a"), voiceFile(vdir, "b"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("fetchVoiceNotes: saved WAVs for the notes the page decodes, a retry for the ones it can't yet", async () => {
  const dir = tmp();
  try {
    const wav = Buffer.from(encodeWav(new Float32Array(32), 16000)).toString("base64");
    const messages = [note("good", 3), note("later", 2), note("other", 1, {}, { group: "Other" })];
    const asked = [];
    const evaluate = async (src, timeout) => {
      asked.push(timeout);
      return src.includes('"good"') ? { ok: true, wav, seconds: 168.04, bytes: 9000 } : { ok: false, reason: "no audio yet" };
    };
    const logs = [];
    const r = await fetchVoiceNotes({ evaluate, messages, group: G, dir, now: NOW, log: (l) => logs.push(l) });
    assert.deepEqual([r.saved, r.waiting, r.failed, r.bytes], [1, 1, 0, 108]);
    assert.deepEqual(asked, [120_000, 120_000]);
    assert.equal(messages[0].voice.wav, voiceFile(dir, "good"));
    assert.equal(messages[0].voice.seconds, 168);
    assert.ok(existsSync(messages[0].voice.wav));
    assert.equal(messages[1].voice.attempts, 1);
    assert.equal(messages[2].voice.attempts, 0, "another group's note waits for its own chat");
    asked.length = 0;
    const soon = await fetchVoiceNotes({ evaluate, messages, group: G, dir, now: NOW + 10_000, log: (l) => logs.push(l) });
    assert.deepEqual([soon.saved, soon.waiting, soon.failed, asked.length], [0, 0, 0, 0], "a read 10 s later leaves the miss resting");
    messages[1].voice.attempts = FETCH_ATTEMPTS - 1;
    const thrown = await fetchVoiceNotes({ evaluate: async () => { throw new Error("Runtime.evaluate got no answer in 120s"); }, messages, group: G, dir, now: NOW + FETCH_SPACING_MS, log: (l) => logs.push(l) });
    assert.equal(thrown.failed, 1);
    assert.equal(messages[1].text, "[voice note, not transcribed: Runtime.evaluate got no answer in 120s]");
    assert.match(logs.at(-1), /^error voice Automation Check: a \?:\?\? note's audio never came out of the page \(Runtime\.evaluate got no answer in 120s\)$/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("sweepVoiceFiles keeps only the WAVs pending notes still need", () => {
  const dir = tmp();
  try {
    for (const f of ["keep.wav", "keep.wav.0.part", "orphan.wav", "done.wav", "done.wav.1.part"]) writeFileSync(join(dir, f), "x");
    const messages = [note("k", 1, { wav: join(dir, "keep.wav") }), note("d", 1, { status: "failed", wav: join(dir, "done.wav") })];
    assert.equal(sweepVoiceFiles(dir, messages), 3);
    assert.deepEqual(readdirSync(dir).sort(), ["keep.wav", "keep.wav.0.part"], "whisper may have the note's parts right now");
    assert.equal(sweepVoiceFiles(join(dir, "missing"), messages), 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("whisper's arguments and output", () => {
  const a = whisperArgs({ model: "/m.bin", language: "auto", wavPath: "/w.wav" });
  const after = (flag) => a[a.indexOf(flag) + 1];
  assert.deepEqual([after("-m"), after("-l"), after("-t"), after("-f")], ["/m.bin", "auto", "4", "/w.wav"]);
  assert.ok(a.includes("-np") && !a.includes("-nt"), "without timestamps whisper leaves out sentences");
  assert.ok(!a.includes("-bs") && !a.includes("-bo"), "whisper's own beam: greedy lost half a Turkish clip");
  assert.equal(whisperArgs({ model: "m", language: "", wavPath: "w" })[3], "auto");
  assert.ok(!a.includes("--prompt"), "no words, no prompt");
  const w = whisperArgs({ model: "m", wavPath: "w", prompt: "Pusula, Santra." });
  assert.equal(w[w.indexOf("--prompt") + 1], "Pusula, Santra.");
  assert.equal(whisperText(" Altyazı M.K.\n"), "", "what silence taken for Turkish gave on the Pro");
  assert.equal(whisperText(" Merhaba Alex.\n Yarın ikide.\n [BLANK_AUDIO]\n\n"), "Merhaba Alex. Yarın ikide.");
  assert.equal(whisperText("[BLANK_AUDIO]\n[ Silence ]"), "");
  assert.equal(whisperText(" -\n"), "", "a lone dash is what a silent note gave on the Pro");
  assert.equal(whisperText(" 14:00'da.\n"), "14:00'da.");
  assert.equal(whisperText("\n[00:00:00.000 --> 00:00:04.120]   Merhaba Alex.\n[00:00:04.120 --> 00:00:07.000]   [BLANK_AUDIO]\n[00:00:07.000 --> 00:00:09.500]   Yarın [10:30] ikide.\n"), "Merhaba Alex. Yarın [10:30] ikide.");
  assert.equal(whisperText(undefined), "");
});

test("whisperMissing: the binary (a path or a name on PATH) and the model", () => {
  const dir = tmp();
  try {
    const bin = fakeWhisper(dir);
    const model = join(dir, "model.bin");
    writeFileSync(model, "m");
    assert.equal(whisperMissing({ whisperBin: bin, whisperModel: model }), "");
    assert.equal(whisperMissing({ whisperBin: "whisper-cli", whisperModel: model }, `/nowhere:${dir}`), "");
    assert.match(whisperMissing({ whisperBin: "whisper-cli", whisperModel: model }, "/nowhere"), /^whisper not installed \(no whisper-cli\)$/);
    assert.match(whisperMissing({ whisperBin: join(dir, "nope"), whisperModel: model }), /^whisper not installed \(no .*nope\)$/);
    assert.match(whisperMissing({ whisperBin: bin, whisperModel: join(dir, "gone.bin") }), /^whisper not installed \(no model at .*gone\.bin\)$/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("transcribe: the small model tells the language first, and is believed only when it's sure", async () => {
  assert.deepEqual(detectArgs({ model: "/s.bin", wavPaths: ["/w.wav", "/x.wav"] }), ["-m", "/s.bin", "-l", "auto", "-dl", "-t", "4", "-f", "/w.wav", "-f", "/x.wav"]);
  const said = (file, l) => `main: processing '${file}' (143040 samples, 8.9 sec), 4 threads, lang = auto ...\n${l ? `whisper_full_with_state: auto-detected language: ${l[0]} (p = ${l[1]})\n` : ""}`;
  assert.deepEqual(detectedLanguages(said("/w.wav", ["tr", "0.992001"]) + said("/x.wav") + said("/y.wav", ["en", "0.5"]), ["/w.wav", "/x.wav", "/y.wav"]),
    [{ language: "tr", sure: 0.992001 }, null, { language: "en", sure: 0.5 }], "a file it says nothing of doesn't get the next one's");
  assert.deepEqual(detectedLanguages("nothing", ["/w.wav"]), [null]);
  const dir = tmp();
  const saved = { ...process.env };
  try {
    const wavPath = join(dir, "note.wav");
    writeFileSync(wavPath, Buffer.from(encodeWav(new Float32Array(16), 16000)));
    const detectModel = join(dir, "small.bin");
    writeFileSync(detectModel, "m");
    process.env.FAKE_WHISPER_DUMP = join(dir, "dump.json");
    process.env.FAKE_WHISPER_MODE = "ok";
    const heard = async (said, over = {}) => {
      process.env.FAKE_WHISPER_LANG = said;
      const r = await transcribe({ whisperBin: fakeWhisper(dir), model: "/models/turbo.bin", detectModel, wavPath, ...over });
      const { args } = JSON.parse(readFileSync(join(dir, "dump.json"), "utf8"));
      assert.equal(r.text, TRANSCRIPT);
      assert.deepEqual([args[1], args[3]], ["/models/turbo.bin", r.languages[0]], "the large model writes it out, in that language");
      assert.equal(r.languages.length, 1);
      return r.languages[0];
    };
    assert.equal(await heard("tr 0.98"), "tr");
    assert.equal(await heard("en 0.84"), "auto", "not sure enough: the large model tells it");
    assert.equal(await heard(""), "auto", "a failed detection never costs the note");
    assert.equal(await heard("de 0.99", { language: "tr" }), "tr", "a language that was set is kept");
    assert.equal(await heard("tr 0.98", { detectModel: join(dir, "gone.bin") }), "auto", "no small model");
    rmSync(join(dir, "dump.json"));
    process.env.FAKE_WHISPER_LANG = "stop";
    await assert.rejects(transcribe({ whisperBin: fakeWhisper(dir), model: "/models/turbo.bin", detectModel, wavPath }), /was stopped \(SIGTERM\)/);
    assert.ok(JSON.parse(readFileSync(join(dir, "dump.json"), "utf8")).args.includes("-dl"), "stopping doesn't start the large one");
  } finally {
    process.env = saved;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("transcribe: a note that switches language is written out stretch by stretch, each in its own", async () => {
  const dir = tmp();
  const saved = { ...process.env };
  try {
    // 36 seconds of talk with a pause every 9: four parts.
    const samples = new Float32Array(36 * 16000);
    for (let i = 0; i < samples.length; i++) samples[i] = i % (9 * 16000) < 8.5 * 16000 ? Math.sin(i / 9) * 0.4 : 0;
    const wavPath = join(dir, "note.wav");
    writeFileSync(wavPath, Buffer.from(encodeWav(samples, 16000)));
    const detectModel = join(dir, "small.bin");
    writeFileSync(detectModel, "m");
    const calls = join(dir, "calls.jsonl");
    process.env.FAKE_WHISPER_CALLS = calls;
    process.env.FAKE_WHISPER_MODE = "echo";
    const run = async (languages) => {
      rmSync(calls, { force: true });
      process.env.FAKE_WHISPER_LANG = languages;
      const r = await transcribe({ whisperBin: fakeWhisper(dir), model: "/models/turbo.bin", detectModel, wavPath, prompt: "Pusula." });
      assert.deepEqual(readdirSync(dir).filter((f) => f.endsWith(".part")), [], "nothing of the audio is left behind");
      return { ...r, runs: readFileSync(calls, "utf8").trim().split("\n").map((l) => JSON.parse(l)) };
    };
    const mixed = await run("en 0.98,tr 0.99,tr 0.4,en 0.97");
    assert.deepEqual(mixed.languages, ["en", "tr", "en"], "the part it wasn't sure of goes with the one before");
    assert.equal(mixed.text, "en 9s tr 18s en 9s", "in the order it was said, nothing left out");
    assert.deepEqual(mixed.runs.map((r) => r.args.includes("-dl")), [true, false, false, false], "one look for all parts, then a run per stretch");
    assert.ok(mixed.runs.slice(1).every((r) => r.args.includes("Pusula.")), "each gets the chat's names");
    const one = await run("tr 0.98,tr 0.99,en 0.6,tr 0.97");
    assert.deepEqual([one.languages, one.text], [["tr"], "tr 36s"], "one language: the note stays whole");
    assert.deepEqual(one.heard.map((f) => [f.language, f.sure]), [["tr", 0.98], ["tr", 0.99], ["en", 0.6], ["tr", 0.97]], "what each part sounded like, sure or not");
    assert.equal(one.runs[1].args.at(-1), wavPath);
    assert.deepEqual((await run("en 0.5,tr 0.6,tr 0.4,en 0.7")).languages, ["auto"], "never sure: the large model tells it");
    process.env.FAKE_WHISPER_MODE = "fail";
    await assert.rejects(run("en 0.98,tr 0.99,tr 0.98,en 0.97"), /whisper exited 1/);
    assert.deepEqual(readdirSync(dir).filter((f) => f.endsWith(".part")), []);
  } finally {
    process.env = saved;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("transcribe: the arguments whisper gets, its text, and every way it can fail", async () => {
  const dir = tmp();
  const saved = { ...process.env };
  try {
    const bin = fakeWhisper(dir);
    const wavPath = join(dir, "note.wav");
    writeFileSync(wavPath, Buffer.from(encodeWav(new Float32Array(16), 16000)));
    process.env.FAKE_WHISPER_DUMP = join(dir, "dump.json");
    process.env.FAKE_WHISPER_MODE = "ok";
    const r = await transcribe({ whisperBin: bin, model: "/models/turbo.bin", wavPath, language: "tr" });
    assert.equal(r.text, TRANSCRIPT, "segments joined, [BLANK_AUDIO] dropped, a letter split across chunks intact");
    assert.ok(r.seconds > 0 && r.seconds < 10);
    const args = JSON.parse(readFileSync(join(dir, "dump.json"), "utf8")).args;
    const after = (flag) => args[args.indexOf(flag) + 1];
    assert.deepEqual([after("-m"), after("-l"), after("-f")], ["/models/turbo.bin", "tr", wavPath]);
    assert.ok(args.includes("-np"));
    process.env.FAKE_WHISPER_MODE = "empty";
    assert.equal((await transcribe({ whisperBin: bin, model: "m", wavPath })).text, "");
    process.env.FAKE_WHISPER_MODE = "fail";
    await assert.rejects(transcribe({ whisperBin: bin, model: "m", wavPath }), /^Error: whisper exited 1 \[.*failed to load model\]$/s);
    await assert.rejects(transcribe({ whisperBin: bin, model: "m", wavPath: join(dir, "gone.wav") }), /whisper exited 2 \[.*input file not found/s);
    process.env.FAKE_WHISPER_MODE = "usage";
    await assert.rejects(transcribe({ whisperBin: bin, model: "m", wavPath }), /^Error: whisper failed \[.*error: unknown argument: -bs 1 -bo 1\]$/s, "it exits 0 after a bad argument");
    process.env.FAKE_WHISPER_MODE = "slow";
    const t0 = Date.now();
    await assert.rejects(transcribe({ whisperBin: bin, model: "m", wavPath, timeoutMs: 400 }), /whisper took longer than 0 min and was stopped/);
    assert.ok(Date.now() - t0 < 8000);
    await assert.rejects(transcribe({ whisperBin: join(dir, "no-such-whisper"), model: "m", wavPath }), /^Error: couldn't start whisper \(.*no-such-whisper\): .*ENOENT/);
  } finally {
    process.env = saved;
    rmSync(dir, { recursive: true, force: true });
  }
});

// transcribeNext with fakes around one state's messages.
function queue(messages, result) {
  const q = { removed: [], logs: [], saves: 0, posted: [], stopping: false, files: new Set(messages.map((m) => m.voice?.wav).filter(Boolean)) };
  q.ctx = {
    messages: () => messages,
    now: () => NOW,
    cfg: { whisperBin: "w", model: "m", language: "auto", timeoutMs: 1000 },
    transcribe: async (opts) => { q.opts = opts; if (result instanceof Error) throw result; return result; },
    exists: (p) => q.files.has(p),
    remove: (p) => { q.removed.push(p); q.files.delete(p); },
    save: () => { q.saves++; },
    log: (l) => q.logs.push(l),
    stopping: () => q.stopping,
    transcribed: async (m, text) => { q.posted.push([m.id, text]); },
  };
  return q;
}

test("transcribeNext: whisper gets the chat's words, and the text is kept with its names fixed", async () => {
  const m = note("a", 4, { wav: "/v/a.wav", seconds: 9 });
  const q = queue([m], { text: "Pusla hazır", seconds: 9 });
  q.ctx.prompt = (x) => `${x.group} words.`;
  q.ctx.fixed = async (x, text) => { assert.ok(q.files.has("/v/a.wav"), "a crash meanwhile still has the audio"); return text.replace("Pusla", "Pusula"); };
  await transcribeNext(q.ctx);
  assert.equal(q.opts.prompt, `${m.group} words.`);
  assert.equal(m.text, "[voice, transcribed] Pusula hazır");
  assert.deepEqual(q.posted, [["a", "Pusula hazır"]]);
  assert.deepEqual(q.removed, ["/v/a.wav"]);
  const m2 = note("b", 4, { wav: "/v/b.wav", seconds: 9 });
  const q2 = queue([m2], { text: "Pusla hazır", seconds: 9 });
  q2.ctx.fixed = async () => { throw new Error("claude timed out"); };
  await transcribeNext(q2.ctx);
  assert.equal(m2.text, "[voice, transcribed] Pusla hazır", "whisper's own text when Claude can't be asked");
  assert.match(q2.logs[0], /transcript not checked \(claude timed out\)/);
});

test("transcribeNext: a note through whisper, its WAV gone, one log line without the text", async () => {
  const m = note("a", 4, { wav: "/v/a.wav", seconds: 168 });
  const q = queue([m], { text: "Merhaba Alex", seconds: 270.4 });
  assert.equal(await transcribeNext(q.ctx), true);
  assert.equal(q.opts.wavPath, "/v/a.wav");
  assert.equal(m.text, "[voice, transcribed] Merhaba Alex");
  assert.equal(m.voice.status, "done");
  assert.deepEqual(q.removed, ["/v/a.wav"]);
  assert.deepEqual(q.logs, ["voice Automation Check: 2:48 note transcribed in 270s"]);
  const parts = queue([note("p", 4, { wav: "/v/p.wav", seconds: 52 })], { text: "Ok, tamam", seconds: 61, languages: ["tr"], heard: [{ language: "en", sure: 0.71 }, { language: "tr", sure: 0.994 }, null] });
  await transcribeNext(parts.ctx);
  assert.deepEqual(parts.logs, ["voice Automation Check: 0:52 note transcribed in 61s (tr; its parts: en 0.71, tr 0.99, ?)"], "a switch it wasn't sure of can be read back");
  assert.deepEqual(q.posted, [["a", "Merhaba Alex"]]);
  assert.ok(q.saves >= 1);
  assert.equal(await transcribeNext(q.ctx), false, "nothing left");
});

test("transcribeNext: a failure is tried once more, then the note fails and its WAV goes", async () => {
  const m = note("a", 4, { wav: "/v/a.wav", seconds: 30 });
  const q = queue([m], new Error("whisper exited 1 [failed to load model]"));
  await transcribeNext(q.ctx);
  assert.deepEqual([m.voice.status, m.voice.runs, q.removed.length], ["pending", 1, 0]);
  assert.match(q.logs[0], /^error voice Automation Check: a 0:30 note didn't transcribe \(whisper exited 1 \[failed to load model\]\); trying once more in 2 minutes$/);
  assert.equal(await transcribeNext(q.ctx), false, "it waits out its pause");
  m.voice.retryAt = NOW;
  await transcribeNext(q.ctx);
  assert.deepEqual([m.voice.status, m.text, q.removed], ["failed", "[voice note, not transcribed: whisper exited 1 [failed to load model]]", ["/v/a.wav"]]);
  assert.match(q.logs[1], /given up$/);
  assert.deepEqual(q.posted, []);
});

test("transcribeNext: no speech, a missing WAV, a note given up on mid-run, and stopping", async () => {
  const quiet = note("q", 4, { wav: "/v/q.wav" });
  const q1 = queue([quiet], { text: "", seconds: 3 });
  await transcribeNext(q1.ctx);
  assert.deepEqual([quiet.voice.status, quiet.text, q1.removed], ["failed", "[voice note, not transcribed: no speech heard]", ["/v/q.wav"]]);

  const lost = note("l", 4, { wav: "/v/l.wav" });
  const q2 = queue([lost], { text: "x", seconds: 1 });
  q2.files.clear();
  await transcribeNext(q2.ctx);
  assert.deepEqual([lost.voice.status, lost.voice.wav], ["pending", undefined], "fetched again on the next read");
  assert.match(q2.logs[0], /saved audio went missing/);

  const late = note("t", 4, { wav: "/v/t.wav" });
  const q3 = queue([late], { text: "late", seconds: 1 });
  q3.ctx.transcribe = async () => { expireVoice([late], NOW, 0); return { text: "late", seconds: 1 }; };
  await transcribeNext(q3.ctx);
  assert.equal(late.text, "[voice note, not transcribed: took too long]");
  assert.deepEqual([q3.removed, q3.posted], [["/v/t.wav"], []]);

  const stopped = note("s", 4, { wav: "/v/s.wav" });
  const q4 = queue([stopped], new Error("whisper was stopped (SIGTERM)"));
  q4.ctx.transcribe = async () => { q4.stopping = true; throw new Error("whisper was stopped (SIGTERM)"); };
  assert.equal(await transcribeNext(q4.ctx), false);
  assert.deepEqual([stopped.voice.status, stopped.voice.runs, q4.removed], ["pending", 0, []], "it runs again after the restart");
});

const freePort = () => new Promise((resolve) => {
  const s = net.createServer();
  s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

test("postBack: the transcript goes to the watcher's own draft queue, for the note's chat only", async () => {
  const got = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => { body += d; });
    req.on("end", () => {
      got.push({ method: req.method, url: req.url, host: req.headers.host, origin: req.headers.origin, type: req.headers["content-type"], secret: req.headers["x-mana-secret"], user: req.headers["x-mana-user"], body: JSON.parse(body) });
      res.writeHead(req.url === "/drafts" ? 201 : 404, { "content-type": "application/json" });
      res.end("{}");
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  try {
    const SECRET = "e2e-cockpit-secret-0123456789";
    const r = await postBack({ port, note: { id: "x", group: "+65 9466 5648" }, text: "Merhaba Alex", secret: SECRET });
    assert.deepEqual(r, { ok: true, status: 201 });
    assert.deepEqual(got[0], { method: "POST", url: "/drafts", host: `127.0.0.1:${port}`, origin: undefined, type: "application/json", secret: SECRET, user: "transcribe", body: { chat: "+65 9466 5648", text: "Merhaba Alex", from: "transcribe", kind: "transcript", replyTo: "x", auto: true } });
    await postBack({ port, note: { id: "x", group: "+65 9466 5648" }, text: "Kısa özet", kind: "summary" });
    assert.deepEqual([got[1].secret, got[1].user, got[1].body], [undefined, undefined, { chat: "+65 9466 5648", text: "Kısa özet", from: "transcribe", kind: "summary", replyTo: "x" }], "no secret: no headers and no auto, so the draft waits for approval");
  } finally {
    server.close();
  }
  const notFound = http.createServer((req, res) => { req.resume(); res.writeHead(404); res.end("not found"); });
  await new Promise((r) => notFound.listen(0, "127.0.0.1", r));
  try {
    assert.deepEqual(await postBack({ port: notFound.address().port, note: { group: G }, text: "t" }), { ok: false, status: 404, error: "HTTP 404" });
  } finally {
    notFound.close();
  }
  assert.deepEqual(await postBack({ port: await freePort(), note: { group: G }, text: "t" }), { ok: false, error: "ECONNREFUSED" });
});

test("postBack: the cockpit secret goes along when there is one, and the answer says what became of the draft", async () => {
  const got = [];
  const server = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      got.push(req.headers["x-mana-secret"]);
      const secret = req.headers["x-mana-secret"];
      if (secret === "wrong") { res.writeHead(403, { "content-type": "application/json" }); return res.end(JSON.stringify({ error: 'chat "x" is not in sendTo or the watched groups' })); }
      res.writeHead(201, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, draft: { id: "abcdefgh", status: secret ? "approved" : "pending", text: "never logged" } }));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  try {
    assert.deepEqual(await postBack({ port, note: { group: G }, text: "t", secret: "s".repeat(20) }), { ok: true, status: 201, draft: "approved", id: "abcdefgh" });
    assert.deepEqual(await postBack({ port, note: { group: G }, text: "t" }), { ok: true, status: 201, draft: "pending", id: "abcdefgh" });
    assert.deepEqual(await postBack({ port, note: { group: G }, text: "t", secret: "wrong" }), { ok: false, status: 403, error: 'HTTP 403: chat "x" is not in sendTo or the watched groups' });
    assert.deepEqual(got, ["s".repeat(20), undefined, "wrong"], "no header at all without a secret");
  } finally {
    server.close();
  }
});

test("postBacker: only for a chat that posts back automatically, never from a dry run, one log line without the text", async () => {
  const SECRET = "e2e-cockpit-secret-0123456789";
  const logs = [];
  const posted = [];
  const note = { id: "n", group: G };
  const answers = [];
  const post = async (o) => { posted.push(o); return answers.shift(); };
  const on = () => ({ name: G, voice: "everyone" });
  const back = postBacker({ port: 1, secret: SECRET, log: (l) => logs.push(l), post });
  assert.equal(await back({ name: G, voice: "me" }, note, "Merhaba Alex"), "none");
  assert.equal(await back(undefined, note, "Merhaba Alex"), "none", "a chat gone from groups.json posts nothing");
  assert.equal(await postBacker({ port: 1, secret: SECRET, dry: "fixture run", log: (l) => logs.push(l), post })(on(), note, "Merhaba Alex"), "dry");
  assert.deepEqual(posted, []);
  answers.push({ ok: true, status: 201, draft: "approved" }, { ok: true, status: 201, draft: "pending" }, { ok: false, status: 404, error: "HTTP 404" },
    { ok: false, error: "ECONNREFUSED" }, { ok: false, status: 503, error: "HTTP 503: drafts need the watcher running as a service, not --once" }, { ok: false, error: "no answer in 10s" });
  assert.equal(await back(on(), note, "Merhaba Alex"), "approved");
  assert.deepEqual(posted[0], { port: 1, note, text: "Merhaba Alex", secret: SECRET, kind: "transcript" });
  assert.equal(await back(on(), note, "Merhaba Alex"), "pending", "the queue's answer comes back");
  assert.deepEqual([posted[1].kind, posted[1].secret], ["transcript", SECRET]);
  assert.equal(await back(on(), note, "Merhaba Alex"), "failed");
  assert.equal(await back(on(), note, "Merhaba Alex"), "failed");
  await back(on(), note, "Merhaba Alex");
  await back(on(), note, "Merhaba Alex");
  assert.deepEqual(logs, [
    "voice Automation Check: would post back 12 chars (fixture run)",
    "voice Automation Check: posted back 12 chars, going out now",
    "voice Automation Check: posted back 12 chars, waiting for Alex's approval",
    "voice Automation Check: would post back 12 chars (drafts route not there yet)",
    "voice Automation Check: would post back 12 chars (drafts route not there yet)",
    "voice Automation Check: would post back 12 chars (the drafts route answered HTTP 503: drafts need the watcher running as a service, not --once)",
    "voice Automation Check: would post back 12 chars (no answer in 10s)",
  ]);
  assert.doesNotMatch(logs.join("\n"), /Merhaba/);
});

test("postBacker: without a secret the queue will take, transcripts still go, plain, and the log says once why they wait", async () => {
  for (const secret of ["", "short-secret"]) {
    const logs = [];
    const posted = [];
    const back = postBacker({ port: 1, secret, log: (l) => logs.push(l), post: async (o) => { posted.push(o); return { ok: true, status: 201, draft: "pending" }; } });
    const group = { name: G, voice: "everyone" };
    await back(group, { group: G }, "bir");
    await back(group, { group: G }, "iki");
    assert.deepEqual(posted.map((o) => o.secret), ["", ""], `"${secret}" isn't sent: the queue would call it wrong`);
    assert.deepEqual(logs, [
      "voice: replies go back without approval only with WA_COCKPIT_SECRET (16+ characters); until it's set each one waits for Alex's approval",
      "voice Automation Check: posted back 3 chars, waiting for Alex's approval",
      "voice Automation Check: posted back 3 chars, waiting for Alex's approval",
    ]);
  }
  const logs = [];
  const off = postBacker({ port: 1, secret: "", log: (l) => logs.push(l), post: async () => assert.fail("nothing posted") });
  assert.equal(await off({ name: G, voice: "me" }, { group: G }, "bir"), "none");
  assert.deepEqual(logs, [], "a chat that posts nothing back on its own misses no secret");
});

test("postBacker: in a group Mana's own account is in, the transcript goes out there and never from the owner's account", async () => {
  const SECRET = "e2e-cockpit-secret-0123456789";
  const setUp = (answers, o = {}) => {
    const w = { posted: [], waits: [], logs: [], note: note("n", 1) };
    w.back = postBacker({
      port: 1, secret: SECRET, log: (l) => w.logs.push(l), now: () => NOW, sleep: async (ms) => { w.waits.push(ms); },
      via: (g) => (g.manaName ? { port: 2, chat: g.manaName } : null), post: async (p) => { w.posted.push(p); return answers.length > 1 ? answers.shift() : answers[0]; }, ...o,
    });
    return w;
  };
  const shared = { name: G, voice: "everyone", manaName: "Checks" };
  const ok = { ok: true, status: 201, draft: "approved", id: "d1" };
  const early = { ok: false, status: 409, error: "HTTP 409: not yet" };

  let w = setUp([ok]);
  assert.equal(await w.back(shared, w.note, "Merhaba"), "approved");
  assert.deepEqual(w.posted, [{ port: 2, chat: "Checks", note: w.note, text: "Merhaba", secret: SECRET, kind: "transcript" }]);
  assert.deepEqual([w.note.voice.reply, w.logs], [{ kind: "transcript", draft: "d1", at: NOW }, ["voice Automation Check: posted back 7 chars from Mana's account, going out now"]]);
  await w.back({ ...shared, manaName: undefined }, w.note, "Merhaba");
  assert.deepEqual([w.posted[1].port, "chat" in w.posted[1]], [1, false], "a chat without Mana: from the owner's account");
  assert.equal(await w.back({ ...shared, voice: "me" }, w.note, "Merhaba"), "none");

  // Mana's account hasn't read the note yet, or its watcher is just starting.
  w = setUp([early, { ok: false, error: "ECONNREFUSED" }, ok]);
  assert.equal(await w.back(shared, w.note, "Merhaba"), "approved");
  assert.deepEqual([w.posted.map((p) => p.port), w.waits], [[2, 2, 2], HAND_OVER_WAITS_MS.slice(0, 2)]);

  // What it never takes fails with its reason. Nothing falls back to the owner's account.
  for (const [answer, tries, why] of [
    [early, HAND_OVER_WAITS_MS.length + 1, "Mana's own WhatsApp didn't get that voice note"],
    [{ ok: false, error: "ECONNREFUSED" }, HAND_OVER_WAITS_MS.length + 1, "Mana's own WhatsApp isn't running"],
    [{ ok: false, status: 403, error: "HTTP 403: no" }, 1, "Mana's own WhatsApp refused it: HTTP 403: no"],
    [{ ok: false, error: "no answer in 10s" }, 1, "Mana's own WhatsApp didn't answer: no answer in 10s"],
  ]) {
    w = setUp([answer]);
    assert.equal(await w.back(shared, w.note, "Merhaba"), "failed");
    assert.deepEqual([w.posted.map((p) => p.port), w.note.voice.reply.error], [Array(tries).fill(2), why]);
  }
  w = setUp([early], { stopping: () => true });
  await w.back(shared, w.note, "Merhaba");
  assert.deepEqual([w.posted.length, w.waits], [1, []], "a watcher that stops doesn't wait");
  // Mana's queue takes nothing without the secret: this account's asks the owner.
  w = setUp([{ ok: true, status: 201, draft: "pending" }], { secret: "" });
  await w.back(shared, w.note, "Merhaba");
  assert.deepEqual(w.posted.map((p) => p.port), [1]);
});

test("a transcript in the chat is told from a message that only looks like it", () => {
  const msgs = [note("n", 5, { status: "done" }, { text: doneText("Yarın (saat 10) geliyorum.") }), note("p", 4)];
  const is = (text) => isPostedBack({ text }, msgs);
  assert.equal(is("(reply to: Elif Voice message (0:12)) Yarın (saat 10) geliyorum."), true);
  assert.equal(is("Re voice note 14:05: Yarın (saat 10) geliyorum."), true);
  assert.equal(is("Re voice note: Yarın (saat 10) geliyorum."), true);
  assert.equal(is("Re voice note (0:09)\nYarın (saat 10) geliyorum."), true);
  assert.equal(is("Yarın (saat 10) geliyorum."), false, "typed, and no reply to the note");
  assert.equal(is("(reply to: Elif Voice message (0:12)) Tamam."), false);
  assert.equal(is(PENDING_TEXT), false);
});

test("summarizer: Claude with no tools and its own role, the answer cleaned to three short lines", async () => {
  const calls = [];
  const run = async (o) => { calls.push(o); return { answer: "```\n- Yarın 10'da toplantı var.\n- Elif raporu getirecek.\n- Murat gelmeyecek.\n- Fazla satır\n```", costUsd: 0.004 }; };
  const s = await voice.summarizer({ run, claudeBin: "claude", model: "haiku" })("Transkript metni");
  assert.deepEqual(s, { text: "Yarın 10'da toplantı var.\nElif raporu getirecek.\nMurat gelmeyecek.", costUsd: 0.004 });
  assert.deepEqual({ ...calls[0], prompt: "" }, { claudeBin: "claude", model: "haiku", effort: "normal", capUsd: voice.SUMMARY_CAP_USD, mcpConfig: "", systemPrompt: voice.SUMMARY_SYSTEM, prompt: "", timeoutMs: voice.SUMMARY_TIMEOUT_MS });
  assert.match(calls[0].prompt, /1 to 3 short lines and at most 20 words, in the language it was spoken in/);
  assert.ok(calls[0].prompt.endsWith("Transkript metni"));
  await voice.summarizer({ run, claudeBin: "claude", model: "haiku" })("söz ".repeat(160));
  assert.match(calls.pop().prompt, /at most 40 words/, "a quarter of the note");
  await voice.summarizer({ run, claudeBin: "claude", model: "haiku", claude: () => ({ model: "claude-sonnet-5-6", effort: "high" }) })("Transkript");
  assert.deepEqual([calls[1].model, calls[1].effort], ["claude-sonnet-5-6", "high"], "the account's Claude");
  await assert.rejects(voice.summarizer({ run: async () => ({ answer: "", error: "claude reached the $0.15 cap before answering" }), claudeBin: "c", model: "m" })("t"), /cap/);
  await assert.rejects(voice.summarizer({ run: async () => ({ answer: "  \n " }), claudeBin: "c", model: "m" })("t"), /came back empty/);
  assert.equal(voice.cleanSummary("x".repeat(700)).length, voice.SUMMARY_MAX_CHARS);
  assert.equal(voice.cleanSummary("1. bir\n2) iki"), "bir\niki");
});

test("noteSummary: a long note's, made once and kept on it; a short one gets none and a dry run asks nothing", async () => {
  const logs = [];
  const log = (l) => logs.push(l);
  const long = "söz ".repeat(80).trim();
  const n = { id: "a", group: G, voice: { status: "done", seconds: 95 } };
  assert.deepEqual(await voice.noteSummary({ note: n, text: long, summarize: async (t) => ({ text: `Özet (${t.length})`, costUsd: 0.002 }), log, now: () => NOW }), { text: "Özet (319)", costUsd: 0.002 });
  assert.deepEqual(n.voice.summary, { text: "Özet (319)", at: NOW });
  const failing = async () => { throw new Error("claude reached the $0.15 cap before answering"); };
  const m = { id: "b", group: G, voice: { status: "done", seconds: 40 } };
  assert.equal(await voice.noteSummary({ note: m, text: long, summarize: failing, log, now: () => NOW }), null);
  assert.deepEqual(m.voice.summary, { error: "claude reached the $0.15 cap before answering", at: NOW });
  const never = () => assert.fail("not asked");
  assert.equal(await voice.noteSummary({ note: { group: G, voice: { seconds: 30 } }, text: long, summarize: never }), null, "30 seconds, however fast");
  assert.equal(await voice.noteSummary({ note: { group: G, voice: { seconds: 59 } }, text: "söz ".repeat(79), summarize: never }), null, "a minute with little said");
  assert.equal(await voice.noteSummary({ note: { group: G }, text: "söz ".repeat(79), summarize: never }), null, "no length known: its words");
  assert.equal(await voice.noteSummary({ note: { group: G, voice: { seconds: 40 } }, text: long, summarize: never, dry: "fixture run", log }), null);
  const o = { id: "c", group: G, voice: { status: "done", seconds: 40 } };
  assert.equal(await voice.noteSummary({ note: o, text: long, summarize: async () => ({ text: "x".repeat(160), costUsd: 0 }), log }), null);
  assert.equal(o.voice.summary, undefined, "over half as long as the note: not kept");
  assert.deepEqual(logs, ["voice Automation Check: summary of 319 chars in 10 chars, $0.002", "error voice Automation Check: no summary (claude reached the $0.15 cap before answering)", "voice Automation Check: would make a summary (fixture run)", "voice Automation Check: no summary kept, it was over half as long as the note"]);
});

test("summaryOf: one made before the rule shows only where a new note would get it", () => {
  const of = (words, summary, seconds = 60) => voice.summaryOf({ text: `[voice, transcribed] ${"söz ".repeat(words)}`, voice: { status: "done", seconds, summary: { text: summary } } });
  assert.equal(of(80, " Kısa özet \n"), "Kısa özet");
  assert.equal(of(79, "Kısa özet"), "");
  assert.equal(of(200, "Kısa özet", 28), "");
  assert.equal(of(80, "x".repeat(200)), "");
  assert.equal(voice.summaryOf({ text: "typed" }), "");
});

test("voiceSwitchedOff: a chat's pending notes fail once transcription is off; others stay", () => {
  const a = note("a", 3, { wav: "/v/a.wav" });
  const b = note("b", 2, {}, { group: "Other" });
  const c = note("c", 1, { status: "done" });
  assert.deepEqual(voiceSwitchedOff([a, b, c], G, "", NOW), []);
  assert.deepEqual(voiceSwitchedOff([a, b, c], G, "transcription is switched off", NOW).map((m) => m.id), ["a"]);
  assert.deepEqual([a.voice.status, a.voice.wav, a.text], ["failed", undefined, "[voice note, not transcribed: transcription is switched off]"]);
  assert.deepEqual([b.voice.status, c.voice.status], ["pending", "done"]);
});

test("voiceGate: the reason every note gets, checked each time, said in the log when it changes", () => {
  const dir = tmp();
  try {
    const bin = join(dir, "whisper-cli");
    const model = join(dir, "ggml-large-v3-turbo-q5_0.bin");
    const logs = [];
    const gate = voiceGate({ voice: true, whisperBin: bin, whisperModel: model }, (l) => logs.push(l));
    assert.equal(gate(), "whisper not installed");
    assert.equal(gate(), "whisper not installed");
    assert.deepEqual(logs, [`voice: notes won't be transcribed: whisper not installed (no ${bin})`], "said once");
    writeFileSync(bin, "");
    writeFileSync(model, "");
    assert.equal(gate(), "", "installed later: no restart needed");
    assert.equal(logs.at(-1), `voice: transcribing with ${bin} and ggml-large-v3-turbo-q5_0.bin`);
    const off = voiceGate({ voice: false, whisperBin: bin, whisperModel: model }, (l) => logs.push(l));
    assert.equal(off(), "transcription is switched off");
    assert.equal(logs.at(-1), "voice: notes won't be transcribed: WA_VOICE is off");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("wavSeconds: the length from the byte rate and the data chunk, past other chunks", () => {
  const plain = Buffer.from(encodeWav(new Float32Array(24_000), 16000));
  assert.equal(wavSeconds(plain), 1.5);
  // A WAV another tool wrote: a LIST chunk (odd-sized, padded) before the data.
  const list = Buffer.concat([Buffer.from("LIST"), Buffer.from([5, 0, 0, 0]), Buffer.from("INFOx"), Buffer.from([0])]);
  const other = Buffer.concat([plain.subarray(0, 36), list, plain.subarray(36)]);
  other.writeUInt32LE(other.length - 8, 4);
  assert.equal(wavSeconds(other), 1.5);
  assert.ok(Number.isNaN(wavSeconds(Buffer.from("OggS not a wav at all, not at all"))));
  assert.ok(Number.isNaN(wavSeconds(undefined)));
});

test("fixtureVoice: a fixture row's WAV stands in for the page; a note without one fails", () => {
  const dir = tmp();
  try {
    const vdir = join(dir, "work", "voice");
    writeFileSync(join(dir, "note.wav"), Buffer.from(encodeWav(new Float32Array(32_000), 16000)));
    writeFileSync(join(dir, "fake.wav"), "not a wav");
    const fresh = [note("rel", 5), note("abs", 4), note("none", 3), note("gone", 2), note("bad", 1), note("done", 1, { status: "done" })];
    const rows = [
      { id: "rel", voice: true, audio: "note.wav" }, { id: "abs", voice: true, audio: join(dir, "note.wav") }, { id: "none", voice: true },
      { id: "gone", voice: true, audio: "missing.wav" }, { id: "bad", voice: true, audio: "fake.wav" }, { id: "done", audio: "note.wav" },
    ];
    const r = fixtureVoice({ fresh, rows, dir: vdir, base: dir, now: NOW });
    assert.deepEqual([r.saved, r.failed], [2, 3]);
    assert.deepEqual(fresh.slice(0, 2).map((m) => [m.voice.wav, m.voice.seconds]), [[voiceFile(vdir, "rel"), 2], [voiceFile(vdir, "abs"), 2]]);
    assert.equal(statSync(fresh[0].voice.wav).mode & 0o777, 0o600);
    assert.deepEqual(fresh.slice(2, 5).map((m) => m.text), [
      "[voice note, not transcribed: no audio in the fixture]",
      "[voice note, not transcribed: the fixture's audio: ENOENT]",
      "[voice note, not transcribed: the fixture's audio isn't a WAV]",
    ]);
    assert.equal(fresh[5].voice.wav, undefined, "a note that isn't pending is left alone");
    assert.deepEqual(readdirSync(vdir).length, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("fetchSummary: the poll line's word on voice notes", () => {
  assert.equal(fetchSummary(null), "");
  assert.equal(fetchSummary({ saved: 0, waiting: 0, failed: 0, bytes: 0, ms: 0 }), "");
  assert.equal(fetchSummary({ saved: 1, waiting: 0, failed: 0, bytes: 56156, ms: 352 }), "1 voice note fetched in 0.4s");
  assert.equal(fetchSummary({ saved: 2, waiting: 1, failed: 1, bytes: 1, ms: 0, why: "no audio yet" }), "2 voice notes fetched, 1 voice note waiting for the audio (no audio yet), 1 voice note without audio");
});

test("voiceQueue: one run at a time, through every note that's ready, busy while it runs", async () => {
  const a = note("a", 3, { wav: "/v/a.wav", seconds: 5 });
  const b = note("b", 2, { wav: "/v/b.wav", seconds: 7 });
  const q = queue([a, b], { text: "Tamam", seconds: 1 });
  let inside = 0;
  let most = 0;
  q.ctx.transcribe = async () => { inside++; most = Math.max(most, inside); await new Promise((r) => setTimeout(r, 20)); inside--; return { text: "Tamam", seconds: 1 }; };
  const busy = [];
  const jobs = voiceQueue(q.ctx, (on) => busy.push(on));
  const first = jobs.kick();
  assert.equal(jobs.kick(), first, "a second kick gets the run already going");
  assert.equal(jobs.running(), true);
  await first;
  assert.deepEqual([a.voice.status, b.voice.status, most], ["done", "done", 1]);
  assert.deepEqual(busy, [true, false]);
  assert.equal(jobs.running(), false);
  assert.deepEqual(q.logs, ["voice Automation Check: 0:05 note transcribed in 1s", "voice Automation Check: 0:07 note transcribed in 1s"]);
  q.ctx.messages = () => { throw new Error("state went away"); };
  await jobs.kick();
  assert.match(q.logs.at(-1), /^error voice: Error: state went away/);
  assert.deepEqual(busy, [true, false, true, false]);
});
