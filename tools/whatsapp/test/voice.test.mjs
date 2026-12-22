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
  toBase64, isWav, PAGE_WAV, JS_FETCH_VOICE, voiceFile, saveWav, sweepVoiceFiles, fetchVoiceNotes, whisperArgs, whisperText,
  whisperMissing, transcribe, transcribeNext, postBack, transcribeOf, checkTranscribe, voiceOffFor,
  voiceSwitchedOff, voiceGate, wavSeconds, fixtureVoice, fetchSummary, voiceQueue, postBacker,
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

test("the voice settings: processing and both displays off, nothing posted back, unless the entry says so", () => {
  const OFF = { enabled: false, transcript: false, summary: false, postBack: "off", content: "transcript" };
  assert.deepEqual(transcribeOf({}), OFF);
  assert.deepEqual(transcribeOf({ transcribe: { transcript: false, summary: true } }), { ...OFF, enabled: true, summary: true });
  assert.deepEqual(transcribeOf({ transcribe: { transcript: false, summary: false, postBack: "auto", content: "summary" } }),
    { ...OFF, enabled: true, postBack: "auto", content: "summary" });

  assert.deepEqual(transcribeOf({ transcribe: { enabled: true } }), { ...OFF, enabled: true, transcript: true });
  assert.deepEqual(transcribeOf({ transcribe: { enabled: true, summary: true, telegram: false, postBack: "auto", content: "summary" } }),
    { enabled: true, transcript: true, summary: true, postBack: "auto", content: "summary" });
  assert.deepEqual(transcribeOf({ transcribe: { enabled: "yes", summary: 1, telegram: "no", postBack: "all", content: "both" } }), OFF, "what doesn't read is the default");
  assert.equal(transcribeOf({ transcribe: { summary: false, postBack: "auto", content: "summary" } }).postBack, "off", "legacy post-back stays off when transcription was off");
  // An older entry reads as it worked: on its own stays on its own, asking first is off now, a summary still made.
  const old = (t) => transcribeOf({ transcribe: { enabled: true, ...t } });
  assert.deepEqual(old({ postBack: "none", approval: "ask" }), { ...OFF, enabled: true, transcript: true });
  assert.deepEqual(old({ postBack: "transcript" }), { ...OFF, enabled: true, transcript: true, postBack: "auto" }, "saved before approval existed: its transcript went out on its own, and still does");
  assert.deepEqual(old({ postBack: "transcript", approval: "ask" }), { ...OFF, enabled: true, transcript: true });
  assert.deepEqual(old({ postBack: "summary", approval: "auto" }), { ...OFF, enabled: true, transcript: true, summary: true, postBack: "auto", content: "summary" });
  assert.deepEqual(old({ postBack: "summary" }), { ...OFF, enabled: true, transcript: true, summary: true, content: "summary" }, "a summary that waited for his yes: off, the summary still made for Send to chat");
  assert.deepEqual(old({ postBack: "summary", approval: "sometimes" }).postBack, "off");
  assert.deepEqual(old({ telegram: { transcript: false, summary: true } }), { ...OFF, enabled: true, transcript: true, summary: true });
  assert.deepEqual(old({ telegram: { transcript: false, summary: false } }), { ...OFF, enabled: true, transcript: true });
  assert.deepEqual(old({ telegram: { transcript: "no", summary: 1 } }), { ...OFF, enabled: true, transcript: true }, "the old default: the transcript to Telegram");
  // Both shapes check.
  assert.deepEqual(checkTranscribe(undefined), []);
  assert.deepEqual(checkTranscribe({}), []);
  assert.deepEqual(checkTranscribe({ enabled: true, summary: false, telegram: true, postBack: "auto", content: "summary" }), []);
  assert.deepEqual(checkTranscribe({ enabled: false, postBack: "transcript" }), []);
  assert.deepEqual(checkTranscribe({ enabled: true, postBack: "summary", approval: "auto", telegram: { transcript: false, summary: true } }), []);
  assert.deepEqual(checkTranscribe({ enabled: "true", summary: "no", postBack: "everything", content: "all" }), [
    "transcribe.enabled must be true or false", "transcribe.summary must be true or false", "transcribe.postBack must be one of off, auto: everything", "transcribe.content must be one of transcript, summary: all",
  ]);
  assert.deepEqual(checkTranscribe({ telegram: { summary: "yes" } }), ["transcribe.telegram.summary must be true or false"]);
  assert.deepEqual(checkTranscribe({ telegram: "yes" }), ["transcribe.telegram must be true or false"]);
  assert.equal(checkTranscribe({ telegram: [] }).length, 1);
  assert.deepEqual(checkTranscribe({ approval: "later" }), ["transcribe.approval must be one of auto, ask: later"]);
  assert.equal(checkTranscribe(true).length, 1);
  assert.equal(checkTranscribe(["x"]).length, 1);
  assert.equal(voiceOffFor({ transcribe: { enabled: true } }), "");
  assert.equal(voiceOffFor({}), "transcription is off for this chat");
  assert.equal(voiceOffFor({ transcribe: { enabled: true } }, "whisper not installed"), "whisper not installed");
});

