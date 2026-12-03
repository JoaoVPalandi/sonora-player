/**
 * Sonora ↔ Obsidian Bridge
 * Integração única (fonte de verdade) do Sonora Player com o Obsidian via:
 * 1. Geração de notas Markdown de músicas/artistas (YAML seguro)
 * 2. Exportação do histórico em formato Markdown
 * 3. URI Handler (obsidian://) para abrir/anexar notas direto do player
 * 4. Log automático opcional de músicas tocadas
 */

const ObsidianBridge = (() => {
  // Cofre padrão configurável pelo usuário
  const DEFAULT_VAULT = 'Sonora';
  const STORAGE_KEY = 'sonora_obsidian_config';

  function getConfig() {
    try {
      return JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
    } catch {
      return {};
    }
  }

  function saveConfig(cfg) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
    } catch (err) {
      console.warn('ObsidianBridge: falha ao salvar configuração:', err);
    }
  }

  function sanitizeYamlString(value) {
    return String(value || '')
      .replace(/[\r\n]+/g, ' ')
      .replace(/\\/g, '\\\\')
      .replace(/"/g, '\\"')
      .trim();
  }

  function sanitizeTableCell(value) {
    return String(value || '')
      .replace(/[\r\n]+/g, ' ')
      .replace(/\|/g, '\\|')
      .trim();
  }

  function sanitizeFileName(name) {
    return String(name || 'Sem título')
      .replace(/[\\/:*?"<>|]/g, '-')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 120);
  }

  function slugifyTag(value) {
    return String(value || 'desconhecido')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'desconhecido';
  }

  /**
   * Gera URI do Obsidian para abrir/criar uma nota usando o protocolo obsidian://
   */
  function buildObsidianUri(action, params) {
    const base = 'obsidian://' + action;
    const query = Object.entries(params)
      .map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v))
      .join('&');
    return base + '?' + query;
  }

  function launchObsidianUri(uri) {
    const a = document.createElement('a');
    a.href = uri;
    a.rel = 'noopener';
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  }

  /**
   * Gera o conteúdo Markdown de uma nota de música
   */
  function generateTrackNote(track) {
    const safeTrack = track || {};
    const title = String(safeTrack.title || 'Sem título');
    const artist = String(safeTrack.artist || 'Desconhecido');
    const source = String(safeTrack.source || 'youtube');
    const now = new Date();
    const dateStr = now.toISOString().split('T')[0];
    const timeStr = now.toTimeString().slice(0, 5);
    const tags = ['musica', 'sonora', slugifyTag(artist)];

    return `---
title: "${sanitizeYamlString(title)}"
artist: "${sanitizeYamlString(artist)}"
source: "${sanitizeYamlString(source)}"
date_added: ${dateStr}
tags: [${tags.map(t => '"' + t + '"').join(', ')}]
---

# 🎵 ${title}

**Artista:** ${artist}  
**Fonte:** ${source}  
**Adicionado em:** ${dateStr} às ${timeStr}

## 📝 Minhas anotações

> *(Escreva aqui suas impressões sobre essa música)*

## 🔗 Links relacionados

- [[${sanitizeFileName(artist)}]] — Página do artista
- [[Histórico Musical ${dateStr}]] — Log do dia
- [[Sonora - Músicas & Playlists]] — Catálogo Sonora

## 📊 Dados

| Campo | Valor |
|-------|-------|
| Título | ${sanitizeTableCell(title)} |
| Artista | ${sanitizeTableCell(artist)} |
| Motor | ${sanitizeTableCell(source)} |
| Curtida | ${safeTrack.liked ? 'Sim' : 'Não'} |

---
*Nota gerada pelo Sonora Player (http://127.0.0.1:52419)*
`;
  }

  /**
   * Gera o conteúdo Markdown do log diário
   */
  function generateDailyLog(tracks) {
    const list = Array.isArray(tracks) ? tracks : [];
    const now = new Date();
    const dateStr = now.toISOString().split('T')[0];
    const dayName = now.toLocaleDateString('pt-BR', {
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric'
    });

    const lines = list.map((t, i) => {
      const title = sanitizeFileName(t && t.title ? t.title : 'Sem título');
      const artist = String(t && t.artist ? t.artist : 'Desconhecido');
      const source = String(t && t.source ? t.source : 'youtube');
      return `${i + 1}. **[[${title}]]** — ${artist} _(${source})_`;
    }).join('\n');

    const uniqueArtists = new Set(list.map(t => (t && t.artist) || 'Desconhecido')).size;

    return `---
date: ${dateStr}
tags: ["historico-musical", "sonora", "diario"]
---

# 🎵 Histórico Musical — ${dayName}

## Músicas ouvidas hoje

${lines || '_(Nenhuma música registrada ainda)_'}

## 📈 Estatísticas

- Total de faixas: **${list.length}**
- Artistas únicos: **${uniqueArtists}**

---
*Gerado pelo Sonora Player em ${now.toLocaleString('pt-BR')}*
`;
  }

  /**
   * Abre uma nota no Obsidian via URI handler
   */
  function openNoteInObsidian(noteName, content, vault) {
    const cfg = getConfig();
    const targetVault = vault || cfg.vault || DEFAULT_VAULT;
    const uri = buildObsidianUri('new', {
      vault: targetVault,
      name: sanitizeFileName(noteName),
      content: content,
      append: 'false'
    });
    launchObsidianUri(uri);
    return uri;
  }

  /**
   * Adiciona uma entrada ao log diário no Obsidian
   */
  function appendToDailyLog(track, vault) {
    if (!track) return null;
    const cfg = getConfig();
    const targetVault = vault || cfg.vault || DEFAULT_VAULT;
    const dateStr = new Date().toISOString().split('T')[0];
    const noteName = `Histórico Musical ${dateStr}`;
    const line = `- **${track.title || 'Sem título'}** — ${track.artist || 'Desconhecido'}`;

    const uri = buildObsidianUri('new', {
      vault: targetVault,
      name: noteName,
      content: line,
      append: 'true'
    });

    launchObsidianUri(uri);
    return uri;
  }

  /**
   * Exporta o histórico completo como arquivo .md para download
   */
  function exportHistoryAsMarkdown(customTracks) {
    let history = Array.isArray(customTracks) ? customTracks : null;
    if (!history && typeof window !== 'undefined' && window.state && Array.isArray(window.state.history)) {
      history = window.state.history;
    }
    if (!history) {
      try {
        history = JSON.parse(localStorage.getItem('sonora_history') || '[]');
      } catch {
        history = [];
      }
    }

    const content = generateDailyLog(history);
    const blob = new Blob([content], { type: 'text/markdown; charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Sonora-Historico-${new Date().toISOString().split('T')[0]}.md`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    return content;
  }

  /**
   * Cria nota da música atual no Obsidian
   */
  function createTrackNote(track) {
    if (!track) return null;
    const content = generateTrackNote(track);
    const artist = track.artist || 'Desconhecido';
    const title = track.title || 'Sem título';
    const noteName = sanitizeFileName(`${artist} — ${title}`);
    return openNoteInObsidian(noteName, content);
  }

  function setVault(vaultName) {
    const cfg = getConfig();
    cfg.vault = String(vaultName || DEFAULT_VAULT).trim() || DEFAULT_VAULT;
    cfg.autoLog = cfg.autoLog !== undefined ? cfg.autoLog : false;
    saveConfig(cfg);
  }

  function getVault() {
    return getConfig().vault || DEFAULT_VAULT;
  }

  function setAutoLog(enabled) {
    const cfg = getConfig();
    cfg.autoLog = Boolean(enabled);
    saveConfig(cfg);
  }

  function isAutoLogEnabled() {
    return getConfig().autoLog === true;
  }

  const api = {
    createTrackNote,
    appendToDailyLog,
    exportHistoryAsMarkdown,
    generateTrackNote,
    generateDailyLog,
    openNoteInObsidian,
    setVault,
    getVault,
    setAutoLog,
    isAutoLogEnabled,
    getConfig
  };

  if (typeof window !== 'undefined') {
    window.ObsidianBridge = api;
  }

  return api;
})();
