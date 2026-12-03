// Sonora Player — Studio FX, Equalizador Web Audio, 8D, Crossfade & Sleep Timer (dono: @media)
(() => {
  'use strict';

  const EQ_FREQS = [60, 250, 1000, 4000, 14000];
  const EQ_TYPES = ['lowshelf', 'peaking', 'peaking', 'peaking', 'highshelf'];
  const EQ_PRESETS = {
    flat: [0, 0, 0, 0, 0],
    bass: [7, 5, 1, -1, -2],
    vocal: [-2, 1, 6, 4, 1],
    electronic: [6, 4, -1, 3, 5],
    acoustic: [3, 2, 4, 3, 2]
  };

  const FX_CONFIG = {
    normal: { rate: 1.0, ytRate: 1.0, preservesPitch: true, dry: 1.0, wet: 0.0, badge: '1.0x Normal', label: 'Normal (1.0x)' },
    slowed: { rate: 0.86, ytRate: 0.75, preservesPitch: false, dry: 0.82, wet: 0.42, badge: '0.86x Slowed+Reverb', label: 'Slowed + Reverb (0.86x)' },
    nightcore: { rate: 1.20, ytRate: 1.25, preservesPitch: false, dry: 1.0, wet: 0.0, badge: '1.20x Nightcore', label: 'Nightcore (1.20x)' }
  };

  let ctx = null;
  let sourceNode = null;
  let eqFilters = [];
  let fxInputGain = null;
  let dryGain = null;
  let wetGain = null;
  let convolverNode = null;
  let pannerNode = null;
  let analyserNode = null;
  let crossfadeGain = null;
  let freqBuffer = null;

  let currentFx = loadSavedString('sonora_studio_fx', 'normal');
  if (!FX_CONFIG[currentFx]) currentFx = 'normal';

  let is8DEnabled = loadSavedString('sonora_8d', '0') === '1';
  let panRafId = null;
  let panPhase = 0;
  let lastPanTs = 0;

  let crossfadeSeconds = clampNumber(parseFloat(loadSavedString('sonora_crossfade', '0')), 0, 12, 0);
  let autoCrossfadeTriggered = false;
  let pendingFadeIn = false;
  let lastTrackKey = '';

  let sleepTimerInterval = null;
  let sleepDeadline = 0;
  let sleepAtTrackEnd = false;

  // Cache em memoria de BPM real via /api/deezer?endpoint=track/{id} (nunca inventa BPM)
  const bpmCache = new Map();
  const bpmInFlight = new Map();
  let queueObserver = null;
  let queueHydrateScheduled = false;
  let isMutatingQueueDom = false;

  function loadSavedString(key, fallback) {
    try {
      const val = localStorage.getItem(key);
      return val !== null ? val : fallback;
    } catch {
      return fallback;
    }
  }

  function saveString(key, val) {
    try {
      localStorage.setItem(key, String(val));
    } catch {}
  }

  function clampNumber(val, min, max, fallback) {
    if (!Number.isFinite(val)) return fallback;
    return Math.min(max, Math.max(min, val));
  }

  function getAudioEl() {
    return document.getElementById('audioEngine');
  }

  function getStateObj() {
    return typeof state !== 'undefined' ? state : (window.state || null);
  }

  function getSavedEqGains() {
    const st = getStateObj();
    if (st && Array.isArray(st.eqGains) && st.eqGains.length === 5) {
      return st.eqGains;
    }
    try {
      const parsed = JSON.parse(localStorage.getItem('sonora_eq') || 'null');
      if (Array.isArray(parsed) && parsed.length === 5) return parsed;
    } catch {}
    return [0, 0, 0, 0, 0];
  }

  function toast(msg) {
    if (typeof window.showToast === 'function') {
      window.showToast(msg);
    }
  }

  function isUsingAudioElement() {
    const audioEl = getAudioEl();
    if (!audioEl) return false;
    const st = getStateObj();
    if (st && st.currentTrack) {
      const t = st.currentTrack;
      if (t.source === 'local' || t.source === 'audius' || t.source === 'audio' || t.source === 'offline' || t.source === 'deezer') {
        return true;
      }
    }
    return !audioEl.paused && Boolean(audioEl.currentSrc || audioEl.src);
  }

  function isUsingYouTube() {
    const st = getStateObj();
    const audioEl = getAudioEl();
    if (!st || !st.isPlaying) return false;
    if (audioEl && !audioEl.paused && (audioEl.currentSrc || audioEl.src)) return false;
    return Boolean(st.currentTrack && st.currentTrack.ytId);
  }

  // Proxy helper para evitar CORS Media Tainting no AnalyserNode
  function getProxiedAudioUrl(url) {
    if (!url || typeof url !== 'string') return '';
    const trimmed = url.trim();
    if (!trimmed) return '';
    if (
      trimmed.startsWith('blob:') ||
      trimmed.startsWith('data:') ||
      trimmed.startsWith('/') ||
      trimmed.includes('/api/proxy-media') ||
      trimmed.startsWith('http://127.0.0.1') ||
      trimmed.startsWith('http://localhost')
    ) {
      return trimmed;
    }
    if (window.location && window.location.protocol && window.location.protocol.startsWith('http')) {
      if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
        return `/api/proxy-media?url=${encodeURIComponent(trimmed)}`;
      }
    }
    return trimmed;
  }

  // Gera impulse response estereo procedural para ConvolverNode (Slowed + Reverb)
  function buildReverbImpulse(audioContext, durationSec, decay) {
    const sampleRate = audioContext.sampleRate || 44100;
    const length = Math.max(1, Math.floor(sampleRate * durationSec));
    const impulse = audioContext.createBuffer(2, length, sampleRate);

    for (let ch = 0; ch < 2; ch++) {
      const channelData = impulse.getChannelData(ch);
      let prev = 0;
      for (let i = 0; i < length; i++) {
        const t = i / length;
        const envelope = Math.pow(1 - t, decay);
        // Suaviza altas frequencias para reverb quente de salao
        const white = (Math.random() * 2 - 1) * envelope;
        prev = prev * 0.55 + white * 0.45;
        channelData[i] = prev * 0.8;
      }
    }
    return impulse;
  }

  function initWebAudioEqualizer() {
    const audioEl = getAudioEl();
    if (!audioEl) return false;

    if (ctx) {
      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }
      return true;
    }

    try {
      const AudioContextCtor = window.AudioContext || window.webkitAudioContext;
      if (!AudioContextCtor) return false;

      if (!audioEl.crossOrigin) {
        audioEl.crossOrigin = 'anonymous';
      }

      ctx = audioEl.__sonoraAudioCtx || new AudioContextCtor();
      audioEl.__sonoraAudioCtx = ctx;

      if (audioEl.__sonoraSourceNode) {
        sourceNode = audioEl.__sonoraSourceNode;
      } else {
        sourceNode = ctx.createMediaElementSource(audioEl);
        audioEl.__sonoraSourceNode = sourceNode;
      }

      const savedGains = getSavedEqGains();
      let prevNode = sourceNode;
      eqFilters = EQ_FREQS.map((freq, idx) => {
        const filter = ctx.createBiquadFilter();
        filter.type = EQ_TYPES[idx];
        filter.frequency.value = freq;
        if (EQ_TYPES[idx] === 'peaking') filter.Q.value = 1.0;
        filter.gain.value = clampNumber(parseFloat(savedGains[idx]), -12, 12, 0);
        prevNode.connect(filter);
        prevNode = filter;
        return filter;
      });

      fxInputGain = ctx.createGain();
      fxInputGain.gain.value = 1.0;
      prevNode.connect(fxInputGain);

      dryGain = ctx.createGain();
      wetGain = ctx.createGain();
      convolverNode = ctx.createConvolver();
      convolverNode.buffer = buildReverbImpulse(ctx, 2.4, 2.6);

      pannerNode = ctx.createStereoPanner();
      pannerNode.pan.value = 0;

      analyserNode = ctx.createAnalyser();
      analyserNode.fftSize = 256;
      analyserNode.smoothingTimeConstant = 0.78;
      freqBuffer = new Uint8Array(analyserNode.frequencyBinCount);

      crossfadeGain = ctx.createGain();
      crossfadeGain.gain.value = 1.0;

      // Roteamento: eq -> fxInput -> (dry + convolver/wet) -> panner -> analyser -> crossfadeGain -> destination
      fxInputGain.connect(dryGain);
      dryGain.connect(pannerNode);

      fxInputGain.connect(convolverNode);
      convolverNode.connect(wetGain);
      wetGain.connect(pannerNode);

      pannerNode.connect(analyserNode);
      analyserNode.connect(crossfadeGain);
      crossfadeGain.connect(ctx.destination);

      applyStudioFx(currentFx, { silent: true });
      if (is8DEnabled) start8DLoop();

      return true;
    } catch (err) {
      console.warn('Web Audio API indisponivel:', err);
      return false;
    }
  }

  function applyPlaybackRateToAudio(audioEl, cfg) {
    if (!audioEl || !cfg) return;
    try {
      audioEl.playbackRate = cfg.rate;
      if ('preservesPitch' in audioEl) audioEl.preservesPitch = cfg.preservesPitch;
      if ('mozPreservesPitch' in audioEl) audioEl.mozPreservesPitch = cfg.preservesPitch;
      if ('webkitPreservesPitch' in audioEl) audioEl.webkitPreservesPitch = cfg.preservesPitch;
    } catch {}
  }

  function updateFxButtonsUI() {
    const map = {
      normal: ['circFxNormal', 'sideFxNormal'],
      slowed: ['circFxSlowed', 'sideFxSlowed'],
      nightcore: ['circFxNightcore', 'sideFxNightcore']
    };

    Object.entries(map).forEach(([mode, ids]) => {
      ids.forEach((id) => {
        const el = document.getElementById(id);
        if (el) el.classList.toggle('active', mode === currentFx);
      });
    });

    ['circFx8d', 'sideFx8d'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.classList.toggle('active', is8DEnabled);
    });

    const badge = document.getElementById('activeFxBadge');
    if (badge) {
      const baseBadge = FX_CONFIG[currentFx].badge;
      badge.textContent = is8DEnabled ? `${baseBadge} • 8D` : baseBadge;
    }
  }

  function applyStudioFx(mode, opts = {}) {
    const normalized = FX_CONFIG[mode] ? mode : 'normal';
    currentFx = normalized;
    saveString('sonora_studio_fx', normalized);

    const cfg = FX_CONFIG[normalized];
    const audioEl = getAudioEl();
    applyPlaybackRateToAudio(audioEl, cfg);

    if (ctx && dryGain && wetGain) {
      const now = ctx.currentTime;
      dryGain.gain.setTargetAtTime(cfg.dry, now, 0.08);
      wetGain.gain.setTargetAtTime(cfg.wet, now, 0.08);
    }

    if (typeof ytPlayerInstance !== 'undefined' && ytPlayerInstance && typeof ytPlayerInstance.setPlaybackRate === 'function') {
      try {
        if (isUsingYouTube()) {
          ytPlayerInstance.setPlaybackRate(cfg.ytRate);
        }
      } catch {}
    }

    updateFxButtonsUI();

    if (!opts.silent) {
      toast(`Studio FX: ${cfg.label}`);
    }
  }

  function step8DPanner(ts) {
    if (!is8DEnabled) {
      panRafId = null;
      return;
    }

    const st = getStateObj();
    const playing = Boolean(st && st.isPlaying);

    if (lastPanTs) {
      const dt = Math.min(0.1, (ts - lastPanTs) / 1000);
      if (playing) {
        // ~5.5 segundos por ciclo completo 360 graus
        panPhase += dt * Math.PI * 2 * 0.18;
      }
    }
    lastPanTs = ts;

    if (ctx && pannerNode) {
      const targetPan = playing ? Math.sin(panPhase) * 0.88 : 0;
      pannerNode.pan.setTargetAtTime(targetPan, ctx.currentTime, 0.04);
    }

    panRafId = window.requestAnimationFrame(step8DPanner);
  }

  function start8DLoop() {
    if (panRafId) return;
    lastPanTs = 0;
    panRafId = window.requestAnimationFrame(step8DPanner);
  }

  function stop8DLoop() {
    if (panRafId) {
      window.cancelAnimationFrame(panRafId);
      panRafId = null;
    }
    if (ctx && pannerNode) {
      pannerNode.pan.setTargetAtTime(0, ctx.currentTime, 0.06);
    }
  }

  function toggle8DAudio() {
    is8DEnabled = !is8DEnabled;
    saveString('sonora_8d', is8DEnabled ? '1' : '0');

    initWebAudioEqualizer();
    updateFxButtonsUI();

    if (is8DEnabled) {
      start8DLoop();
      if (isUsingYouTube()) {
        toast('Áudio 8D ativado (efeito completo no motor Stream HD / Offline)');
      } else {
        toast('Áudio Espacial 8D (360°) ativado');
      }
    } else {
      stop8DLoop();
      toast('Áudio Espacial 8D desativado');
    }
  }

  // =========================================================================
  // EQUALIZADOR DE 5 BANDAS
  // =========================================================================
  function openEqualizerModal() {
    const modal = document.getElementById('modalEqualizer');
    if (modal) modal.classList.add('open');

    const gains = getSavedEqGains();
    for (let i = 0; i < 5; i++) {
      const slider = document.getElementById(`eqBand${i}`);
      const label = document.getElementById(`eqLabel${i}`);
      const g = clampNumber(parseFloat(gains[i]), -12, 12, 0);
      if (slider) slider.value = g;
      if (label) label.textContent = `${g > 0 ? '+' : ''}${g} dB`;
    }
  }

  function updateEqBand(bandIdx, val) {
    const idx = parseInt(bandIdx, 10);
    if (Number.isNaN(idx) || idx < 0 || idx > 4) return;
    const gainVal = clampNumber(parseFloat(val), -12, 12, 0);

    const st = getStateObj();
    if (st) {
      if (!Array.isArray(st.eqGains) || st.eqGains.length !== 5) {
        st.eqGains = [0, 0, 0, 0, 0];
      }
      st.eqGains[idx] = gainVal;
    }

    const label = document.getElementById(`eqLabel${idx}`);
    if (label) label.textContent = `${gainVal > 0 ? '+' : ''}${gainVal} dB`;

    const slider = document.getElementById(`eqBand${idx}`);
    if (slider && parseFloat(slider.value) !== gainVal) {
      slider.value = gainVal;
    }

    if (eqFilters[idx] && ctx) {
      eqFilters[idx].gain.setTargetAtTime(gainVal, ctx.currentTime, 0.02);
    }

    if (typeof window.saveStorage === 'function') {
      window.saveStorage();
    } else {
      saveString('sonora_eq', JSON.stringify(getSavedEqGains()));
    }
  }

  function applyEqPreset(preset) {
    const values = EQ_PRESETS[preset] || EQ_PRESETS.flat;
    values.forEach((v, idx) => updateEqBand(idx, v));
    openEqualizerModal();
    toast(`Preset "${String(preset || 'flat').toUpperCase()}" aplicado`);
  }

  // =========================================================================
  // CROSSFADE CONFIGURAVEL ENTRE FAIXAS (FADE OUT / FADE IN SUAVE)
  // =========================================================================
  function setCrossfade(seconds, opts = {}) {
    const val = clampNumber(parseFloat(seconds), 0, 12, 0);
    crossfadeSeconds = val;
    saveString('sonora_crossfade', val);

    const st = getStateObj();
    if (st) st.crossfadeSec = val;

    const selectEl = document.getElementById('crossfadeSelect');
    if (selectEl && String(selectEl.value) !== String(val)) {
      selectEl.value = String(val);
    }

    renderCrossfadePreview();

    if (!opts.silent) {
      toast(val > 0 ? `Crossfade configurado para ${val}s` : 'Crossfade desativado');
    }
  }

  function triggerFadeOut(durationSec) {
    const dur = Math.max(0.25, durationSec);
    if (ctx && crossfadeGain) {
      const now = ctx.currentTime;
      crossfadeGain.gain.cancelScheduledValues(now);
      crossfadeGain.gain.setValueAtTime(Math.max(0.01, crossfadeGain.gain.value), now);
      crossfadeGain.gain.linearRampToValueAtTime(0.02, now + dur);
      return;
    }
    const audioEl = getAudioEl();
    if (audioEl) {
      audioEl.volume = 0.05;
    }
  }

  function triggerFadeIn(durationSec) {
    const dur = Math.max(0.25, durationSec);
    if (ctx && crossfadeGain) {
      const now = ctx.currentTime;
      crossfadeGain.gain.cancelScheduledValues(now);
      crossfadeGain.gain.setValueAtTime(0.03, now);
      crossfadeGain.gain.linearRampToValueAtTime(1.0, now + dur);
      return;
    }
    const audioEl = getAudioEl();
    const st = getStateObj();
    if (audioEl && st) {
      audioEl.volume = st.isMuted ? 0 : (st.savedVolume || 0.8);
    }
  }

  function resetCrossfadeGain() {
    if (ctx && crossfadeGain) {
      const now = ctx.currentTime;
      crossfadeGain.gain.cancelScheduledValues(now);
      crossfadeGain.gain.setValueAtTime(1.0, now);
    }
  }

  function getAccentHex() {
    try {
      const v = getComputedStyle(document.documentElement).getPropertyValue('--sonora-accent').trim();
      if (v) return v;
    } catch {}
    return '#e59a3c';
  }

  function renderCrossfadePreview() {
    const preview = document.getElementById('crossfadePreviewCurve');
    if (!preview) return;
    const accent = getAccentHex();
    if (crossfadeSeconds <= 0) {
      preview.innerHTML = '<span style="font-size:10px; color:var(--sonora-text-muted, var(--sp-subtext));">Corte direto (sem fade)</span>';
      return;
    }
    // Mini curva SVG de fade-out / fade-in (item #10 do roadmap)
    preview.innerHTML = `
      <svg width="100%" height="22" viewBox="0 0 120 22" preserveAspectRatio="none" aria-hidden="true">
        <path d="M2,4 C38,4 48,18 82,18" fill="none" stroke="rgba(255,255,255,0.42)" stroke-width="1.6"/>
        <path d="M38,18 C72,18 82,4 118,4" fill="none" stroke="${accent}" stroke-width="1.8"/>
      </svg>
      <span style="font-size:10px; color:${accent}; white-space:nowrap;">${crossfadeSeconds}s suave</span>
    `;
  }

  // =========================================================================
  // SLEEP TIMER + PILULA DE CONTAGEM REGRESSIVA
  // =========================================================================
  function ensureSleepTimerPill() {
    let pill = document.getElementById('sleepTimerPill');
    if (pill) return pill;
    const badge = document.getElementById('activeFxBadge');
    if (badge && badge.parentElement) {
      pill = document.createElement('span');
      pill.id = 'sleepTimerPill';
      pill.style.cssText = 'display:none; font-size:10px; font-weight:700; padding:2px 7px; border-radius:999px; background:var(--sonora-accent-soft, rgba(229,154,60,0.14)); color:var(--sonora-accent, #e59a3c); border:1px solid var(--sonora-accent-border, rgba(229,154,60,0.34));';
      badge.parentElement.appendChild(pill);
    }
    return pill;
  }

  function updateSleepTimerPill(text) {
    const pill = ensureSleepTimerPill();
    if (!pill) return;
    if (!text) {
      pill.style.display = 'none';
      pill.textContent = '';
    } else {
      pill.style.display = 'inline-flex';
      pill.textContent = text;
    }
  }

  function setSleepTimer(val) {
    if (sleepTimerInterval) {
      clearInterval(sleepTimerInterval);
      sleepTimerInterval = null;
    }
    sleepDeadline = 0;
    sleepAtTrackEnd = false;

    const strVal = String(val || '0');
    if (strVal === '0') {
      updateSleepTimerPill('');
      toast('Sleep Timer desativado');
      return;
    }

    if (strVal === 'end') {
      sleepAtTrackEnd = true;
      updateSleepTimerPill('Timer: Fim da faixa');
      toast('Sleep Timer: pausará ao fim desta faixa');
      return;
    }

    const minutes = clampNumber(parseInt(strVal, 10), 1, 240, 0);
    if (minutes <= 0) {
      updateSleepTimerPill('');
      return;
    }

    sleepDeadline = Date.now() + minutes * 60 * 1000;
    const tick = () => {
      const remainingMs = sleepDeadline - Date.now();
      if (remainingMs <= 0) {
        clearInterval(sleepTimerInterval);
        sleepTimerInterval = null;
        sleepDeadline = 0;
        updateSleepTimerPill('');
        const sel = document.getElementById('sleepTimerSelect');
        if (sel) sel.value = '0';

        triggerFadeOut(1.2);
        setTimeout(() => {
          if (typeof UnifiedPlayer !== 'undefined' && typeof UnifiedPlayer.pause === 'function') {
            UnifiedPlayer.pause();
          } else {
            const audioEl = getAudioEl();
            if (audioEl) audioEl.pause();
          }
          resetCrossfadeGain();
          toast('Sleep Timer encerrado — reprodução pausada');
        }, 1200);
        return;
      }
      const totalSec = Math.ceil(remainingMs / 1000);
      const m = Math.floor(totalSec / 60);
      const s = totalSec % 60;
      updateSleepTimerPill(`Timer ${m}:${s < 10 ? '0' : ''}${s}`);
    };

    tick();
    sleepTimerInterval = setInterval(tick, 1000);
    toast(`Sleep Timer ativado: ${minutes} min`);
  }

  function consumeSleepAtTrackEnd() {
    if (!sleepAtTrackEnd) return false;
    sleepAtTrackEnd = false;
    updateSleepTimerPill('');
    const sel = document.getElementById('sleepTimerSelect');
    if (sel) sel.value = '0';
    if (typeof UnifiedPlayer !== 'undefined' && typeof UnifiedPlayer.pause === 'function') {
      UnifiedPlayer.pause();
    }
    toast('Sleep Timer: pausado ao fim da faixa');
    return true;
  }

  // =========================================================================
  // HOOKS DO AUDIO ELEMENT & INICIALIZACAO DE UI
  // =========================================================================
  function onTrackStart(track) {
    autoCrossfadeTriggered = false;
    const key = track ? (track.id || `${track.title}_${track.artist}`) : '';
    if (key && key !== lastTrackKey) {
      pendingFadeIn = crossfadeSeconds > 0;
      lastTrackKey = key;
    }

    const audioEl = getAudioEl();
    applyPlaybackRateToAudio(audioEl, FX_CONFIG[currentFx]);

    if (ctx && ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }

    if (pendingFadeIn && isUsingAudioElement()) {
      pendingFadeIn = false;
      triggerFadeIn(Math.min(crossfadeSeconds, 4));
    } else {
      resetCrossfadeGain();
    }
  }

  function injectCrossfadeControlsIfMissing() {
    const existing = document.getElementById('crossfadeSelect');
    if (existing) {
      existing.value = String(crossfadeSeconds);
      const st = getStateObj();
      if (st) st.crossfadeSec = crossfadeSeconds;
      if (!document.getElementById('crossfadePreviewCurve') && existing.parentElement && existing.parentElement.parentElement) {
        const previewRow = document.createElement('div');
        previewRow.id = 'crossfadePreviewCurve';
        previewRow.style.cssText = 'display:flex; align-items:center; justify-content:space-between; gap:8px; margin-top:2px; padding:4px 6px; background:rgba(255,255,255,0.03); border-radius:6px;';
        existing.parentElement.parentElement.appendChild(previewRow);
      }
      renderCrossfadePreview();
      return;
    }

    const sleepSelect = document.getElementById('sleepTimerSelect');
    if (!sleepSelect || !sleepSelect.parentElement || !sleepSelect.parentElement.parentElement) return;

    const card = sleepSelect.parentElement.parentElement;
    const row = document.createElement('div');
    row.style.cssText = 'display:flex; align-items:center; justify-content:space-between; margin-top:4px; font-size:11px; color:var(--sp-subtext); gap:8px;';
    row.innerHTML = `
      <span>Crossfade:</span>
      <select id="crossfadeSelect" onchange="setCrossfade(this.value)" style="background:#141414; color:#fff; border:1px solid var(--sp-border); border-radius:4px; padding:3px 6px; font-size:11px;">
        <option value="0">Desativado</option>
        <option value="2">2 segundos</option>
        <option value="4">4 segundos</option>
        <option value="6">6 segundos</option>
        <option value="8">8 segundos</option>
        <option value="10">10 segundos</option>
      </select>
    `;
    card.appendChild(row);

    const previewRow = document.createElement('div');
    previewRow.id = 'crossfadePreviewCurve';
    previewRow.style.cssText = 'display:flex; align-items:center; justify-content:space-between; gap:8px; margin-top:2px; padding:4px 6px; background:rgba(255,255,255,0.03); border-radius:6px;';
    card.appendChild(previewRow);

    const sel = document.getElementById('crossfadeSelect');
    if (sel) sel.value = String(crossfadeSeconds);
    renderCrossfadePreview();
  }

  function bindAudioElementEvents() {
    const audioEl = getAudioEl();
    if (!audioEl || audioEl.__sonoraFxBound) return;
    audioEl.__sonoraFxBound = true;

    audioEl.addEventListener('play', () => {
      initWebAudioEqualizer();
      if (ctx && ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }
      applyPlaybackRateToAudio(audioEl, FX_CONFIG[currentFx]);
      if (pendingFadeIn) {
        pendingFadeIn = false;
        triggerFadeIn(Math.min(crossfadeSeconds, 4));
      }
    });

    audioEl.addEventListener('timeupdate', () => {
      if (crossfadeSeconds <= 0 || audioEl.paused) return;
      const st = getStateObj();
      if (st && st.isRepeat === 2) return;
      const dur = audioEl.duration;
      if (!Number.isFinite(dur) || dur <= crossfadeSeconds * 2) return;

      const remaining = dur - audioEl.currentTime;
      if (remaining <= crossfadeSeconds && remaining > 0.18 && !autoCrossfadeTriggered) {
        autoCrossfadeTriggered = true;
        triggerFadeOut(Math.max(0.4, remaining - 0.12));
      }
      if (remaining <= 0.18 && autoCrossfadeTriggered) {
        autoCrossfadeTriggered = false;
        if (consumeSleepAtTrackEnd()) return;
        pendingFadeIn = true;
        if (typeof window.playNext === 'function') {
          window.playNext();
        }
      }
    });

    // Capture phase: intercepta Sleep Timer "Fim da faixa" antes do handler ended de app.js
    audioEl.addEventListener('ended', (e) => {
      autoCrossfadeTriggered = false;
      resetCrossfadeGain();
      if (consumeSleepAtTrackEnd()) {
        e.stopImmediatePropagation();
        return;
      }
      if (crossfadeSeconds > 0) {
        pendingFadeIn = true;
      }
    }, true);
  }

  function getFrequencyData() {
    if (!analyserNode || !freqBuffer) return null;
    try {
      analyserNode.getByteFrequencyData(freqBuffer);
      return freqBuffer;
    } catch {
      return null;
    }
  }

  function isAnalyserActive() {
    const audioEl = getAudioEl();
    return Boolean(ctx && analyserNode && audioEl && !audioEl.paused && (audioEl.currentSrc || audioEl.src));
  }

  // =========================================================================
  // BPM REAL VIA DEEZER (/api/deezer?endpoint=track/{id}) + BADGES NA FILA
  // =========================================================================
  function getDeezerTrackId(track) {
    if (!track || typeof track !== 'object') return null;
    if (track.deezerId !== undefined && track.deezerId !== null) {
      const s = String(track.deezerId).trim();
      if (/^\d+$/.test(s) && Number(s) > 0) return s;
    }
    if (track.id !== undefined && track.id !== null) {
      const m = /^dz_(\d+)$/.exec(String(track.id).trim());
      if (m && Number(m[1]) > 0) return m[1];
    }
    return null;
  }

  function getCachedBpm(track) {
    if (!track || typeof track !== 'object') return null;
    const rawOwn = Number(track.bpm);
    const dzId = getDeezerTrackId(track);
    if (Number.isFinite(rawOwn) && rawOwn > 0) {
      const rounded = Math.round(rawOwn);
      if (dzId && !bpmCache.has(dzId)) bpmCache.set(dzId, rounded);
      return rounded;
    }
    if (dzId && bpmCache.has(dzId)) {
      return bpmCache.get(dzId);
    }
    return null;
  }

  async function fetchTrackBpm(track) {
    if (!track || typeof track !== 'object') return null;
    const existing = getCachedBpm(track);
    if (existing !== null) return existing;

    const dzId = getDeezerTrackId(track);
    if (!dzId) return null;
    if (bpmCache.has(dzId)) return bpmCache.get(dzId);
    if (bpmInFlight.has(dzId)) return bpmInFlight.get(dzId);

    const req = fetch(`/api/deezer?endpoint=track/${encodeURIComponent(dzId)}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        const raw = data && Number(data.bpm);
        if (Number.isFinite(raw) && raw > 0) {
          const bpm = Math.round(raw);
          track.bpm = bpm;
          bpmCache.set(dzId, bpm);
          return bpm;
        }
        bpmCache.set(dzId, null);
        return null;
      })
      .catch(() => null)
      .finally(() => {
        bpmInFlight.delete(dzId);
      });

    bpmInFlight.set(dzId, req);
    return req;
  }

  async function fetchQueueBpms(tracks, concurrency = 4) {
    if (!Array.isArray(tracks) || tracks.length === 0) return [];
    const limit = Math.max(1, Math.min(6, Number(concurrency) || 4));
    const results = new Array(tracks.length).fill(null);
    let cursor = 0;

    async function worker() {
      while (cursor < tracks.length) {
        const idx = cursor++;
        results[idx] = await fetchTrackBpm(tracks[idx]);
      }
    }

    const workers = [];
    for (let i = 0; i < Math.min(limit, tracks.length); i++) {
      workers.push(worker());
    }
    await Promise.all(workers);
    return results;
  }

  function ensureMediaDynamicStyles() {
    if (document.getElementById('sonoraMediaFxStyles')) return;
    const style = document.createElement('style');
    style.id = 'sonoraMediaFxStyles';
    style.textContent = `
      .queue-mix-bar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        flex-wrap: wrap;
        gap: 10px;
        padding: 10px 14px;
        margin-bottom: 12px;
        background: var(--sonora-bg-surface, #1a1d24);
        border: 1px solid var(--sonora-border, rgba(255,255,255,0.07));
        border-radius: var(--sonora-radius-md, 10px);
      }
      .queue-mix-info {
        display: flex;
        align-items: center;
        gap: 10px;
        font-size: 12px;
        color: var(--sonora-text-secondary, #a6acb8);
      }
      .queue-mix-presets {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-wrap: wrap;
      }
      .queue-mix-chip {
        background: var(--sonora-bg-inset, #101217);
        border: 1px solid var(--sonora-border, rgba(255,255,255,0.07));
        color: var(--sonora-text-secondary, #a6acb8);
        border-radius: 999px;
        padding: 4px 10px;
        font-size: 11px;
        font-weight: 700;
        cursor: pointer;
        transition: all 140ms ease;
      }
      .queue-mix-chip:hover {
        color: var(--sonora-text, #f4f5f7);
        border-color: var(--sonora-border-hover, rgba(255,255,255,0.15));
      }
      .queue-mix-chip.active {
        background: var(--sonora-accent-soft, rgba(229,154,60,0.14));
        border-color: var(--sonora-accent-border, rgba(229,154,60,0.34));
        color: var(--sonora-accent, #e59a3c);
      }
      .queue-bpm-badge {
        display: inline-flex;
        align-items: center;
        margin-left: 8px;
        padding: 1px 7px;
        border-radius: 999px;
        font-family: var(--font-mono, monospace);
        font-size: 10px;
        font-weight: 700;
        letter-spacing: 0.2px;
        background: var(--sonora-accent-soft, rgba(229,154,60,0.14));
        color: var(--sonora-accent, #e59a3c);
        border: 1px solid var(--sonora-accent-border, rgba(229,154,60,0.34));
        vertical-align: middle;
      }
    `;
    document.head.insertBefore(style, document.head.firstChild);
  }

  function renderQueueMixBar(container, tracks) {
    if (!container || !Array.isArray(tracks) || tracks.length === 0) return;
    let bar = document.getElementById('queueMixBar');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'queueMixBar';
      bar.className = 'queue-mix-bar';
      container.prepend(bar);
    }

    const accent = getAccentHex();
    const presets = [
      { sec: 0, label: 'Corte seco 0s' },
      { sec: 4, label: 'Suave 4s' },
      { sec: 8, label: 'Mix DJ 8s' },
      { sec: 12, label: 'Longo 12s' }
    ];

    const svgCurve = crossfadeSeconds > 0
      ? `<svg width="64" height="20" viewBox="0 0 64 20" aria-hidden="true">
           <path d="M2,3 C20,3 26,17 44,17" fill="none" stroke="rgba(255,255,255,0.42)" stroke-width="1.6"/>
           <path d="M20,17 C38,17 44,3 62,3" fill="none" stroke="${accent}" stroke-width="1.8"/>
         </svg>`
      : '';

    bar.innerHTML = `
      <div class="queue-mix-info">
        ${svgCurve}
        <span><strong style="color:var(--sonora-text,#f4f5f7);">Mix &amp; Transição:</strong> ${crossfadeSeconds > 0 ? `Crossfade ${crossfadeSeconds}s · Suave` : 'Sem crossfade'}</span>
      </div>
      <div class="queue-mix-presets">
        ${presets.map(p => `<button type="button" class="queue-mix-chip ${crossfadeSeconds === p.sec ? 'active' : ''}" data-cf-sec="${p.sec}">${p.label}</button>`).join('')}
      </div>
    `;

    bar.querySelectorAll('[data-cf-sec]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const sec = parseInt(btn.getAttribute('data-cf-sec'), 10);
        setCrossfade(sec);
        renderQueueMixBar(container, tracks);
      });
    });
  }

  function applyBpmBadgeToRow(row, bpm) {
    if (!row || !row.isConnected || !Number.isFinite(bpm) || bpm <= 0) return;
    const artistEl = row.querySelector('.track-artist');
    const titleEl = row.querySelector('.track-title');
    const host = artistEl || titleEl;
    if (!host) return;

    let badge = row.querySelector('.queue-bpm-badge');
    if (!badge) {
      badge = document.createElement('span');
      badge.className = 'queue-bpm-badge';
      host.appendChild(badge);
    }
    badge.textContent = `${bpm} BPM`;
  }

  function hydrateQueueBpmBadges() {
    const container = document.getElementById('queueContentContainer');
    if (!container) return;
    const st = getStateObj();
    if (!st || st.queueTab !== 'queue') return;

    const list = (window.renderedTrackLists && Array.isArray(window.renderedTrackLists.queueContentContainer))
      ? window.renderedTrackLists.queueContentContainer
      : [];
    if (list.length === 0) return;

    ensureMediaDynamicStyles();
    isMutatingQueueDom = true;
    try {
      renderQueueMixBar(container, list);

      const rows = container.querySelectorAll('tbody tr.track-row');
      const toFetch = [];

      rows.forEach((row, idx) => {
        const track = list[idx];
        if (!track) return;
        const cached = getCachedBpm(track);
        if (cached !== null && cached > 0) {
          applyBpmBadgeToRow(row, cached);
        } else {
          const dzId = getDeezerTrackId(track);
          if (dzId && !bpmCache.has(dzId) && toFetch.length < 25) {
            toFetch.push({ row, track });
          }
        }
      });

      if (toFetch.length > 0) {
        let cursor = 0;
        const runWorker = async () => {
          while (cursor < toFetch.length) {
            const item = toFetch[cursor++];
            const bpm = await fetchTrackBpm(item.track);
            if (bpm && bpm > 0 && item.row.isConnected) {
              isMutatingQueueDom = true;
              try {
                applyBpmBadgeToRow(item.row, bpm);
              } finally {
                isMutatingQueueDom = false;
              }
            }
          }
        };
        const workers = [];
        for (let i = 0; i < Math.min(4, toFetch.length); i++) {
          workers.push(runWorker());
        }
        Promise.all(workers).catch(() => {});
      }
    } finally {
      isMutatingQueueDom = false;
    }
  }

  function observeQueueContainer() {
    const container = document.getElementById('queueContentContainer');
    if (!container || queueObserver || typeof MutationObserver !== 'function') return;

    queueObserver = new MutationObserver(() => {
      if (isMutatingQueueDom || queueHydrateScheduled) return;
      queueHydrateScheduled = true;
      Promise.resolve().then(() => {
        queueHydrateScheduled = false;
        hydrateQueueBpmBadges();
      });
    });

    queueObserver.observe(container, { childList: true });
  }

  function initAudioFxModule() {
    ensureMediaDynamicStyles();
    bindAudioElementEvents();
    injectCrossfadeControlsIfMissing();
    ensureSleepTimerPill();
    updateFxButtonsUI();
    applyStudioFx(currentFx, { silent: true });
    observeQueueContainer();
    hydrateQueueBpmBadges();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initAudioFxModule);
  } else {
    initAudioFxModule();
  }

  // Exportacoes globais esperadas pelo HTML e por outros modulos
  window.initWebAudioEqualizer = initWebAudioEqualizer;
  window.applyStudioFx = applyStudioFx;
  window.toggle8DAudio = toggle8DAudio;
  window.openEqualizerModal = openEqualizerModal;
  window.updateEqBand = updateEqBand;
  window.applyEqPreset = applyEqPreset;
  window.setSleepTimer = setSleepTimer;
  window.setCrossfade = setCrossfade;
  if (typeof window.getProxiedAudioUrl !== 'function') {
    window.getProxiedAudioUrl = getProxiedAudioUrl;
  }

  window.SonoraAudioFX = {
    initWebAudioEqualizer,
    applyStudioFx,
    toggle8DAudio,
    setCrossfade,
    getCrossfade: () => crossfadeSeconds,
    setSleepTimer,
    consumeSleepAtTrackEnd,
    onTrackStart,
    getProxiedAudioUrl,
    getFrequencyData,
    isAnalyserActive,
    getAnalyser: () => analyserNode,
    getAudioContext: () => ctx,
    getDeezerTrackId,
    getCachedBpm,
    fetchTrackBpm,
    fetchQueueBpms,
    hydrateQueueBpmBadges,
    getState: () => ({
      fx: currentFx,
      is8D: is8DEnabled,
      crossfadeSeconds,
      sleepAtTrackEnd,
      sleepDeadline
    })
  };
})();
