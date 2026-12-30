# Third-Party Attribution & Pre-Publish Asset Audit

VirtualDesk uses permissive, commercial-friendly engines and datasets with no
revenue cap. Keep this file updated whenever dependencies or media change.

## Voice Engines & Models
- **Piper TTS (`rhasspy/piper` release `2023.11.14-2`)** — **MIT License**
  *(Downloaded on demand into `.cache/piper/` — NOT committed to git.)*
- **Piper Public-Domain English Voices** *(downloaded into `.cache/piper/voices/`, NOT committed to git; zero Lessac lineage)*:
  - `en_US-norman-medium` — Public Domain (LibriVox, trained from scratch)
  - `en_US-john-medium` — Public Domain (LibriVox)
  - `en_US-kristin-medium` — Public Domain (LibriVox, trained from scratch)
  - `en_US-ljspeech-medium` — Public Domain (LJ Speech Dataset, trained from scratch)
- **Kokoro-82M (`kokoro-js` / `onnx-community/Kokoro-82M-v1.0-ONNX`)** — **Apache 2.0 License**
  *(Quantized `q4` default; optional offline CPU/GPU neural voice.)*

## Core Runtime Dependencies
- Node.js (`node:sqlite` built-in in Node 24), Express (MIT), TypeScript (Apache 2.0),
  Axios (MIT), dotenv (BSD-2-Clause), pg (MIT), cors (MIT), `@huggingface/transformers` (Apache 2.0).

## Pre-Publish Media Audit Checklist (Check Before Pushing Publicly!)
Before making this repository public on GitHub, review and decide whether to
keep, replace, or credit each file under `frontend/public/`:
- [ ] `frontend/public/assets/profiles/vishal_prajapati.jpg` — personal portrait (replace with placeholder if publishing anonymously)
- [ ] `frontend/public/assets/bot_*.jpg` and `bot_avatar_*.png` — verify origin/redistribution rights
- [ ] `frontend/public/assets/facecap.glb`, `GLTFLoader.js`, `meshopt_decoder.js` — verify upstream licenses/credits
- [ ] `frontend/public/avatar/01_neutral.png` .. `18_*.png` — verify origin/redistribution rights
