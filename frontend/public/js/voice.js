window.VirtualDeskVoice = (() => {
  const ENGLISH_PREFIXES = ['af_', 'am_', 'bf_', 'bm_'];
  let activeAudio = null;
  let ttsEnabled = true;
  let neuralReady = false;
  let piperReady = false;
  let streamingEngine = 'fast'; // 'elevenlabs' | 'openai' | 'piper' | 'fast'
  let preferMode = localStorage.getItem('vd_voice_mode') || 'auto'; // 'auto' | 'fast' | 'kokoro'
  let cachedVoices = [];
  let runToken = 0;

  // Preload & cache browser voices immediately to avoid first-utterance stall
  function refreshVoices() {
    if (!window.speechSynthesis) return;
    const list = window.speechSynthesis.getVoices();
    if (list && list.length > 0) cachedVoices = list.filter(v => v.lang && v.lang.startsWith('en'));
  }
  refreshVoices();
  if (window.speechSynthesis && 'onvoiceschanged' in window.speechSynthesis) {
    window.speechSynthesis.onvoiceschanged = refreshVoices;
  }

  function enforceEnglishVoice(voice, gender = 'male') {
    if (typeof voice === 'string') {
      const v = voice.trim().toLowerCase();
      if (ENGLISH_PREFIXES.some(p => v.startsWith(p))) return v;
    }
    return gender === 'female' ? 'af_bella' : 'am_michael';
  }

  function splitSentences(text) {
    const clean = String(text || '').trim();
    if (!clean) return [];
    const parts = clean.match(/[^.!?]+[.!?]*/g) || [clean];
    return parts.map(p => p.trim()).filter(Boolean);
  }

  function stopSpeaking() {
    runToken++;
    if (activeAudio) {
      activeAudio.pause();
      activeAudio.src = '';
      activeAudio = null;
    }
    if (window.speechSynthesis && (window.speechSynthesis.speaking || window.speechSynthesis.pending)) {
      window.speechSynthesis.cancel();
    }
  }

  function playProgressiveStream(text, opts, token) {
    return new Promise((resolve) => {
      if (token !== runToken) return resolve(true);
      const params = new URLSearchParams({
        text: text.slice(0, 950),
        gender: opts.gender || 'male',
        speed: String(opts.rate || 1.0),
      });
      if (opts.employeeId) params.set('employeeId', opts.employeeId);
      if (streamingEngine === 'elevenlabs' || streamingEngine === 'openai' || streamingEngine === 'piper') {
        params.set('provider', streamingEngine);
      }

      const audio = new Audio(`/api/voice/stream?${params.toString()}`);
      audio.preload = 'auto';
      activeAudio = audio;

      let settled = false;
      const done = (ok) => {
        if (settled) return;
        settled = true;
        if (activeAudio === audio) activeAudio = null;
        resolve(ok);
      };

      const failTimer = setTimeout(() => {
        if (audio.paused && audio.readyState < 2) {
          audio.pause();
          audio.src = '';
          done(false);
        }
      }, 2500);

      audio.onplaying = () => clearTimeout(failTimer);
      audio.onended = () => { clearTimeout(failTimer); done(true); };
      audio.onerror = () => { clearTimeout(failTimer); done(false); };
      audio.play().catch(() => { clearTimeout(failTimer); done(false); });
    });
  }

  async function fetchPiperSentence(text, opts, timeoutMs = 4500) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch('/api/voice/fast-tts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text,
          employeeId: opts.employeeId,
          gender: opts.gender,
          speed: opts.rate || 1.0,
          preferEngine: 'piper',
        }),
        signal: ctrl.signal,
      });
      if (!res.ok) return null;
      const data = await res.json();
      return data.success && data.audioDataUri ? data.audioDataUri : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  async function fetchNeuralAudio(text, voice, gender, rate, timeoutMs = 2800, preferEngine = 'auto') {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch('/api/voice/fast-tts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, voice, gender, speed: rate || 1.0, preferEngine }),
        signal: ctrl.signal,
      });
      if (!res.ok) return null;
      const data = await res.json();
      return data.success && data.audioDataUri ? data.audioDataUri : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  function playAudioUri(uri, token) {
    return new Promise(resolve => {
      if (token !== runToken) return resolve();
      const audio = new Audio(uri);
      activeAudio = audio;
      audio.onended = () => { if (activeAudio === audio) activeAudio = null; resolve(); };
      audio.onerror = () => { if (activeAudio === audio) activeAudio = null; resolve(); };
      audio.play().catch(() => resolve());
    });
  }

  function speakBrowserSentence(text, opts, token) {
    return new Promise(resolve => {
      if (token !== runToken || !window.speechSynthesis) return resolve();
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = 'en-US';
      utter.rate = Math.min(1.35, (opts.rate || 1.0) * 1.08);
      utter.pitch = opts.pitch || (opts.gender === 'female' ? 1.06 : 0.98);
      if (cachedVoices.length === 0) refreshVoices();
      if (cachedVoices.length > 0) {
        const preferred = cachedVoices.find(v =>
          opts.gender === 'female'
            ? /female|samantha|zira|jenny|aria|hazel|natural/i.test(v.name)
            : /male|david|mark|guy|daniel|george|natural/i.test(v.name)
        );
        utter.voice = preferred || cachedVoices[0];
      }
      utter.onend = () => resolve();
      utter.onerror = () => resolve();
      window.speechSynthesis.speak(utter);
    });
  }

  async function speak(text, opts = {}) {
    if (!ttsEnabled || !text) return;
    stopSpeaking();
    const myToken = runToken;
    const onStart = opts.onStart || (() => {});
    const onEnd = opts.onEnd || (() => {});
    const voice = enforceEnglishVoice(opts.voice, opts.gender);

    onStart();
    try {
      // 1. Direct pre-synthesized audio URI
      if (opts.audioDataUri) {
        await playAudioUri(opts.audioDataUri, myToken);
        return;
      }

      // 2. Instant streaming voice (ElevenLabs Flash v2.5 -> OpenAI -> Local MIT Piper CPU)
      const canUseStream =
        (streamingEngine === 'elevenlabs' || streamingEngine === 'openai' || piperReady) &&
        preferMode === 'auto';
      if (canUseStream) {
        if (streamingEngine === 'elevenlabs' || streamingEngine === 'openai') {
          const ok = await playProgressiveStream(text, opts, myToken);
          if (ok || myToken !== runToken) return;
        } else {
          // Sentence-pipelined local Piper CPU (synthesizes sentence N+1 while playing sentence N!)
          const sentences = splitSentences(text);
          let nextP = fetchPiperSentence(sentences[0], opts);
          let anyFailed = false;
          for (let i = 0; i < sentences.length; i++) {
            if (myToken !== runToken) return;
            const uri = await nextP;
            if (i + 1 < sentences.length && myToken === runToken) {
              nextP = fetchPiperSentence(sentences[i + 1], opts);
            }
            if (uri) {
              await playAudioUri(uri, myToken);
            } else {
              anyFailed = true;
              await speakBrowserSentence(sentences[i], opts, myToken);
            }
          }
          if (!anyFailed || myToken !== runToken) return;
          return;
        }
      }

      const sentences = splitSentences(text);
      const useKokoro = (preferMode === 'kokoro' && neuralReady) || Boolean(opts.forceNeural);

      // 3. Zero-latency browser voice (Fast mode or fallback)
      if (!useKokoro) {
        for (const s of sentences) {
          if (myToken !== runToken) break;
          await speakBrowserSentence(s, opts, myToken);
        }
        return;
      }

      // 4. Pipelined Kokoro q4 CPU playback (opt-in)
      let nextPromise = fetchNeuralAudio(sentences[0], voice, opts.gender, opts.rate, 12000, 'kokoro');
      for (let i = 0; i < sentences.length; i++) {
        if (myToken !== runToken) break;
        const uri = await nextPromise;
        if (i + 1 < sentences.length && myToken === runToken) {
          nextPromise = fetchNeuralAudio(sentences[i + 1], voice, opts.gender, opts.rate, 12000, 'kokoro');
        }
        if (uri) {
          await playAudioUri(uri, myToken);
        } else {
          await speakBrowserSentence(sentences[i], opts, myToken);
        }
      }
    } finally {
      if (myToken === runToken) onEnd();
    }
  }

  function createRecognizer(onResult, onStateChange) {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) return null;
    const rec = new SR();
    rec.lang = 'en-US';
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    rec.onstart = () => onStateChange?.(true);
    rec.onend = () => onStateChange?.(false);
    rec.onerror = () => onStateChange?.(false);
    rec.onresult = (e) => {
      const transcript = e.results?.[0]?.[0]?.transcript || '';
      if (transcript) onResult?.(transcript);
    };
    return rec;
  }

  return {
    enforceEnglishVoice,
    speak,
    stopSpeaking,
    createRecognizer,
    setNeuralReady: (flag) => { neuralReady = Boolean(flag); },
    isNeuralReady: () => neuralReady,
    setPiperReady: (flag) => { piperReady = Boolean(flag); },
    isPiperReady: () => piperReady,
    setStreamingEngine: (eng) => { streamingEngine = eng || 'fast'; },
    getStreamingEngine: () => streamingEngine,
    setMode: (mode) => {
      preferMode = ['auto', 'fast', 'kokoro'].includes(mode) ? mode : 'auto';
      localStorage.setItem('vd_voice_mode', preferMode);
    },
    getMode: () => preferMode,
    setEnabled: (flag) => { ttsEnabled = Boolean(flag); if (!ttsEnabled) stopSpeaking(); },
    isEnabled: () => ttsEnabled,
  };
})();