test("a voice note arrives pending, or failed when its chat doesn't transcribe; fixture rows bring a status", () => {
  assert.equal(voiceOnArrival({ id: "a", text: "hi" }, NOW), null);
  assert.deepEqual(voiceOnArrival({ id: "a", voice: true, duration: "2:48" }, NOW), { voice: { since: NOW, attempts: 0, runs: 0, seconds: 168, status: "pending" }, text: PENDING_TEXT });
  assert.deepEqual(voiceOnArrival({ id: "a", voice: true }, NOW, "whisper not installed"), { voice: { since: NOW, attempts: 0, runs: 0, status: "failed", error: "whisper not installed" }, text: "[voice note, not transcribed: whisper not installed]" });
  const done = voiceOnArrival({ id: "a", voice: { status: "done" }, text: "[voice, transcribed] Merhaba" }, NOW, "transcription is off for this chat");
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
    for (const f of ["keep.wav", "orphan.wav", "done.wav"]) writeFileSync(join(dir, f), "x");
    const messages = [note("k", 1, { wav: join(dir, "keep.wav") }), note("d", 1, { status: "failed", wav: join(dir, "done.wav") })];
    assert.equal(sweepVoiceFiles(dir, messages), 2);
    assert.deepEqual(readdirSync(dir), ["keep.wav"]);
    assert.equal(sweepVoiceFiles(join(dir, "missing"), messages), 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("whisper's arguments and output", () => {
  const a = whisperArgs({ model: "/m.bin", language: "auto", wavPath: "/w.wav" });
  const after = (flag) => a[a.indexOf(flag) + 1];
  assert.deepEqual([after("-m"), after("-l"), after("-t"), after("-f")], ["/m.bin", "auto", "4", "/w.wav"]);
  assert.ok(a.includes("-nt") && a.includes("-np"));
  assert.ok(!a.includes("-bs") && !a.includes("-bo"), "whisper's own beam: greedy lost half a Turkish clip");
  assert.equal(whisperArgs({ model: "m", language: "", wavPath: "w" })[3], "auto");
  assert.equal(whisperText(" Merhaba Alex.\n Yarın ikide.\n [BLANK_AUDIO]\n\n"), "Merhaba Alex. Yarın ikide.");
  assert.equal(whisperText("[BLANK_AUDIO]\n[ Silence ]"), "");
  assert.equal(whisperText(" -\n"), "", "a lone dash is what a silent note gave on the Pro");
  assert.equal(whisperText(" 14:00'da.\n"), "14:00'da.");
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
    assert.ok(args.includes("-nt") && args.includes("-np"));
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

test("transcribeNext: a note through whisper, its WAV gone, one log line without the text", async () => {
  const m = note("a", 4, { wav: "/v/a.wav", seconds: 168 });
  const q = queue([m], { text: "Merhaba Alex", seconds: 270.4 });
  assert.equal(await transcribeNext(q.ctx), true);
  assert.equal(q.opts.wavPath, "/v/a.wav");
  assert.equal(m.text, "[voice, transcribed] Merhaba Alex");
  assert.equal(m.voice.status, "done");
  assert.deepEqual(q.removed, ["/v/a.wav"]);
  assert.deepEqual(q.logs, ["voice Automation Check: 2:48 note transcribed in 270s"]);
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
  const on = (t = {}) => ({ name: G, transcribe: { enabled: true, postBack: "auto", ...t } });
  const back = postBacker({ port: 1, secret: SECRET, log: (l) => logs.push(l), post });
  assert.equal(await back(on({ postBack: "off" }), note, "Merhaba Alex"), "none");
  assert.equal(await back(on({ postBack: "summary", approval: "ask" }), note, "Merhaba Alex"), "none", "an older chat that asked first: off now");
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
    const group = { name: G, transcribe: { enabled: true, postBack: "transcript" } };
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
  assert.equal(await off({ name: G, transcribe: { enabled: true, postBack: "off" } }, { group: G }, "bir"), "none");
  assert.equal(await off({ name: G, transcribe: { enabled: true, postBack: "transcript", approval: "ask" } }, { group: G }, "bir"), "none", "an older chat that asked first: off now");
  assert.deepEqual(logs, [], "a chat that posts nothing back on its own misses no secret");
});

test("replyPlan: only a chat that posts back automatically; a summary only for a note of 20 seconds or more", () => {
  const chat = (t) => ({ name: G, transcribe: { enabled: true, ...t } });
  const long = { voice: { seconds: 20 } };
  const short = { voice: { seconds: 19 } };
  assert.equal(voice.replyPlan(chat({ postBack: "off", content: "summary" }), long, "x"), null);
  assert.equal(voice.replyPlan(chat({}), long, "x"), null);
  assert.equal(voice.replyPlan(undefined, long, "x"), null);
  assert.deepEqual(voice.replyPlan(chat({ postBack: "auto", content: "summary" }), long, "x"), { kind: "summary", auto: true });
  assert.equal(voice.replyPlan(chat({ postBack: "auto", content: "summary" }), short, "x".repeat(2000)), null, "a short note never posts a full transcript in summary mode");
  assert.equal(voice.replyPlan(chat({ postBack: "auto", content: "summary" }), {}, "x".repeat(299)), null, "no length known: a short transcript counts as a short note");
  assert.deepEqual(voice.replyPlan(chat({ postBack: "auto", content: "summary" }), {}, "x".repeat(300)), { kind: "summary", auto: true });
  assert.deepEqual(voice.replyPlan(chat({ postBack: "auto" }), long, "x"), { kind: "transcript", auto: true });
  // An older entry: on its own still goes; one that asked first posts nothing now.
  assert.deepEqual(voice.replyPlan(chat({ postBack: "summary", approval: "auto" }), long, "x"), { kind: "summary", auto: true });
  assert.deepEqual(voice.replyPlan(chat({ postBack: "transcript" }), long, "x"), { kind: "transcript", auto: true });
  assert.equal(voice.replyPlan(chat({ postBack: "transcript", approval: "ask" }), long, "x"), null);
});

test("summarizer: Claude with no tools and its own role, the answer cleaned to three short lines", async () => {
  const calls = [];
  const run = async (o) => { calls.push(o); return { answer: "```\n- Yarın 10'da toplantı var.\n- Elif raporu getirecek.\n- Murat gelmeyecek.\n- Fazla satır\n```", costUsd: 0.004 }; };
  const s = await voice.summarizer({ run, claudeBin: "claude", model: "haiku" })("Transkript metni");
  assert.deepEqual(s, { text: "Yarın 10'da toplantı var.\nElif raporu getirecek.\nMurat gelmeyecek.", costUsd: 0.004 });
  assert.deepEqual({ ...calls[0], prompt: "" }, { claudeBin: "claude", model: "haiku", effort: "normal", capUsd: voice.SUMMARY_CAP_USD, mcpConfig: "", systemPrompt: voice.SUMMARY_SYSTEM, prompt: "", timeoutMs: voice.SUMMARY_TIMEOUT_MS });
  assert.match(calls[0].prompt, /2 or 3 short lines, in the language it was spoken in/);
  assert.ok(calls[0].prompt.endsWith("Transkript metni"));
  // The note's chat picks its Claude: claude(group) decides the model and effort of that call.
  const seen = [];
  const claude = (g) => { seen.push(g?.name); return { model: "claude-sonnet-5-6", effort: "high" }; };
  await voice.summarizer({ run, claudeBin: "claude", model: "haiku", claude })("Transkript", { name: "Ops" });
  assert.deepEqual([seen, calls[1].model, calls[1].effort], [["Ops"], "claude-sonnet-5-6", "high"]);
  await assert.rejects(voice.summarizer({ run: async () => ({ answer: "", error: "claude reached the $0.15 cap before answering" }), claudeBin: "c", model: "m" })("t"), /cap/);
  await assert.rejects(voice.summarizer({ run: async () => ({ answer: "  \n " }), claudeBin: "c", model: "m" })("t"), /came back empty/);
  assert.equal(voice.cleanSummary("x".repeat(700)).length, voice.SUMMARY_MAX_CHARS);
  assert.equal(voice.cleanSummary("1. bir\n2) iki"), "bir\niki");
});

test("postBacker: a summary is Claude's, sent as the chat says; a failed one posts nothing and the note says why", async () => {
  const SECRET = "e2e-cockpit-secret-0123456789";
  const logs = [];
  const posted = [];
  let saves = 0;
  const post = async (o) => { posted.push(o); return { ok: true, status: 201, draft: o.secret ? "approved" : "pending", id: `d${posted.length}xxxxxx` }; };
  const summaries = [{ text: "Kısa özet.", costUsd: 0.003 }, new Error("claude reached the $0.15 cap before answering")];
  const summarize = async () => { const s = summaries.shift(); if (s instanceof Error) throw s; return s; };
  const back = postBacker({ port: 1, secret: SECRET, log: (l) => logs.push(l), post, summarize, save: () => { saves++; }, now: () => NOW });
  const chat = { name: G, transcribe: { enabled: true, postBack: "summary", approval: "auto" } };
  const noteA = { id: "a", group: G, voice: { status: "done", seconds: 95 } };
  assert.equal(await back(chat, noteA, "Uzun bir transkript"), "approved");
  assert.deepEqual(posted[0], { port: 1, note: noteA, text: "Kısa özet.", secret: SECRET, kind: "summary" });
  assert.deepEqual(noteA.voice.reply, { kind: "summary", draft: "d1xxxxxx", at: NOW });
  const noteB = { id: "b", group: G, voice: { status: "done", seconds: 95 } };
  assert.equal(await back(chat, noteB, "Uzun bir transkript"), "failed");
  assert.equal(posted.length, 1, "no summary, nothing posted: never the transcript in its place");
  assert.deepEqual(noteB.voice.reply, { kind: "summary", error: "no summary: claude reached the $0.15 cap before answering", at: NOW });
  const noteC = { id: "c", group: G, voice: { status: "done", seconds: 8 } };
  assert.equal(await back(chat, noteC, "Kısa"), "none", "a short note: no post-back in summary mode");
  assert.equal(posted.length, 1);
  assert.equal(saves, 2);
  assert.deepEqual(logs, [
    "voice Automation Check: summary of 19 chars in 10 chars, $0.003",
    "voice Automation Check: posted back a summary of 10 chars, going out now",
    "error voice Automation Check: no summary (claude reached the $0.15 cap before answering); nothing posted back",
  ]);
  const dry = [];
  assert.equal(await postBacker({ port: 1, secret: SECRET, dry: "fixture run", log: (l) => dry.push(l), post, summarize: async () => { throw new Error("never asked"); } })(chat, noteA, "x"), "dry");
  assert.deepEqual(dry, ["voice Automation Check: would post back a summary (fixture run)"], "a dry run asks Claude for nothing");
});

test("wantsSummary: the chat's Summary (or its post-back of summaries), never for a short note", () => {
  const chat = (t) => ({ name: G, transcribe: { enabled: true, ...t } });
  const long = { voice: { seconds: 95 } };
  assert.equal(voice.shortNote({ voice: { seconds: 19 } }, "x".repeat(900)), true);
  assert.equal(voice.shortNote({}, "x".repeat(300)), false, "no length known: the transcript's");
  assert.equal(voice.wantsSummary(chat({ summary: true }), long, "x"), true);
  assert.equal(voice.wantsSummary(chat({ summary: false, postBack: "auto", content: "summary" }), long, "x"), true);
  assert.equal(voice.wantsSummary(chat({ summary: false, postBack: "auto" }), long, "x"), false);
  assert.equal(voice.wantsSummary(chat({ postBack: "none", telegram: { summary: true } }), long, "x"), true, "an older chat's summary for Telegram");
  assert.equal(voice.wantsSummary(chat({ postBack: "transcript" }), long, "x"), false);
  assert.equal(voice.wantsSummary(chat({ summary: true }), { voice: { seconds: 12 } }, "x"), false);
  assert.equal(voice.wantsSummary(undefined, long, "x"), false);
});

test("noteSummary: made once, kept on the note, reused by the post-back; a dry run asks nothing", async () => {
  const SECRET = "e2e-cockpit-secret-0123456789";
  let asked = 0;
  const summarize = async (t) => { asked++; return { text: `Özet (${t.length})`, costUsd: 0.002 }; };
  const both = { name: G, transcribe: { enabled: true, postBack: "summary", approval: "auto", telegram: { transcript: true, summary: true } } };
  const n = { id: "a", group: G, sender: "Elif", text: doneText("Uzun bir transkript"), voice: { status: "done", seconds: 95 } };
  const logs = [];
  const s = await voice.noteSummary({ group: both, note: n, text: "Uzun bir transkript", summarize, log: (l) => logs.push(l), now: () => NOW });
  assert.deepEqual([s, n.voice.summary], [{ text: "Özet (19)", costUsd: 0.002 }, { text: "Özet (19)", at: NOW }]);
  const posted = [];
  const back = postBacker({ port: 1, secret: SECRET, log: (l) => logs.push(l), post: async (o) => { posted.push(o); return { ok: true, status: 201, draft: "approved" }; }, summarize, now: () => NOW });
  assert.equal(await back(both, n, "Uzun bir transkript", { summary: s }), "approved");
  assert.deepEqual([asked, posted[0].text, posted[0].kind], [1, "Özet (19)", "summary"], "Claude was asked once");
  assert.deepEqual(logs, ["voice Automation Check: summary of 19 chars in 9 chars, $0.002", "voice Automation Check: posted back a summary of 9 chars, going out now"]);

  // For the cockpit and Telegram alone: made all the same; its failure is said here, and the post-back (the
  // transcript) goes on.
  const tgOnly = { name: G, transcribe: { enabled: true, postBack: "transcript", approval: "auto", telegram: { summary: true } } };
  const m = { id: "b", group: G, voice: { status: "done", seconds: 40 } };
  const failing = async () => { throw new Error("claude reached the $0.15 cap before answering"); };
  const lines = [];
  const e = await voice.noteSummary({ group: tgOnly, note: m, text: "metin", summarize: failing, log: (l) => lines.push(l), now: () => NOW });
  assert.ok(e instanceof Error);
  assert.deepEqual(m.voice.summary, { error: "claude reached the $0.15 cap before answering", at: NOW });
  assert.deepEqual(lines, ["error voice Automation Check: no summary (claude reached the $0.15 cap before answering)"]);
  // The same failure for the chat's post-back is said once, by the post-back.
  const k = { id: "c", group: G, voice: { status: "done", seconds: 40 } };
  const said = [];
  const err = await voice.noteSummary({ group: both, note: k, text: "metin", summarize: failing, log: (l) => said.push(l), now: () => NOW });
  assert.equal(await postBacker({ port: 1, secret: SECRET, log: (l) => said.push(l), post: async () => assert.fail("nothing posted"), now: () => NOW })(both, k, "metin", { summary: err }), "failed");
  assert.deepEqual(said, ["error voice Automation Check: no summary (claude reached the $0.15 cap before answering); nothing posted back"]);

  assert.equal(await voice.noteSummary({ group: both, note: { group: G, voice: { seconds: 8 } }, text: "kısa", summarize }), null, "a short note gets none");
  const dry = [];
  assert.equal(await voice.noteSummary({ group: tgOnly, note: { group: G, voice: { seconds: 40 } }, text: "x", summarize: failing, dry: "fixture run", log: (l) => dry.push(l) }), null);
  assert.deepEqual(dry, ["voice Automation Check: would make a summary (fixture run)"]);
  assert.equal(asked, 1);
});

test("a short note in summary mode does not post a transcript or call the summarizer", async () => {
  const group = { name: G, transcribe: { transcript: false, summary: false, postBack: "auto", content: "summary" } };
  const note = { id: "short", group: G, voice: { status: "done", seconds: 12 } };
  const back = postBacker({ port: 1, log: () => {}, post: () => assert.fail("no post"), summarize: () => assert.fail("no summarization") });
  assert.equal(await back(group, note, "A short transcript"), "none");
  assert.equal(note.voice.reply, undefined);
});

test("voiceSwitchedOff: a chat's pending notes fail once its transcription is off; others stay", () => {
  const a = note("a", 3, { wav: "/v/a.wav" });
  const b = note("b", 2, {}, { group: "Other" });
  const c = note("c", 1, { status: "done" });
  assert.deepEqual(voiceSwitchedOff([a, b, c], G, "", NOW), []);
  assert.deepEqual(voiceSwitchedOff([a, b, c], G, "transcription is off for this chat", NOW).map((m) => m.id), ["a"]);
  assert.deepEqual([a.voice.status, a.voice.wav, a.text], ["failed", undefined, "[voice note, not transcribed: transcription is off for this chat]"]);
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
