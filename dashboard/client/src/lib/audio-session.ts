type AudioSession = { type: string };

function audioSession(): AudioSession | undefined {
  return (navigator as Navigator & { audioSession?: AudioSession }).audioSession;
}

let captures = 0;
let playbackType = "auto";

export function usePlaybackAudioSession(): void {
  const session = audioSession();
  if (!session) return;
  if (captures) playbackType = "playback";
  else session.type = "playback";
}

export interface MicCapture {
  stream: MediaStream;
  close(): void;
}

export async function captureMic(open: () => Promise<MediaStream>): Promise<MicCapture> {
  const session = audioSession();
  // WebKit rejects getUserMedia during a playback-only session. Keep capture
  // mode until all open and pending requests have released the microphone.
  if (session && !captures) {
    playbackType = session.type;
    session.type = "play-and-record";
  }
  captures++;
  const release = () => {
    captures--;
    if (session && !captures) session.type = playbackType;
  };
  try {
    const stream = await open();
    let closed = false;
    return {
      stream,
      close() {
        if (closed) return;
        closed = true;
        for (const track of stream.getTracks()) track.stop();
        release();
      },
    };
  } catch (error) {
    release();
    throw error;
  }
}
