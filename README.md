# Sonora Player

Reprodutor de música desktop para Windows com servidor HTTP local em C# (.NET Framework 4) e interface web modular (*Warm Studio Obsidian*).

## Recursos Principais

- **Reprodução Completa & Multi-Fonte:** suporte a faixas completas via YouTube, arquivos locais do PC (`MP3`/`WAV`/`FLAC`), downloads offline (`/downloads/`), Audius e prévias HD da Deezer/iTunes.
- **Visualizador Circular 360° & Picture-in-Picture:** disco giratório com 64 barras de frequência em tempo real (`AnalyserNode` + `Canvas 2D`), 3 modos visuais, janela flutuante PiP sempre no topo (`captureStream` + `MediaSession`) e mini-player com 3 densidades adaptativas.
- **Sonora Studio FX:** equalizador de 5 bandas (`60Hz`–`14kHz`), efeitos *Slowed + Reverb*, *Nightcore*, *Áudio 8D* (`StereoPannerNode`), crossfade configurável com curva visual e *Sleep Timer*.
- **Descoberta & Sonora DJ:** análise de DNA musical local, *Smart Shuffle*, rádio da faixa/artista, *Mix suave por BPM* na fila, artistas verificados e playlists curadas.
- **Contas Locais & Segurança:** cadastro/login com PBKDF2 (100.000 iterações + salt), validação de e-mail por formato, lista de domínios descartáveis e checagem DNS MX, sessões `HttpOnly`, upload de avatar com verificação de magic bytes e estado isolado por usuário em `data/users/<id>/state.json`.
- **Produtividade & Interface:** paleta de comandos (`Ctrl+K`), atalhos de teclado (`?`), fila reordenável por drag-and-drop com *Desfazer*, letras sincronizadas (inclusive em tela cheia `F`), *Sua Retrospectiva* e ponte opcional com o Obsidian (`obsidian-bridge.js`).

## Como Compilar e Executar

### Requisitos
- Windows com .NET Framework 4.x (`csc.exe`)
- Microsoft Edge (iniciado em modo `--app` pelo executável)

### Compilar (`Launcher.cs` → `Sonora.exe`)
```powershell
powershell -ExecutionPolicy Bypass -File .\build.ps1
```

### Executar
```powershell
.\Sonora.exe
```
O servidor local sobe em `http://127.0.0.1:52419/` (varredura automática até `52428` se ocupada) e abre a janela dedicada do aplicativo.

## Estrutura do Projeto

```text
sonora-player/
├── Launcher.cs                  # Servidor HTTP local, proxy CORS/Range, auth/MX e launcher Edge
├── build.ps1                    # Script de compilação C# para Sonora.exe
├── Sonora.exe                   # Executável desktop Windows
├── index.html                   # Estrutura da SPA e CSP
├── obsidian-bridge.js           # Integração opcional com notas Markdown / Obsidian
├── assets/                      # Logo e avatar padrão neutro (SVG)
├── config/
│   └── disposable_domains.txt   # Lista de domínios descartáveis bloqueados no cadastro
├── css/
│   ├── app.css                  # Estilos e layout Warm Studio Obsidian
│   └── animations.css           # Splash, transições e micro-interações
└── js/
    ├── app.js                   # Core do player, busca, fila e navegação
    ├── accounts.js              # Autenticação, perfil, avatar e validações
    ├── db-sync.js               # Sincronização de estado por usuário e downloads offline
    ├── audio-fx.js              # Equalizador, Studio FX, 8D, crossfade e BPM
    ├── visualizer.js            # Visualizador circular 360°, PiP, mini-player e MediaSession
    ├── ai-agent.js              # DNA musical, recomendações, Sonora DJ e Mix por BPM
    ├── artists.js               # Artistas verificados e playlists oficiais
    └── features.js              # Ctrl+K, atalhos, drag-and-drop, Retrospectiva e tela cheia
```
