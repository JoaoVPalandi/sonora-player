// Sonora Player — Visualizador Circular 360°, PiP (captureStream) & MediaSession (dono: @media)
(() => {
  'use strict';

  const BAR_COUNT = 64;
  const reducedMotionQuery = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;

  let visMode = clampInt(parseInt(loadSaved('sonora_vis_mode', '0'), 10), 0, 2, 0);
  let rafId = null;
  let lastFrameTs = 0;
  let vinylAngle = 0;
  let wavePhase = 0;
  let bassEnergy = 0;
  let lastMediaPosUpdate = 0;

  const smoothedBins = new Float32Array(BAR_COUNT);
  const peakCaps = new Float32Array(BAR_COUNT);
  const shockwaves = []; // { radius, alpha, color }
  let lastBeatTime = 0;

  // Estado do PiP e Mini-Player (3 densidades adaptativas: compact | medium | expanded)
  const DENSITIES = ['compact', 'medium', 'expanded'];
  let miniDensity = loadSaved('sonora_mini_density', 'medium');
  if (!DENSITIES.includes(miniDensity)) miniDensity = 'medium';
  let pipDensity = loadSaved('sonora_pip_density', 'expanded');
  if (!DENSITIES.includes(pipDensity)) pipDensity = 'expanded';

  let pipStream = null;
  let pipCoverImg = null;
  let pipCoverLoaded = false;
  let pipCoverSrcKey = '';
  let lastSyncedTrackKey = '';
  let mediaSessionBound = false;

  function loadSaved(key, fallback) {
    try {
      const v = localStorage.getItem(key);
      return v !== null ? v : fallback;
    } catch {
      return fallback;
    }
  }

  function saveVal(key, val) {
    try {
      localStorage.setItem(key, String(val));
    } catch {}
  }

  function clampInt(val, min, max, fallback) {
    if (!Number.isFinite(val)) return fallback;
    return Math.min(max, Math.max(min, val));
  }

  function getStateObj() {
    return typeof state !== 'undefined' ? state : (window.state || null);
  }

  function isReducedMotion() {
    return Boolean(reducedMotionQuery && reducedMotionQuery.matches);
  }

  function isPlayingNow() {
    const st = getStateObj();
    if (st && typeof st.isPlaying === 'boolean') return st.isPlaying;
    const audioEl = document.getElementById('audioEngine');
    return Boolean(audioEl && !audioEl.paused);
  }

  function getCurrentTrack() {
    const st = getStateObj();
    return st ? st.currentTrack : null;
  }

  function toast(msg) {
    if (typeof window.showToast === 'function') window.showToast(msg);
  }

  // =========================================================================
  // VISIBILIDADE & ECONOMIA DE CPU
  // =========================================================================
  function isMainCanvasVisible() {
    if (document.hidden) return false;
    const view = document.getElementById('viewCircular');
    const canvas = document.getElementById('mainCircularCanvas');
    if (!view || !canvas) return false;
    return view.classList.contains('active') && canvas.offsetWidth > 0 && canvas.offsetHeight > 0;
  }

  function isSidebarCanvasVisible() {
    if (document.hidden) return false;
    const sidebar = document.getElementById('npRightSidebar');
    const canvas = document.getElementById('sidebarCircularCanvas');
    if (!sidebar || !canvas) return false;
    return !sidebar.classList.contains('collapsed') && sidebar.offsetWidth > 0 && canvas.offsetWidth > 0;
  }

  function isPipActive() {
    const pipVideo = document.getElementById('pipVideo');
    return Boolean(pipVideo && document.pictureInPictureElement === pipVideo);
  }

  function isMiniCanvasVisible() {
    if (document.hidden || miniDensity === 'compact') return false;
    const mp = document.getElementById('miniPlayer');
    const canvas = document.getElementById('miniCircularCanvas');
    if (!mp || !canvas) return false;
    return mp.classList.contains('visible') && canvas.offsetWidth > 0 && canvas.offsetHeight > 0;
  }

  function hasActiveEnergy() {
    for (let i = 0; i < BAR_COUNT; i++) {
      if (smoothedBins[i] > 0.5 || peakCaps[i] > 0.5) return true;
    }
    return shockwaves.length > 0;
  }

  function shouldRunLoop() {
    const anyVisible = isMainCanvasVisible() || isSidebarCanvasVisible() || isMiniCanvasVisible() || isPipActive();
    if (!anyVisible) return false;
    if (isPlayingNow() || isPipActive()) return true;
    return hasActiveEnergy();
  }

  function ensureLoopRunning() {
    if (rafId !== null) return;
    if (!shouldRunLoop()) return;
    lastFrameTs = 0;
    rafId = window.requestAnimationFrame(renderFrame);
  }

  function stopLoop() {
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
  }

  // =========================================================================
  // MODO DO VISUALIZADOR
  // =========================================================================
  function updateModeButtonsUI() {
    for (let i = 0; i <= 2; i++) {
      const btn = document.getElementById(`visModeBtn${i}`);
      if (btn) btn.classList.toggle('active', i === visMode);
    }
  }

  function setVisualizerMode(mode) {
    visMode = clampInt(parseInt(mode, 10), 0, 2, 0);
    saveVal('sonora_vis_mode', visMode);
    updateModeButtonsUI();

    const labels = ['Ondas Neon 360°', 'Barras Radiais', 'Pulso Bass Shockwave'];
    toast(`Visualizador: ${labels[visMode]}`);
    ensureLoopRunning();
    drawActiveTargetsOnce();
  }

  // =========================================================================
  // AMOSTRAGEM DE FREQUENCIAS (REAL WEB AUDIO + FALLBACK YOUTUBE)
  // =========================================================================
  function hashTrackSeed(track) {
    if (!track) return 17;
    const str = `${track.title || ''}:${track.artist || ''}`;
    let h = 0;
    for (let i = 0; i < str.length; i++) {
      h = ((h << 5) - h + str.charCodeAt(i)) | 0;
    }
    return Math.abs(h) % 997;
  }

  function sampleSpectrum(nowMs) {
    const playing = isPlayingNow();
    const fxApi = window.SonoraAudioFX;
    const analyserActive = Boolean(fxApi && typeof fxApi.isAnalyserActive === 'function' && fxApi.isAnalyserActive());
    const rawFreq = analyserActive && typeof fxApi.getFrequencyData === 'function' ? fxApi.getFrequencyData() : null;

    let hasRealSignal = false;
    if (rawFreq && rawFreq.length >= BAR_COUNT) {
      let sum = 0;
      for (let i = 0; i < BAR_COUNT; i++) sum += rawFreq[i];
      if (sum > 8) hasRealSignal = true;
    }

    const track = getCurrentTrack();
    const seed = hashTrackSeed(track);
    const t = nowMs * 0.001;
    const fxState = fxApi && fxApi.getState ? fxApi.getState() : { fx: 'normal' };
    const speedMult = fxState.fx === 'nightcore' ? 1.2 : (fxState.fx === 'slowed' ? 0.86 : 1.0);

    let bassSum = 0;

    for (let i = 0; i < BAR_COUNT; i++) {
      let target = 0;

      if (playing) {
        if (hasRealSignal) {
          // Mapeia os bins da FFT com enfase suave nos graves e medios
          const binIdx = Math.min(rawFreq.length - 1, Math.floor(i * 1.15));
          target = rawFreq[binIdx];
        } else {
          // Fallback gracioso reativo para YouTube iframe ou stream sem AnalyserNode
          const norm = i / BAR_COUNT;
          const beatPulse = Math.pow(0.5 + 0.5 * Math.sin(t * 4.2 * speedMult + seed * 0.1), 2.2);
          const harmonic1 = 0.5 + 0.5 * Math.sin(norm * Math.PI * 6 + t * 3.1 * speedMult + seed);
          const harmonic2 = 0.5 + 0.5 * Math.cos(norm * Math.PI * 10 - t * 2.4 * speedMult);
          const bassEnvelope = i < 12 ? 1.0 : Math.max(0.32, 1.0 - norm * 0.65);
          target = (42 + beatPulse * 115 + harmonic1 * 58 + harmonic2 * 35) * bassEnvelope;
          target = Math.min(245, Math.max(12, target));
        }
      }

      const attack = target > smoothedBins[i] ? 0.42 : 0.16;
      smoothedBins[i] += (target - smoothedBins[i]) * attack;
      if (smoothedBins[i] < 0.3 && !playing) smoothedBins[i] = 0;

      if (smoothedBins[i] > peakCaps[i]) {
        peakCaps[i] = smoothedBins[i];
      } else {
        peakCaps[i] = Math.max(0, peakCaps[i] - 1.6);
      }

      if (i < 7) bassSum += smoothedBins[i];
    }

    bassEnergy = bassSum / (7 * 255);

    // Dispara ondas de choque no modo 2 quando ha pico de grave
    if (playing && visMode === 2 && bassEnergy > 0.58 && nowMs - lastBeatTime > 240 && !isReducedMotion()) {
      lastBeatTime = nowMs;
      shockwaves.push({
        radius: 0.38,
        alpha: 0.78,
        color: '#e59a3c'
      });
      if (shockwaves.length > 6) shockwaves.shift();
    }
  }

  // =========================================================================
  // RENDERIZACAO EM CANVAS 2D (CIRCULAR + SIDEBAR + PIP)
  // =========================================================================
  function drawCircularSpectrum(ctx2d, width, height, innerRadius, maxBarLen, options = {}) {
    const cx = width / 2;
    const cy = height / 2;
    const reduced = isReducedMotion();

    // Halo pulsante de grave (Ambar Acustico Sonora)
    const haloRadius = innerRadius + maxBarLen * (0.55 + bassEnergy * 0.55);
    const haloGrad = ctx2d.createRadialGradient(cx, cy, innerRadius * 0.7, cx, cy, haloRadius);
    haloGrad.addColorStop(0, `rgba(229, 154, 60, ${(0.14 + bassEnergy * 0.28).toFixed(3)})`);
    haloGrad.addColorStop(0.55, `rgba(201, 130, 41, ${(0.06 + bassEnergy * 0.14).toFixed(3)})`);
    haloGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx2d.fillStyle = haloGrad;
    ctx2d.beginPath();
    ctx2d.arc(cx, cy, haloRadius, 0, Math.PI * 2);
    ctx2d.fill();

    // Anel base sutil
    ctx2d.strokeStyle = `rgba(229, 154, 60, ${(0.20 + bassEnergy * 0.35).toFixed(3)})`;
    ctx2d.lineWidth = 1.5;
    ctx2d.beginPath();
    ctx2d.arc(cx, cy, innerRadius, 0, Math.PI * 2);
    ctx2d.stroke();

    if (visMode === 0) {
      // MODO 0: Ondas Neon 360° (onda fechada + barras suaves)
      ctx2d.save();
      ctx2d.beginPath();
      for (let i = 0; i <= BAR_COUNT; i++) {
        const idx = i % BAR_COUNT;
        const angle = (idx / BAR_COUNT) * Math.PI * 2 - Math.PI / 2 + (reduced ? 0 : wavePhase * 0.35);
        const amp = (smoothedBins[idx] / 255) * maxBarLen * 0.9;
        const r = innerRadius + 6 + amp;
        const x = cx + Math.cos(angle) * r;
        const y = cy + Math.sin(angle) * r;
        if (i === 0) ctx2d.moveTo(x, y);
        else ctx2d.lineTo(x, y);
      }
      ctx2d.closePath();
      ctx2d.strokeStyle = '#e59a3c';
      ctx2d.lineWidth = options.compact ? 2 : 2.6;
      ctx2d.shadowColor = 'rgba(229, 154, 60, 0.72)';
      ctx2d.shadowBlur = reduced ? 4 : 12;
      ctx2d.stroke();
      ctx2d.fillStyle = `rgba(229, 154, 60, ${(0.08 + bassEnergy * 0.12).toFixed(3)})`;
      ctx2d.fill();
      ctx2d.restore();

      // Barras internas sutis
      for (let i = 0; i < BAR_COUNT; i++) {
        const angle = (i / BAR_COUNT) * Math.PI * 2 - Math.PI / 2;
        const val = smoothedBins[i] / 255;
        const len = Math.max(3, val * maxBarLen * 0.68);
        const x1 = cx + Math.cos(angle) * (innerRadius + 2);
        const y1 = cy + Math.sin(angle) * (innerRadius + 2);
        const x2 = cx + Math.cos(angle) * (innerRadius + 2 + len);
        const y2 = cy + Math.sin(angle) * (innerRadius + 2 + len);

        ctx2d.strokeStyle = `hsla(${28 + (i / BAR_COUNT) * 18}, 82%, ${52 + val * 18}%, 0.78)`;
        ctx2d.lineWidth = options.compact ? 2 : 2.8;
        ctx2d.lineCap = 'round';
        ctx2d.beginPath();
        ctx2d.moveTo(x1, y1);
        ctx2d.lineTo(x2, y2);
        ctx2d.stroke();
      }
    } else if (visMode === 1) {
      // MODO 1: 64 Barras Radiais com Peak Caps
      const barWidth = options.compact ? 2.4 : 3.6;
      for (let i = 0; i < BAR_COUNT; i++) {
        const angle = (i / BAR_COUNT) * Math.PI * 2 - Math.PI / 2;
        const val = smoothedBins[i] / 255;
        const peakVal = peakCaps[i] / 255;
        const len = Math.max(4, val * maxBarLen);

        const r1 = innerRadius + 3;
        const r2 = r1 + len;
        const x1 = cx + Math.cos(angle) * r1;
        const y1 = cy + Math.sin(angle) * r1;
        const x2 = cx + Math.cos(angle) * r2;
        const y2 = cy + Math.sin(angle) * r2;

        ctx2d.strokeStyle = `hsla(${26 + val * 18}, 86%, ${50 + val * 20}%, 0.92)`;
        ctx2d.lineWidth = barWidth;
        ctx2d.lineCap = 'round';
        ctx2d.beginPath();
        ctx2d.moveTo(x1, y1);
        ctx2d.lineTo(x2, y2);
        ctx2d.stroke();

        // Peak cap
        if (peakVal > 0.05) {
          const rp = r1 + peakVal * maxBarLen + 3;
          ctx2d.fillStyle = 'rgba(244, 245, 247, 0.88)';
          ctx2d.beginPath();
          ctx2d.arc(cx + Math.cos(angle) * rp, cy + Math.sin(angle) * rp, options.compact ? 1.3 : 1.9, 0, Math.PI * 2);
          ctx2d.fill();
        }
      }
    } else {
      // MODO 2: Pulso Bass Shockwave
      for (let i = shockwaves.length - 1; i >= 0; i--) {
        const sw = shockwaves[i];
        const r = sw.radius * Math.min(width, height) * 0.48;
        ctx2d.strokeStyle = `rgba(229, 154, 60, ${sw.alpha.toFixed(3)})`;
        ctx2d.lineWidth = 2.5;
        ctx2d.beginPath();
        ctx2d.arc(cx, cy, r, 0, Math.PI * 2);
        ctx2d.stroke();
      }

      for (let i = 0; i < BAR_COUNT; i++) {
        const angle = (i / BAR_COUNT) * Math.PI * 2 - Math.PI / 2;
        const val = smoothedBins[i] / 255;
        const spike = Math.max(4, Math.pow(val, 1.25) * maxBarLen * 1.05);
        const rStart = innerRadius + bassEnergy * 8;
        const x1 = cx + Math.cos(angle) * rStart;
        const y1 = cy + Math.sin(angle) * rStart;
        const x2 = cx + Math.cos(angle) * (rStart + spike);
        const y2 = cy + Math.sin(angle) * (rStart + spike);

        ctx2d.strokeStyle = i % 2 === 0 ? 'rgba(229, 154, 60, 0.92)' : 'rgba(240, 170, 80, 0.68)';
        ctx2d.lineWidth = options.compact ? 2.1 : 3.2;
        ctx2d.lineCap = 'round';
        ctx2d.beginPath();
        ctx2d.moveTo(x1, y1);
        ctx2d.lineTo(x2, y2);
        ctx2d.stroke();
      }
    }
  }

  function renderMainCanvas() {
    const canvas = document.getElementById('mainCircularCanvas');
    if (!canvas) return;
    const ctx2d = canvas.getContext('2d');
    if (!ctx2d) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx2d.clearRect(0, 0, w, h);

    // wrapper da capa central tem 220px em palco ~440px => raio relativo ~0.26 * w
    const innerR = w * 0.255;
    const maxLen = w * 0.20;
    drawCircularSpectrum(ctx2d, w, h, innerR, maxLen, { compact: false });

    const coverEl = document.getElementById('mainCircularCover');
    if (coverEl) {
      coverEl.style.transform = `rotate(${vinylAngle.toFixed(2)}deg)`;
    }
  }

  function renderSidebarCanvas() {
    const canvas = document.getElementById('sidebarCircularCanvas');
    if (!canvas) return;
    const ctx2d = canvas.getContext('2d');
    if (!ctx2d) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx2d.clearRect(0, 0, w, h);

    const innerR = Math.min(w, h) * 0.265;
    const maxLen = Math.min(w, h) * 0.19;
    drawCircularSpectrum(ctx2d, w, h, innerR, maxLen, { compact: true });

    const coverEl = document.getElementById('sidebarCircularCover');
    if (coverEl) {
      coverEl.style.transform = `rotate(${vinylAngle.toFixed(2)}deg)`;
    }
  }

  function drawRoundedRect(ctx2d, x, y, w, h, r) {
    if (typeof ctx2d.roundRect === 'function') {
      ctx2d.beginPath();
      ctx2d.roundRect(x, y, w, h, r);
      return;
    }
    const radius = Math.min(r, w / 2, h / 2);
    ctx2d.beginPath();
    ctx2d.moveTo(x + radius, y);
    ctx2d.lineTo(x + w - radius, y);
    ctx2d.quadraticCurveTo(x + w, y, x + w, y + radius);
    ctx2d.lineTo(x + w, y + h - radius);
    ctx2d.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
    ctx2d.lineTo(x + radius, y + h);
    ctx2d.quadraticCurveTo(x, y + h, x, y + h - radius);
    ctx2d.lineTo(x, y + radius);
    ctx2d.quadraticCurveTo(x, y, x + radius, y);
    ctx2d.closePath();
  }

  function drawFallbackVinylCenter(ctx2d, cx, cy, r, track) {
    const grad = ctx2d.createRadialGradient(cx, cy, r * 0.1, cx, cy, r);
    grad.addColorStop(0, '#e59a3c');
    grad.addColorStop(0.32, '#4a3010');
    grad.addColorStop(0.36, '#14161c');
    grad.addColorStop(1, '#0d0e12');
    ctx2d.fillStyle = grad;
    ctx2d.beginPath();
    ctx2d.arc(cx, cy, r, 0, Math.PI * 2);
    ctx2d.fill();

    if (track && track.title) {
      ctx2d.fillStyle = 'rgba(244,245,247,0.88)';
      ctx2d.font = '700 13px sans-serif';
      ctx2d.textAlign = 'center';
      ctx2d.fillText(String(track.title).slice(0, 14), cx, cy + r * 0.62);
    }
  }

  function renderPipCanvas() {
    const canvas = document.getElementById('pipCanvas');
    if (!canvas) return;
    const ctx2d = canvas.getContext('2d');
    if (!ctx2d) return;

    const w = canvas.width;
    const h = canvas.height;
    const track = getCurrentTrack();
    const title = track ? (track.title || 'Sonora Player') : 'Sonora Player';
    const artist = track ? (track.artist || 'Pronto para reproduzir') : 'Selecione uma música';

    let progress = 0;
    if (typeof UnifiedPlayer !== 'undefined') {
      const curr = UnifiedPlayer.getCurrentTime ? UnifiedPlayer.getCurrentTime() : 0;
      const dur = UnifiedPlayer.getDuration ? UnifiedPlayer.getDuration() : 0;
      if (dur > 0) progress = Math.min(1, Math.max(0, curr / dur));
    }

    // Fundo escuro sofisticado (Warm Studio Obsidian)
    const bgGrad = ctx2d.createRadialGradient(w / 2, h * 0.45, 20, w / 2, h * 0.45, w * 0.72);
    bgGrad.addColorStop(0, '#241b11');
    bgGrad.addColorStop(0.6, '#14161c');
    bgGrad.addColorStop(1, '#0a0b0e');
    ctx2d.fillStyle = bgGrad;
    ctx2d.fillRect(0, 0, w, h);

    if (pipDensity === 'compact') {
      // DENSIDADE 1: Barra Fina Compacta (capa + mini espectro linear + titulo/artista + borda progresso)
      const thumbSize = 96;
      const tx = 26;
      const ty = Math.round(h / 2 - thumbSize / 2) - 8;

      ctx2d.save();
      drawRoundedRect(ctx2d, tx, ty, thumbSize, thumbSize, 14);
      ctx2d.clip();
      if (pipCoverImg && pipCoverLoaded && pipCoverImg.naturalWidth > 0) {
        ctx2d.drawImage(pipCoverImg, tx, ty, thumbSize, thumbSize);
      } else {
        drawFallbackVinylCenter(ctx2d, tx + thumbSize / 2, ty + thumbSize / 2, thumbSize / 2, track);
      }
      ctx2d.restore();

      const textX = tx + thumbSize + 20;
      ctx2d.fillStyle = '#f4f5f7';
      ctx2d.font = '800 22px system-ui, -apple-system, sans-serif';
      ctx2d.textAlign = 'left';
      ctx2d.fillText(title.length > 22 ? `${title.slice(0, 20)}…` : title, textX, ty + 32);

      ctx2d.fillStyle = '#e59a3c';
      ctx2d.font = '600 15px system-ui, -apple-system, sans-serif';
      ctx2d.fillText(artist.length > 28 ? `${artist.slice(0, 26)}…` : artist, textX, ty + 58);

      // Espectro linear compacto abaixo dos metadados
      const barCountCompact = 28;
      const barStep = (w - textX - 24) / barCountCompact;
      for (let i = 0; i < barCountCompact; i++) {
        const val = smoothedBins[Math.floor((i / barCountCompact) * BAR_COUNT)] / 255;
        const bh = Math.max(4, val * 44);
        ctx2d.fillStyle = `rgba(229, 154, 60, ${(0.45 + val * 0.52).toFixed(2)})`;
        ctx2d.fillRect(textX + i * barStep, ty + 112 - bh, Math.max(3, barStep - 3), bh);
      }
    } else if (pipDensity === 'medium') {
      // DENSIDADE 2: Card Medio (vinil medio + ondas + metadados detalhados)
      const cx = w / 2;
      const cy = h * 0.38;
      ctx2d.save();
      ctx2d.translate(0, cy - h / 2);
      drawCircularSpectrum(ctx2d, w, h, 70, 56, { compact: true });
      ctx2d.restore();

      const discR = 64;
      ctx2d.save();
      ctx2d.beginPath();
      ctx2d.arc(cx, cy, discR, 0, Math.PI * 2);
      ctx2d.closePath();
      ctx2d.clip();
      if (pipCoverImg && pipCoverLoaded && pipCoverImg.naturalWidth > 0) {
        ctx2d.save();
        ctx2d.translate(cx, cy);
        ctx2d.rotate((vinylAngle * Math.PI) / 180);
        ctx2d.drawImage(pipCoverImg, -discR, -discR, discR * 2, discR * 2);
        ctx2d.restore();
      } else {
        drawFallbackVinylCenter(ctx2d, cx, cy, discR, track);
      }
      ctx2d.restore();

      ctx2d.fillStyle = '#0d0e12';
      ctx2d.beginPath();
      ctx2d.arc(cx, cy, 13, 0, Math.PI * 2);
      ctx2d.fill();
      ctx2d.strokeStyle = '#e59a3c';
      ctx2d.lineWidth = 2;
      ctx2d.stroke();

      ctx2d.fillStyle = '#f4f5f7';
      ctx2d.font = '800 20px system-ui, -apple-system, sans-serif';
      ctx2d.textAlign = 'center';
      ctx2d.fillText(title.length > 34 ? `${title.slice(0, 32)}…` : title, cx, h - 86);

      ctx2d.fillStyle = '#e59a3c';
      ctx2d.font = '600 14px system-ui, -apple-system, sans-serif';
      ctx2d.fillText(artist.length > 40 ? `${artist.slice(0, 38)}…` : artist, cx, h - 60);

      const album = track && track.album ? String(track.album) : 'Sonora Studio';
      ctx2d.fillStyle = 'rgba(166,172,184,0.8)';
      ctx2d.font = '500 12px system-ui, -apple-system, sans-serif';
      ctx2d.fillText(album.length > 42 ? `${album.slice(0, 40)}…` : album, cx, h - 36);
    } else {
      // DENSIDADE 3: Square Art Expandida (vinil 360° grande + halo + metadados limpos)
      const cx = w / 2;
      const cy = h * 0.45;

      ctx2d.save();
      ctx2d.translate(0, cy - h / 2);
      drawCircularSpectrum(ctx2d, w, h, 96, 78, { compact: false });
      ctx2d.restore();

      const discR = 90;
      ctx2d.save();
      ctx2d.beginPath();
      ctx2d.arc(cx, cy, discR, 0, Math.PI * 2);
      ctx2d.closePath();
      ctx2d.clip();

      if (pipCoverImg && pipCoverLoaded && pipCoverImg.naturalWidth > 0) {
        ctx2d.save();
        ctx2d.translate(cx, cy);
        ctx2d.rotate((vinylAngle * Math.PI) / 180);
        ctx2d.drawImage(pipCoverImg, -discR, -discR, discR * 2, discR * 2);
        ctx2d.restore();
      } else {
        drawFallbackVinylCenter(ctx2d, cx, cy, discR, track);
      }
      ctx2d.restore();

      ctx2d.strokeStyle = 'rgba(255,255,255,0.18)';
      ctx2d.lineWidth = 3;
      ctx2d.beginPath();
      ctx2d.arc(cx, cy, discR, 0, Math.PI * 2);
      ctx2d.stroke();

      ctx2d.fillStyle = '#0d0e12';
      ctx2d.beginPath();
      ctx2d.arc(cx, cy, 18, 0, Math.PI * 2);
      ctx2d.fill();
      ctx2d.strokeStyle = '#e59a3c';
      ctx2d.lineWidth = 2.5;
      ctx2d.stroke();

      ctx2d.fillStyle = '#f4f5f7';
      ctx2d.font = '800 20px system-ui, -apple-system, sans-serif';
      ctx2d.textAlign = 'center';
      ctx2d.fillText(title.length > 34 ? `${title.slice(0, 32)}…` : title, cx, h - 54);

      ctx2d.fillStyle = '#e59a3c';
      ctx2d.font = '600 14px system-ui, -apple-system, sans-serif';
      ctx2d.fillText(artist.length > 40 ? `${artist.slice(0, 38)}…` : artist, cx, h - 30);
    }

    // Badge de FX ativo no topo direito do PiP
    const fxApi = window.SonoraAudioFX;
    if (fxApi && typeof fxApi.getState === 'function') {
      const fxSt = fxApi.getState();
      const pills = [];
      if (fxSt.fx === 'slowed') pills.push('SLOWED');
      if (fxSt.fx === 'nightcore') pills.push('NIGHTCORE');
      if (fxSt.is8D) pills.push('8D');
      if (pills.length > 0) {
        const badgeText = pills.join(' • ');
        ctx2d.fillStyle = 'rgba(229,154,60,0.16)';
        ctx2d.strokeStyle = 'rgba(229,154,60,0.45)';
        ctx2d.lineWidth = 1;
        const bw = Math.max(58, badgeText.length * 8 + 18);
        drawRoundedRect(ctx2d, w - bw - 14, 14, bw, 24, 12);
        ctx2d.fill();
        ctx2d.stroke();
        ctx2d.fillStyle = '#e59a3c';
        ctx2d.font = '700 11px system-ui, sans-serif';
        ctx2d.textAlign = 'center';
        ctx2d.fillText(badgeText, w - bw / 2 - 14, 30);
      }
    }

    // Barra de progresso na borda inferior do PiP (#8 do roadmap #16)
    ctx2d.fillStyle = 'rgba(255,255,255,0.14)';
    ctx2d.fillRect(0, h - 6, w, 6);
    ctx2d.fillStyle = '#e59a3c';
    ctx2d.fillRect(0, h - 6, Math.round(w * progress), 6);
  }

  function renderMiniCanvas() {
    const canvas = document.getElementById('miniCircularCanvas');
    if (!canvas) return;
    const ctx2d = canvas.getContext('2d');
    if (!ctx2d) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx2d.clearRect(0, 0, w, h);

    const innerR = Math.min(w, h) * 0.28;
    const maxLen = Math.min(w, h) * 0.19;
    drawCircularSpectrum(ctx2d, w, h, innerR, maxLen, { compact: true });
  }

  function drawActiveTargetsOnce() {
    if (isMainCanvasVisible()) renderMainCanvas();
    if (isSidebarCanvasVisible()) renderSidebarCanvas();
    if (isMiniCanvasVisible()) renderMiniCanvas();
    if (isPipActive()) renderPipCanvas();
  }

  function renderFrame(ts) {
    rafId = null;

    if (!lastFrameTs) lastFrameTs = ts;
    const dt = Math.min(0.05, Math.max(0, (ts - lastFrameTs) / 1000));
    lastFrameTs = ts;

    const playing = isPlayingNow();
    const fxApi = window.SonoraAudioFX;
    const fxState = fxApi && fxApi.getState ? fxApi.getState() : { fx: 'normal' };
    const rateMult = fxState.fx === 'nightcore' ? 1.2 : (fxState.fx === 'slowed' ? 0.86 : 1.0);

    if (playing) {
      const spinSpeed = isReducedMotion() ? 6 : 24 * rateMult;
      vinylAngle = (vinylAngle + dt * spinSpeed) % 360;
      wavePhase += dt * (isReducedMotion() ? 0.4 : 1.6);
    }

    // Atualiza ondas de choque do modo 2
    for (let i = shockwaves.length - 1; i >= 0; i--) {
      shockwaves[i].radius += dt * 0.55;
      shockwaves[i].alpha -= dt * 0.95;
      if (shockwaves[i].alpha <= 0.02 || shockwaves[i].radius > 1.05) {
        shockwaves.splice(i, 1);
      }
    }

    sampleSpectrum(ts);
    drawActiveTargetsOnce();

    // Atualiza MediaSession positionState a cada ~1s
    if (playing && ts - lastMediaPosUpdate > 1000) {
      lastMediaPosUpdate = ts;
      updateMediaSessionPosition();
    }

    if (shouldRunLoop()) {
      rafId = window.requestAnimationFrame(renderFrame);
    }
  }

  // =========================================================================
  // CARREGAMENTO CORS-SAFE DA CAPA PARA O CANVAS DO PIP
  // =========================================================================
  function getSafePipCoverSrc(track) {
    if (!track) return '';
    const rawUrl = track.cover || track.rawCover || '';
    if (!rawUrl) {
      return typeof window.generateVinylSvg === 'function'
        ? window.generateVinylSvg(track.title, track.artist)
        : '';
    }
    if (rawUrl.startsWith('data:') || rawUrl.startsWith('blob:') || rawUrl.startsWith('/')) {
      return rawUrl;
    }
    if (rawUrl.startsWith('http://127.0.0.1') || rawUrl.startsWith('http://localhost')) {
      return rawUrl;
    }
    const fxApi = window.SonoraAudioFX;
    if (fxApi && typeof fxApi.getProxiedAudioUrl === 'function') {
      return fxApi.getProxiedAudioUrl(rawUrl);
    }
    return `/api/proxy-media?url=${encodeURIComponent(rawUrl)}`;
  }

  function loadPipCoverImage(track) {
    if (!track) {
      pipCoverImg = null;
      pipCoverLoaded = false;
      pipCoverSrcKey = '';
      return;
    }

    const safeSrc = getSafePipCoverSrc(track);
    if (!safeSrc || safeSrc === pipCoverSrcKey) return;
    pipCoverSrcKey = safeSrc;
    pipCoverLoaded = false;

    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      pipCoverImg = img;
      pipCoverLoaded = true;
      if (isPipActive()) renderPipCanvas();
    };
    img.onerror = () => {
      // Fallback para SVG local em data URI (nunca contamina o canvas)
      const fallbackSvg = typeof window.generateVinylSvg === 'function'
        ? window.generateVinylSvg(track.title, track.artist)
        : '';
      if (fallbackSvg && fallbackSvg !== safeSrc) {
        const fbImg = new Image();
        fbImg.onload = () => {
          pipCoverImg = fbImg;
          pipCoverLoaded = true;
          if (isPipActive()) renderPipCanvas();
        };
        fbImg.src = fallbackSvg;
      } else {
        pipCoverImg = null;
        pipCoverLoaded = false;
      }
    };
    img.src = safeSrc;
  }

  // =========================================================================
  // PICTURE-IN-PICTURE (CANVAS.CAPTURESTREAM(60) + #PIPVIdeo)
  // =========================================================================
  async function togglePictureInPicture() {
    const pipCanvas = document.getElementById('pipCanvas');
    const pipVideo = document.getElementById('pipVideo');
    const pipBtn = document.getElementById('pipToggleBtn');

    if (!pipCanvas || !pipVideo) {
      toast('Elementos de Picture-in-Picture não encontrados');
      return;
    }

    if (!document.pictureInPictureEnabled || typeof pipVideo.requestPictureInPicture !== 'function') {
      toast('Picture-in-Picture não é suportado neste navegador');
      return;
    }

    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
        if (pipBtn) pipBtn.classList.remove('active');
        return;
      }

      loadPipCoverImage(getCurrentTrack());
      sampleSpectrum(performance.now());
      renderPipCanvas();

      if (!pipStream && typeof pipCanvas.captureStream === 'function') {
        pipStream = pipCanvas.captureStream(60);
      }
      if (!pipStream) {
        toast('captureStream indisponível para PiP');
        return;
      }

      if (pipVideo.srcObject !== pipStream) {
        pipVideo.srcObject = pipStream;
      }
      pipVideo.muted = true;
      await pipVideo.play().catch(() => {});
      await pipVideo.requestPictureInPicture();

      if (pipBtn) pipBtn.classList.add('active');
      ensureLoopRunning();
      toast('Player flutuante (PiP) ativado em 2º plano');
    } catch (err) {
      console.warn('Erro ao alternar PiP:', err);
      toast('Não foi possível abrir o Picture-in-Picture agora');
    }
  }

  function bindPipVideoEvents() {
    const pipVideo = document.getElementById('pipVideo');
    if (!pipVideo || pipVideo.__sonoraPipBound) return;
    pipVideo.__sonoraPipBound = true;

    pipVideo.addEventListener('enterpictureinpicture', () => {
      const pipBtn = document.getElementById('pipToggleBtn');
      if (pipBtn) pipBtn.classList.add('active');
      ensureLoopRunning();
    });

    pipVideo.addEventListener('leavepictureinpicture', () => {
      const pipBtn = document.getElementById('pipToggleBtn');
      if (pipBtn) pipBtn.classList.remove('active');
      if (!shouldRunLoop()) stopLoop();
    });
  }

  // =========================================================================
  // NAVIGATOR.MEDIASESSION (CONTROLES DO WINDOWS / TECLADO / PIP)
  // =========================================================================
  function bindMediaSessionHandlers() {
    if (mediaSessionBound || !('mediaSession' in navigator)) return;
    mediaSessionBound = true;

    const safeAction = (action, handler) => {
      try {
        navigator.mediaSession.setActionHandler(action, handler);
      } catch {}
    };

    safeAction('play', () => {
      if (!isPlayingNow()) {
        if (typeof window.togglePlay === 'function') window.togglePlay();
        else if (typeof UnifiedPlayer !== 'undefined') UnifiedPlayer.resume();
      }
    });

    safeAction('pause', () => {
      if (isPlayingNow()) {
        if (typeof window.togglePlay === 'function') window.togglePlay();
        else if (typeof UnifiedPlayer !== 'undefined') UnifiedPlayer.pause();
      }
    });

    safeAction('previoustrack', () => {
      if (typeof window.playPrevious === 'function') window.playPrevious();
    });

    safeAction('nexttrack', () => {
      if (typeof window.playNext === 'function') window.playNext();
    });

    safeAction('seekto', (details) => {
      if (details && typeof details.seekTime === 'number' && typeof UnifiedPlayer !== 'undefined') {
        UnifiedPlayer.seek(Math.max(0, details.seekTime));
        updateMediaSessionPosition();
      }
    });

    safeAction('seekbackward', (details) => {
      if (typeof UnifiedPlayer !== 'undefined') {
        const offset = (details && details.seekOffset) || 10;
        const curr = UnifiedPlayer.getCurrentTime ? UnifiedPlayer.getCurrentTime() : 0;
        UnifiedPlayer.seek(Math.max(0, curr - offset));
        updateMediaSessionPosition();
      }
    });

    safeAction('seekforward', (details) => {
      if (typeof UnifiedPlayer !== 'undefined') {
        const offset = (details && details.seekOffset) || 10;
        const curr = UnifiedPlayer.getCurrentTime ? UnifiedPlayer.getCurrentTime() : 0;
        const dur = UnifiedPlayer.getDuration ? UnifiedPlayer.getDuration() : curr + offset;
        UnifiedPlayer.seek(Math.min(dur || curr + offset, curr + offset));
        updateMediaSessionPosition();
      }
    });
  }

  function updateMediaSessionMetadata(track) {
    if (!('mediaSession' in navigator) || typeof window.MediaMetadata !== 'function' || !track) return;
    bindMediaSessionHandlers();

    const safeCover = typeof window.sanitizeCoverUrl === 'function'
      ? window.sanitizeCoverUrl(track.cover, track.title, track.artist)
      : (track.cover || '');

    const artwork = [];
    if (safeCover && (safeCover.startsWith('https://') || safeCover.startsWith('http://') || safeCover.startsWith('data:'))) {
      artwork.push({ src: safeCover, sizes: '600x600', type: safeCover.startsWith('data:') ? 'image/svg+xml' : 'image/jpeg' });
    }

    try {
      navigator.mediaSession.metadata = new window.MediaMetadata({
        title: track.title || 'Sonora Player',
        artist: track.artist || 'Desconhecido',
        album: track.album || 'Sonora Player',
        artwork
      });
    } catch {}
  }

  function updateMediaSessionPlaybackState(playing) {
    if (!('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.playbackState = playing ? 'playing' : 'paused';
    } catch {}
  }

  function updateMediaSessionPosition() {
    if (!('mediaSession' in navigator) || typeof navigator.mediaSession.setPositionState !== 'function') return;
    if (typeof UnifiedPlayer === 'undefined') return;
    try {
      const duration = Number(UnifiedPlayer.getDuration ? UnifiedPlayer.getDuration() : 0);
      const position = Number(UnifiedPlayer.getCurrentTime ? UnifiedPlayer.getCurrentTime() : 0);
      const fxApi = window.SonoraAudioFX;
      const fxSt = fxApi && fxApi.getState ? fxApi.getState() : { fx: 'normal' };
      const playbackRate = fxSt.fx === 'nightcore' ? 1.2 : (fxSt.fx === 'slowed' ? 0.86 : 1.0);

      if (Number.isFinite(duration) && duration > 0 && Number.isFinite(position) && position >= 0) {
        navigator.mediaSession.setPositionState({
          duration,
          playbackRate,
          position: Math.min(duration, position)
        });
      }
    } catch {}
  }

  // =========================================================================
  // SINCRONIZACAO DA VIEW CIRCULAR E PAINEL DIREITO
  // =========================================================================
  function syncCircularAndSidebarUI(track) {
    if (!track) return;

    const safeUrl = typeof window.sanitizeCoverUrl === 'function'
      ? window.sanitizeCoverUrl(track.cover, track.title, track.artist)
      : (track.cover || '');

    const setImg = (id) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.dataset.raw = track.rawCover || '';
      el.dataset.title = track.title || '';
      el.dataset.artist = track.artist || '';
      if (el.src !== safeUrl) el.src = safeUrl;
    };

    const setText = (id, text) => {
      const el = document.getElementById(id);
      if (el) el.textContent = text;
    };

    setText('circularTrackTitle', track.title || 'Selecione uma música');
    setText('circularTrackArtist', track.artist || 'Sonora Player');
    setImg('mainCircularCover');

    setText('sidebarTrackTitle', track.title || 'Nenhuma faixa');
    setText('sidebarTrackArtist', track.artist || 'Sonora Player');
    setImg('sidebarCircularCover');

    // Atualiza botao curtir do painel direito
    const st = getStateObj();
    const sideLike = document.getElementById('sidebarLikeBtn');
    if (sideLike && st && Array.isArray(st.likedTracks)) {
      const liked = st.likedTracks.some(t => t.id === track.id || t.title === track.title);
      sideLike.classList.toggle('liked', liked);
    }

    // Atualiza "A Seguir na Fila"
    const nextQueueEl = document.getElementById('sidebarNextQueueItem');
    if (nextQueueEl && st && Array.isArray(st.activeQueue)) {
      const nextTrack = st.activeQueue[st.currentIndex + 1];
      if (nextTrack) {
        nextQueueEl.textContent = `${nextTrack.title} — ${nextTrack.artist}`;
      } else {
        nextQueueEl.textContent = 'Fim da fila atual';
      }
    }
  }

  function onTrackChange(track) {
    if (!track) return;
    const key = track.id || `${track.title}_${track.artist}`;
    lastSyncedTrackKey = key;

    syncCircularAndSidebarUI(track);
    loadPipCoverImage(track);
    updateMediaSessionMetadata(track);
    updateMediaSessionPlaybackState(isPlayingNow());
    updateMediaSessionPosition();
    ensureLoopRunning();
  }

  function onPlayStateChange(playing) {
    updateMediaSessionPlaybackState(Boolean(playing));
    if (playing) {
      ensureLoopRunning();
    }
  }

  function onViewChange() {
    ensureLoopRunning();
    drawActiveTargetsOnce();
  }

  // =========================================================================
  // MINI-PLAYER & PIP MULTI-DENSIDADE ADAPTATIVO (3 DENSIDADES)
  // =========================================================================
  function ensureMiniDensityStyles() {
    if (document.getElementById('sonoraMiniDensityStyles')) return;
    const style = document.createElement('style');
    style.id = 'sonoraMiniDensityStyles';
    style.textContent = `
      #miniPlayer {
        transition: width 180ms ease, height 180ms ease;
      }
      #miniPlayer .mini-density-btn {
        position: absolute;
        top: 8px;
        left: 8px;
        z-index: 4;
        background: rgba(13, 14, 18, 0.78);
        border: 1px solid var(--sonora-border-hover, rgba(255,255,255,0.15));
        border-radius: 999px;
        padding: 3px 8px;
        font-size: 10px;
        font-weight: 700;
        color: var(--sonora-text, #f4f5f7);
        cursor: pointer;
        line-height: 1.4;
      }
      #miniPlayer .mini-density-btn:hover {
        border-color: var(--sonora-accent, #e59a3c);
        color: var(--sonora-accent, #e59a3c);
      }
      #miniCircularCanvas {
        position: absolute;
        inset: 0;
        width: 100%;
        height: 100%;
        pointer-events: none;
        z-index: 2;
        display: none;
      }
      #miniPlayer .mini-progress {
        position: absolute;
        left: 0;
        right: 0;
        bottom: 0;
        height: 3px;
        margin: 0;
        border-radius: 0;
        background: rgba(255,255,255,0.12);
        z-index: 5;
      }
      #miniPlayer .mini-progress-fill {
        background: var(--sonora-accent, #e59a3c);
      }

      /* Densidade 1: Barra fina compacta (<=132px altura) */
      #miniPlayer.mini-density-compact {
        width: 360px;
        min-height: 76px;
        max-height: 120px;
        flex-direction: row;
        align-items: center;
        padding: 10px 12px 13px;
        gap: 10px;
      }
      #miniPlayer.mini-density-compact .mini-cover-wrap {
        position: static;
        width: 48px;
        height: 48px;
        border-radius: 6px;
        flex-shrink: 0;
      }
      #miniPlayer.mini-density-compact .mini-close-btn {
        top: 6px;
        right: 6px;
        width: 22px;
        height: 22px;
        font-size: 13px;
        line-height: 20px;
        z-index: 6;
      }
      #miniPlayer.mini-density-compact .mini-density-btn {
        top: 6px;
        left: auto;
        right: 32px;
      }
      #miniPlayer.mini-density-compact .mini-body {
        flex: 1;
        min-width: 0;
        padding: 14px 0 0;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }
      #miniPlayer.mini-density-compact .mini-text-stack {
        min-width: 0;
        flex: 1;
      }
      #miniPlayer.mini-density-compact .mini-controls {
        margin-top: 0;
        gap: 4px;
        flex-shrink: 0;
      }
      #miniPlayer.mini-density-compact .mini-play-btn {
        width: 30px;
        height: 30px;
      }

      /* Densidade 2: Card medio (133-220px) */
      #miniPlayer.mini-density-medium {
        width: 280px;
      }
      #miniPlayer.mini-density-medium .mini-cover-wrap {
        height: 140px;
      }
      #miniPlayer.mini-density-medium #miniCircularCanvas {
        display: block;
        opacity: 0.72;
      }
      #miniPlayer.mini-density-medium .mini-body {
        padding: 10px 14px 14px;
      }

      /* Densidade 3: Square Art (>=221px) com vinil e controles no hover */
      #miniPlayer.mini-density-expanded {
        width: 280px;
      }
      #miniPlayer.mini-density-expanded .mini-cover-wrap {
        height: 236px;
        display: flex;
        align-items: center;
        justify-content: center;
        background: radial-gradient(circle at center, rgba(229,154,60,0.16) 0%, #101217 75%);
      }
      #miniPlayer.mini-density-expanded .mini-cover-wrap img {
        width: 132px;
        height: 132px;
        border-radius: 50%;
        box-shadow: 0 8px 24px rgba(0,0,0,0.75);
        z-index: 3;
      }
      #miniPlayer.mini-density-expanded #miniCircularCanvas {
        display: block;
      }
      #miniPlayer.mini-density-expanded .mini-body {
        padding: 10px 14px 14px;
      }
      #miniPlayer.mini-density-expanded .mini-controls {
        opacity: 0.28;
        transition: opacity 160ms ease;
      }
      #miniPlayer.mini-density-expanded:hover .mini-controls,
      #miniPlayer.mini-density-expanded:focus-within .mini-controls {
        opacity: 1;
      }
    `;
    document.head.insertBefore(style, document.head.firstChild);
  }

  function getNextDensity(cur) {
    const idx = DENSITIES.indexOf(cur);
    return DENSITIES[(idx + 1) % DENSITIES.length];
  }

  function setMiniPlayerDensity(density, opts = {}) {
    const next = (!density || density === 'next')
      ? getNextDensity(miniDensity)
      : (DENSITIES.includes(density) ? density : 'medium');
    miniDensity = next;
    saveVal('sonora_mini_density', next);

    const mp = document.getElementById('miniPlayer');
    if (mp) {
      DENSITIES.forEach((d) => mp.classList.remove(`mini-density-${d}`));
      mp.classList.add(`mini-density-${next}`);
      mp.dataset.density = next;
    }

    const btn = document.getElementById('miniDensityBtn');
    const labels = { compact: 'Compacto', medium: 'Médio', expanded: 'Expandido' };
    if (btn) {
      btn.textContent = labels[next];
      btn.setAttribute('aria-label', `Densidade do mini-player: ${labels[next]}. Clique para alternar.`);
    }

    ensureLoopRunning();
    drawActiveTargetsOnce();

    if (!opts.silent) {
      toast(`Mini-player: modo ${labels[next]}`);
    }
  }

  function setPipDensity(density, opts = {}) {
    const next = (!density || density === 'next')
      ? getNextDensity(pipDensity)
      : (DENSITIES.includes(density) ? density : 'expanded');
    pipDensity = next;
    saveVal('sonora_pip_density', next);

    const labels = { compact: 'Compacto', medium: 'Médio', expanded: 'Expandido' };
    const btn = document.getElementById('pipDensityBtn');
    if (btn) {
      btn.textContent = `PiP: ${labels[next]}`;
    }

    if (isPipActive()) {
      renderPipCanvas();
    }
    if (!opts.silent) {
      toast(`Densidade PiP: ${labels[next]}`);
    }
  }

  function setupMiniPlayerEnhancements() {
    ensureMiniDensityStyles();
    const mp = document.getElementById('miniPlayer');
    if (!mp) return;

    const coverWrap = mp.querySelector('.mini-cover-wrap');
    const body = mp.querySelector('.mini-body');

    if (coverWrap && !document.getElementById('miniCircularCanvas')) {
      const c = document.createElement('canvas');
      c.id = 'miniCircularCanvas';
      c.width = 240;
      c.height = 240;
      coverWrap.appendChild(c);
    }

    // Agrupa titulo e artista para layout horizontal no modo compacto
    if (body && !body.querySelector('.mini-text-stack')) {
      const titleEl = document.getElementById('miniTitle');
      const artistEl = document.getElementById('miniArtist');
      if (titleEl && artistEl && titleEl.parentElement === body) {
        const stack = document.createElement('div');
        stack.className = 'mini-text-stack';
        body.insertBefore(stack, titleEl);
        stack.appendChild(titleEl);
        stack.appendChild(artistEl);
      }
    }

    if (!document.getElementById('miniDensityBtn')) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.id = 'miniDensityBtn';
      btn.className = 'mini-density-btn';
      btn.title = 'Alternar densidade (Compacto / Médio / Expandido)';
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        setMiniPlayerDensity('next');
      });
      if (coverWrap) coverWrap.appendChild(btn);
      else mp.prepend(btn);
    }

    // Injeta botao de densidade PiP discreto na view circular se ainda nao existir
    const visBar = document.getElementById('visModeBtn2')?.parentElement;
    if (visBar && !document.getElementById('pipDensityBtn')) {
      const pipBtn = document.createElement('button');
      pipBtn.type = 'button';
      pipBtn.id = 'pipDensityBtn';
      pipBtn.className = 'filter-chip';
      pipBtn.title = 'Alternar layout do Picture-in-Picture (Compacto / Médio / Expandido)';
      pipBtn.addEventListener('click', () => setPipDensity('next'));
      visBar.appendChild(pipBtn);
    }

    setMiniPlayerDensity(miniDensity, { silent: true });
    setPipDensity(pipDensity, { silent: true });
  }

  function observeDomChanges() {
    if (typeof MutationObserver !== 'function') return;

    const viewCircular = document.getElementById('viewCircular');
    const sidebar = document.getElementById('npRightSidebar');
    const miniPlayer = document.getElementById('miniPlayer');
    const npTitle = document.getElementById('nowPlayingTitle');

    const observer = new MutationObserver(() => {
      const track = getCurrentTrack();
      if (track) {
        const key = track.id || `${track.title}_${track.artist}`;
        if (key !== lastSyncedTrackKey) {
          onTrackChange(track);
        }
      }
      if (shouldRunLoop()) {
        ensureLoopRunning();
      } else if (!isPlayingNow() && !hasActiveEnergy()) {
        stopLoop();
      }
    });

    if (viewCircular) observer.observe(viewCircular, { attributes: true, attributeFilter: ['class'] });
    if (sidebar) observer.observe(sidebar, { attributes: true, attributeFilter: ['class'] });
    if (miniPlayer) observer.observe(miniPlayer, { attributes: true, attributeFilter: ['class'] });
    if (npTitle) observer.observe(npTitle, { childList: true, characterData: true, subtree: true });
  }

  function initVisualizerModule() {
    updateModeButtonsUI();
    setupMiniPlayerEnhancements();
    bindPipVideoEvents();
    bindMediaSessionHandlers();
    observeDomChanges();

    document.addEventListener('visibilitychange', () => {
      if (document.hidden && !isPipActive()) {
        stopLoop();
      } else {
        ensureLoopRunning();
      }
    });

    const audioEl = document.getElementById('audioEngine');
    if (audioEl) {
      audioEl.addEventListener('play', () => onPlayStateChange(true));
      audioEl.addEventListener('pause', () => onPlayStateChange(false));
      audioEl.addEventListener('ended', () => onPlayStateChange(false));
    }

    const initialTrack = getCurrentTrack();
    if (initialTrack) {
      onTrackChange(initialTrack);
    }

    ensureLoopRunning();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initVisualizerModule);
  } else {
    initVisualizerModule();
  }

  // Exportacoes globais esperadas pelo HTML e por outros modulos
  window.setVisualizerMode = setVisualizerMode;
  window.togglePictureInPicture = togglePictureInPicture;
  window.setMiniPlayerDensity = setMiniPlayerDensity;
  window.setPipDensity = setPipDensity;

  window.SonoraVisualizer = {
    setVisualizerMode,
    togglePictureInPicture,
    setMiniPlayerDensity,
    setPipDensity,
    getMiniPlayerDensity: () => miniDensity,
    getPipDensity: () => pipDensity,
    onTrackChange,
    onPlayStateChange,
    onViewChange,
    syncCircularAndSidebarUI,
    updateMediaSessionMetadata,
    updateMediaSessionPlaybackState,
    updateMediaSessionPosition,
    isRunning: () => rafId !== null,
    getMode: () => visMode
  };
})();
