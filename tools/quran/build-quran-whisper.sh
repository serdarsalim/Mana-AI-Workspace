#!/bin/zsh
# Builds the speech model behind the Quran reader's recite to find, and with
# --install-pro puts it on the Pro: tools/quran/build-quran-whisper.sh [--install-pro]
#
# The model is Tarteel's Whisper fine-tuned on Quran recitation
# (huggingface.co/tarteel-ai/whisper-base-ar-quran, Apache 2.0). General
# Whisper mishears recitation badly; this one is trained on it. Mana runs it
# in whisper.cpp, the engine its dictation already uses on the Pro (an Intel
# Mac with no GPU), so it's converted from Hugging Face's format to ggml with
# whisper.cpp's converter, then quantized to 8 bits: 82 MB, the same words
# as the full model on Abdul Basit's recital, about 0.5 s a take on an M3.
# Two fixes the converter needs for this model: its config says 1024 text
# positions where the weights hold 448, and it reads the mel filters from an
# OpenAI whisper checkout, which come here from the model's own feature
# extractor (the same 80 filters).
#
# Runs on Apple silicon (Mac): Python with torch and transformers in
# ~/.cache/mana-quran-whisper, whisper.cpp from Homebrew. --install-pro then
# copies the model and the launchd agent to the server and starts it on port 8911.
# It reaches the server as MANA_SSH_HOST, with Mana's code at MANA_SERVER_ROOT
# there, from the environment or ~/.mana/env.
set -euo pipefail
repo=${0:A:h:h:h}
out=$repo/tools/whisper/models/ggml-quran-base-q8_0.bin
work=~/.cache/mana-quran-whisper
whisper_cpp_rev=197887742188b0ca0368e350b6815e57a80e1375
model_rev=5c3c53fdf9272c4f6ee0bee09a1e5a4a615ee25c

if [[ ! -f $out ]]; then
  command -v whisper-quantize >/dev/null || brew install whisper-cpp
  [[ -x $work/venv/bin/python ]] || { python3 -m venv $work/venv && $work/venv/bin/pip -q install torch transformers numpy huggingface_hub; }
  py=$work/venv/bin/python
  if [[ ! -d $work/whisper.cpp ]]; then
    git clone -q https://github.com/ggml-org/whisper.cpp $work/whisper.cpp
  fi
  git -C $work/whisper.cpp fetch -q --depth 1 origin $whisper_cpp_rev && git -C $work/whisper.cpp checkout -q $whisper_cpp_rev
  model=$($py -I -c "from huggingface_hub import snapshot_download as d; print(d('tarteel-ai/whisper-base-ar-quran', revision='$model_rev'))")
  sed 's/fout.write(struct.pack("i", hparams\["max_length"\]))/fout.write(struct.pack("i", hparams["max_target_positions"]))/' \
    $work/whisper.cpp/models/convert-h5-to-ggml.py > $work/convert.py
  grep -q 'hparams\["max_target_positions"\]))' $work/convert.py || { echo "whisper.cpp's converter changed; check the text-positions fix"; exit 1; }
  mkdir -p $work/mel/whisper/assets $work/f16
  $py -I -c "
import numpy as np
from transformers import WhisperFeatureExtractor
fe = WhisperFeatureExtractor.from_pretrained('$model')
np.savez('$work/mel/whisper/assets/mel_filters.npz', mel_80=fe.mel_filters.T.astype(np.float32))"
  $py -I $work/convert.py $model $work/mel $work/f16
  mkdir -p ${out:h}
  whisper-quantize $work/f16/ggml-model.bin $out q8_0 >/dev/null
  echo "Built $out"
fi

if [[ ${1:-} == --install-pro ]]; then
  [[ -f $HOME/.mana/env ]] && { set -a; . $HOME/.mana/env; set +a; }
  host=${MANA_SSH_HOST:?set MANA_SSH_HOST in ~/.mana/env}
  pro=${MANA_SERVER_ROOT:?set MANA_SERVER_ROOT in ~/.mana/env}
  scp -q $out $host:$pro/tools/whisper/models/
  ssh $host "$pro/scripts/install-service.sh $pro/tools/whisper/ai.mana.whisper-quran.plist &&
    sleep 3 && curl -s -o /dev/null -w 'Quran whisper on the Pro: HTTP %{http_code}\n' http://127.0.0.1:8911/"
fi
