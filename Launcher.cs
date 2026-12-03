using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Net;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

namespace Sonora
{
    static class Program
    {
        private const int DefaultPort = 52419;
        private static readonly ManualResetEvent _quitEvent = new ManualResetEvent(false);
        private static long _shutdownEpoch = 0;

        // Whitelist estrita de extensões estáticas permitidas
        private static readonly string[] AllowedExtensions = new[]
        {
            ".html", ".htm", ".css", ".js", ".json",
            ".png", ".jpg", ".jpeg", ".webp", ".svg", ".ico",
            ".mp3", ".m4a", ".wav", ".ogg", ".flac",
            ".woff", ".woff2", ".ttf"
        };

        // Domínios confiáveis para proxy de mídia e capas (elimina CORS Media Tainting no Web Audio API)
        private static readonly string[] TrustedMediaDomains = new[]
        {
            "itunes.apple.com",
            "mzstatic.com",
            "dzcdn.net",
            "audius.co",
            "ytimg.com",
            "deezer.com",
            "jamendo.com",
            "ggpht.com",
            "googleusercontent.com",
            "soundhelix.com"
        };

        private static readonly object _logLock = new object();
        private static readonly object _dbLock = new object();
        private static readonly object _usersLock = new object();
        private static readonly object _sessionsLock = new object();
        private static readonly object _rateLimitLock = new object();
        private static readonly object _dnsCacheLock = new object();
        private static readonly object _disposableLock = new object();

        private const int MaxJsonPayloadBytes = 5 * 1024 * 1024; // 5 MB [SEC-04]
        private const int MaxAuthJsonBytes = 64 * 1024; // 64 KB para payloads de auth
        private const int MaxAvatarBytes = 2 * 1024 * 1024; // 2 MB para avatares
        private const long MaxAudioDownloadBytes = 50L * 1024L * 1024L; // 50 MB [SEC-04]
        private const int Pbkdf2Iterations = 100000;
        private const int MaxLoginFailures = 5;
        private static readonly TimeSpan LoginWindow = TimeSpan.FromMinutes(5);
        private static readonly TimeSpan DnsCacheTtl = TimeSpan.FromHours(1);
        private static readonly TimeSpan SessionTtl = TimeSpan.FromDays(30);
        private const int DnsTimeoutMs = 5000;
        private static readonly DateTime UnixEpochUtc = new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc);

        private static void Log(string msg)
        {
            lock (_logLock)
            {
                try
                {
                    string logFile = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "sonora_debug.log");
                    File.AppendAllText(logFile, string.Format("[{0:HH:mm:ss.fff}] {1}\r\n", DateTime.UtcNow, msg));
                }
                catch { }
            }
        }

        private static void LaunchBrowser(string appUrl)
        {
            try
            {
                string edgePath = @"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe";
                if (!File.Exists(edgePath))
                {
                    edgePath = @"C:\Program Files\Microsoft\Edge\Application\msedge.exe";
                }

                ProcessStartInfo psi = new ProcessStartInfo();
                psi.UseShellExecute = true;

                if (File.Exists(edgePath))
                {
                    psi.FileName = edgePath;
                    psi.Arguments = string.Format(
                        "--app=\"{0}\" --window-size=1340,860 --autoplay-policy=no-user-gesture-required --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows",
                        appUrl
                    );
                }
                else
                {
                    psi.FileName = appUrl;
                }

                Log("Lançando navegador: " + psi.FileName + " " + psi.Arguments);
                Process.Start(psi);
            }
            catch (Exception ex)
            {
                Log("Erro ao lançar navegador: " + ex.Message);
            }
        }

        [STAThread]
        static void Main(string[] args)
        {
            bool noBrowser = false;
            if (args != null)
            {
                for (int i = 0; i < args.Length; i++)
                {
                    if (string.Equals(args[i], "--no-browser", StringComparison.OrdinalIgnoreCase))
                    {
                        noBrowser = true;
                    }
                }
            }

            // Habilita TLS 1.2 (3072) no .NET 4.0 para conexões HTTPS com YouTube, Deezer, iTunes e Audius
            try
            {
                ServicePointManager.SecurityProtocol = (SecurityProtocolType)3072 | (SecurityProtocolType)768 | SecurityProtocolType.Tls;
                ServicePointManager.DefaultConnectionLimit = 32;
            }
            catch { }

            bool createdNew;
            using (Mutex mutex = new Mutex(true, "SonoraMusicPlayerSingleInstanceMutex", out createdNew))
            {
                if (!createdNew)
                {
                    Log("Instância prévia ativa. Reabrindo janela do Sonora.");
                    LaunchBrowser(string.Format("http://127.0.0.1:{0}/", DefaultPort));
                    return;
                }

                try
                {
                    string baseDir = Path.GetFullPath(AppDomain.CurrentDomain.BaseDirectory);
                    string htmlPath = Path.Combine(baseDir, "index.html");

                    EnsureDirectories(baseDir);

                    if (!File.Exists(htmlPath))
                    {
                        MessageBox.Show("Arquivo index.html não foi encontrado na pasta:\n" + baseDir, "Sonora - Erro", MessageBoxButtons.OK, MessageBoxIcon.Error);
                        return;
                    }

                    HttpListener listener = null;
                    string appUrl = null;

                    for (int testPort = DefaultPort; testPort < DefaultPort + 10; testPort++)
                    {
                        try
                        {
                            var candUrl = string.Format("http://127.0.0.1:{0}/", testPort);
                            var candListener = new HttpListener();
                            candListener.Prefixes.Add(candUrl);
                            candListener.Start();
                            listener = candListener;
                            appUrl = candUrl;
                            break;
                        }
                        catch
                        {
                            if (listener != null)
                            {
                                try { listener.Close(); } catch { }
                                listener = null;
                            }
                        }
                    }

                    if (listener == null)
                    {
                        appUrl = new Uri(htmlPath).AbsoluteUri;
                    }
                    else
                    {
                        Thread serverThread = new Thread(() =>
                        {
                            while (listener != null && listener.IsListening)
                            {
                                try
                                {
                                    HttpListenerContext ctx = listener.GetContext();
                                    ThreadPool.QueueUserWorkItem(_ => HandleRequest(ctx, baseDir));
                                }
                                catch (HttpListenerException)
                                {
                                    break;
                                }
                                catch { }
                            }
                        });
                        serverThread.IsBackground = true;
                        serverThread.Start();
                    }

                    Log("Servidor ativo na URL: " + appUrl);

                    // Abre a janela do player em modo aplicativo com flags de áudio sem bloqueio e 60fps em background
                    if (!noBrowser)
                    {
                        LaunchBrowser(appUrl);
                    }

                    // Mantém o micro-servidor local ativo de forma contínua
                    _quitEvent.WaitOne();

                    if (listener != null)
                    {
                        try { listener.Stop(); } catch { }
                        try { listener.Close(); } catch { }
                    }
                    Log("Servidor finalizado.");
                }
                catch (Exception ex)
                {
                    Log("Exceção fatal no Main: " + ex.ToString());
                }
            }
        }

        private static string GetQueryParam(string rawQuery, string paramName)
        {
            if (string.IsNullOrEmpty(rawQuery)) return null;
            string q = rawQuery.TrimStart('?');
            string[] pairs = q.Split('&');
            for (int i = 0; i < pairs.Length; i++)
            {
                string pair = pairs[i];
                int idx = pair.IndexOf('=');
                if (idx > 0)
                {
                    string k = Uri.UnescapeDataString(pair.Substring(0, idx));
                    if (k.Equals(paramName, StringComparison.OrdinalIgnoreCase))
                    {
                        string v = pair.Substring(idx + 1).Replace("+", "%20");
                        return Uri.UnescapeDataString(v);
                    }
                }
            }
            return null;
        }

        private static bool IsTrustedDomain(string host)
        {
            if (string.IsNullOrEmpty(host)) return false;
            host = host.ToLowerInvariant();
            for (int i = 0; i < TrustedMediaDomains.Length; i++)
            {
                string domain = TrustedMediaDomains[i];
                if (host.Equals(domain, StringComparison.OrdinalIgnoreCase) ||
                    host.EndsWith("." + domain, StringComparison.OrdinalIgnoreCase))
                {
                    return true;
                }
            }
            return false;
        }

        private static void EnsureDirectories(string baseDir)
        {
            try
            {
                string dataDir = Path.Combine(baseDir, "data");
                string usersDir = Path.Combine(dataDir, "users");
                string avatarsDir = Path.Combine(dataDir, "avatars");
                string downloadsDir = Path.Combine(baseDir, "downloads");
                if (!Directory.Exists(dataDir)) Directory.CreateDirectory(dataDir);
                if (!Directory.Exists(usersDir)) Directory.CreateDirectory(usersDir);
                if (!Directory.Exists(avatarsDir)) Directory.CreateDirectory(avatarsDir);
                if (!Directory.Exists(downloadsDir)) Directory.CreateDirectory(downloadsDir);
            }
            catch (Exception ex)
            {
                Log("Erro ao criar pastas data/downloads: " + ex.Message);
            }
        }

        private static bool IsLocalOriginValue(string originOrReferer)
        {
            if (string.IsNullOrEmpty(originOrReferer)) return false;
            Uri u;
            if (!Uri.TryCreate(originOrReferer.Trim(), UriKind.Absolute, out u)) return false;
            if (!string.Equals(u.Scheme, Uri.UriSchemeHttp, StringComparison.OrdinalIgnoreCase)) return false;
            return string.Equals(u.Host, "127.0.0.1", StringComparison.OrdinalIgnoreCase) ||
                   string.Equals(u.Host, "localhost", StringComparison.OrdinalIgnoreCase);
        }

        // [SEC-02] Validação de Origin e Localhost para rotas sensíveis e de mutação
        private static bool IsLocalAuthorizedRequest(HttpListenerRequest req)
        {
            if (req == null) return false;
            bool isLocal = req.IsLocal;
            if (!isLocal && req.RemoteEndPoint != null && req.RemoteEndPoint.Address != null)
            {
                isLocal = IPAddress.IsLoopback(req.RemoteEndPoint.Address);
            }
            if (!isLocal) return false;

            string secFetchSite = req.Headers["Sec-Fetch-Site"];
            if (!string.IsNullOrEmpty(secFetchSite) &&
                string.Equals(secFetchSite.Trim(), "cross-site", StringComparison.OrdinalIgnoreCase))
            {
                return false;
            }

            string method = (req.HttpMethod ?? "GET").ToUpperInvariant();
            bool isMutation = (method == "POST" || method == "PUT" || method == "PATCH" || method == "DELETE");

            string origin = req.Headers["Origin"];
            if (!string.IsNullOrEmpty(origin))
            {
                if (!IsLocalOriginValue(origin))
                {
                    return false;
                }
            }
            else if (isMutation)
            {
                // Mutações exigem Origin local explícito contra CSRF
                return false;
            }
            else
            {
                string referer = req.Headers["Referer"];
                if (!string.IsNullOrEmpty(referer) && !IsLocalOriginValue(referer))
                {
                    return false;
                }
            }

            return true;
        }

        private static string EscapeJsonString(string s)
        {
            if (string.IsNullOrEmpty(s)) return "";
            StringBuilder sb = new StringBuilder(s.Length + 8);
            for (int i = 0; i < s.Length; i++)
            {
                char c = s[i];
                switch (c)
                {
                    case '\\': sb.Append("\\\\"); break;
                    case '"': sb.Append("\\\""); break;
                    case '\r': sb.Append("\\r"); break;
                    case '\n': sb.Append("\\n"); break;
                    case '\t': sb.Append("\\t"); break;
                    case '\b': sb.Append("\\b"); break;
                    case '\f': sb.Append("\\f"); break;
                    default:
                        if (c < 0x20)
                            sb.AppendFormat("\\u{0:x4}", (int)c);
                        else
                            sb.Append(c);
                        break;
                }
            }
            return sb.ToString();
        }

        private static void AddCorsHeaders(HttpListenerResponse res)
        {
            res.Headers["Access-Control-Allow-Origin"] = "*";
            res.Headers["Access-Control-Allow-Methods"] = "GET, HEAD, POST, PATCH, DELETE, OPTIONS";
            res.Headers["Access-Control-Allow-Headers"] = "Range, Content-Type, Accept, Origin";
            res.Headers["Access-Control-Expose-Headers"] = "Content-Length, Content-Range, Accept-Ranges, Content-Type, Content-Disposition";
        }

        private static void AddAuthSecurityHeaders(HttpListenerContext ctx)
        {
            string origin = ctx.Request.Headers["Origin"];
            if (!string.IsNullOrEmpty(origin) && IsLocalOriginValue(origin))
            {
                ctx.Response.Headers["Access-Control-Allow-Origin"] = origin.Trim();
                ctx.Response.Headers["Access-Control-Allow-Credentials"] = "true";
                ctx.Response.Headers["Vary"] = "Origin";
            }
            ctx.Response.Headers["Access-Control-Allow-Methods"] = "GET, HEAD, POST, PATCH, DELETE, OPTIONS";
            ctx.Response.Headers["Access-Control-Allow-Headers"] = "Content-Type, Accept, Origin";
            ctx.Response.Headers["Cache-Control"] = "no-store";
            ctx.Response.Headers["Pragma"] = "no-cache";
            ctx.Response.Headers["X-Content-Type-Options"] = "nosniff";
        }

        private static void WriteJsonResponse(HttpListenerContext ctx, int statusCode, string json)
        {
            ctx.Response.StatusCode = statusCode;
            AddCorsHeaders(ctx.Response);
            ctx.Response.ContentType = "application/json; charset=utf-8";
            byte[] bytes = Encoding.UTF8.GetBytes(json);
            ctx.Response.ContentLength64 = bytes.Length;
            if (ctx.Request.HttpMethod != "HEAD")
            {
                ctx.Response.OutputStream.Write(bytes, 0, bytes.Length);
            }
            ctx.Response.Close();
        }

        private static void WriteAuthJsonResponse(HttpListenerContext ctx, int statusCode, string json)
        {
            ctx.Response.StatusCode = statusCode;
            AddAuthSecurityHeaders(ctx);
            ctx.Response.ContentType = "application/json; charset=utf-8";
            byte[] bytes = Encoding.UTF8.GetBytes(json);
            ctx.Response.ContentLength64 = bytes.Length;
            if (ctx.Request.HttpMethod != "HEAD")
            {
                ctx.Response.OutputStream.Write(bytes, 0, bytes.Length);
            }
            ctx.Response.Close();
        }

        private static void HandleYoutubeSearch(HttpListenerContext ctx)
        {
            string q = GetQueryParam(ctx.Request.Url.Query, "q");
            if (string.IsNullOrEmpty(q))
            {
                WriteJsonResponse(ctx, 400, "{\"videoIds\":[],\"error\":\"Missing query parameter q\"}");
                return;
            }

            try
            {
                string searchUrl = "https://www.youtube.com/results?search_query=" + Uri.EscapeDataString(q) + "&hl=pt&gl=BR";
                HttpWebRequest req = (HttpWebRequest)WebRequest.Create(searchUrl);
                req.Method = "GET";
                req.UserAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36";
                req.Headers.Add("Accept-Language", "pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7");
                req.Timeout = 10000;
                req.ReadWriteTimeout = 10000;

                string html = "";
                using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
                using (Stream stream = resp.GetResponseStream())
                using (StreamReader reader = new StreamReader(stream, Encoding.UTF8))
                {
                    html = reader.ReadToEnd();
                }

                MatchCollection matches = Regex.Matches(html, "\"videoId\"\\s*:\\s*\"([a-zA-Z0-9_-]{11})\"");
                List<string> uniqueIds = new List<string>();
                HashSet<string> seen = new HashSet<string>(StringComparer.Ordinal);

                foreach (Match m in matches)
                {
                    if (m.Success && m.Groups.Count > 1)
                    {
                        string vid = m.Groups[1].Value;
                        if (seen.Add(vid))
                        {
                            uniqueIds.Add(vid);
                            if (uniqueIds.Count >= 12) break;
                        }
                    }
                }

                StringBuilder sb = new StringBuilder();
                sb.Append("{\"videoIds\":[");
                for (int i = 0; i < uniqueIds.Count; i++)
                {
                    if (i > 0) sb.Append(",");
                    sb.Append("\"").Append(uniqueIds[i]).Append("\"");
                }
                sb.Append("]}");

                WriteJsonResponse(ctx, 200, sb.ToString());
            }
            catch (Exception ex)
            {
                Log("Erro em /api/yt-search: " + ex.Message);
                WriteJsonResponse(ctx, 200, "{\"videoIds\":[]}");
            }
        }

        private static void HandleDeezerProxy(HttpListenerContext ctx)
        {
            string q = GetQueryParam(ctx.Request.Url.Query, "q");
            string limit = GetQueryParam(ctx.Request.Url.Query, "limit") ?? "25";
            string endpoint = GetQueryParam(ctx.Request.Url.Query, "endpoint");

            string targetUrl;
            if (!string.IsNullOrEmpty(endpoint))
            {
                string cleanEndpoint = endpoint.TrimStart('/');
                // [SEC-03] Validação estrita de endpoint em /api/deezer (bloqueia SSRF / Path Traversal)
                if (!Regex.IsMatch(cleanEndpoint, "^[a-zA-Z0-9/_-]+$") || cleanEndpoint.Contains(".."))
                {
                    Log("Endpoint inválido bloqueado em /api/deezer: " + endpoint);
                    WriteJsonResponse(ctx, 400, "{\"data\":[],\"error\":\"Invalid endpoint\"}");
                    return;
                }
                targetUrl = "https://api.deezer.com/" + cleanEndpoint;
                if (!string.IsNullOrEmpty(q))
                {
                    targetUrl += (targetUrl.Contains("?") ? "&" : "?") + "q=" + Uri.EscapeDataString(q);
                }
            }
            else if (!string.IsNullOrEmpty(q))
            {
                targetUrl = "https://api.deezer.com/search?q=" + Uri.EscapeDataString(q) + "&limit=" + Uri.EscapeDataString(limit);
            }
            else
            {
                targetUrl = "https://api.deezer.com/chart/0/tracks?limit=25";
            }

            try
            {
                HttpWebRequest req = (HttpWebRequest)WebRequest.Create(targetUrl);
                req.Method = "GET";
                req.UserAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36";
                req.Accept = "application/json";
                req.Timeout = 10000;
                req.ReadWriteTimeout = 10000;

                using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
                using (Stream stream = resp.GetResponseStream())
                using (StreamReader reader = new StreamReader(stream, Encoding.UTF8))
                {
                    string json = reader.ReadToEnd();
                    WriteJsonResponse(ctx, 200, json);
                }
            }
            catch (Exception ex)
            {
                Log("Erro em /api/deezer: " + ex.Message);
                WriteJsonResponse(ctx, 200, "{\"data\":[]}");
            }
        }

        private static void HandleMediaProxy(HttpListenerContext ctx)
        {
            string mediaUrl = GetQueryParam(ctx.Request.Url.Query, "url");
            if (string.IsNullOrEmpty(mediaUrl))
            {
                ctx.Response.StatusCode = 400;
                AddCorsHeaders(ctx.Response);
                ctx.Response.Close();
                return;
            }

            Uri parsedUri;
            if (!Uri.TryCreate(mediaUrl, UriKind.Absolute, out parsedUri) ||
                (parsedUri.Scheme != Uri.UriSchemeHttp && parsedUri.Scheme != Uri.UriSchemeHttps) ||
                !IsTrustedDomain(parsedUri.Host))
            {
                Log("Domínio bloqueado ou URL inválida em /api/proxy-media: " + mediaUrl);
                ctx.Response.StatusCode = 403;
                AddCorsHeaders(ctx.Response);
                ctx.Response.Close();
                return;
            }

            try
            {
                HttpWebRequest req = (HttpWebRequest)WebRequest.Create(parsedUri);
                req.Method = ctx.Request.HttpMethod == "HEAD" ? "HEAD" : "GET";
                req.UserAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36";
                req.Timeout = 15000;
                req.ReadWriteTimeout = 15000;

                // Suporte a cabeçalho Range para seek instantâneo de áudio HTML5
                string rangeHeader = ctx.Request.Headers["Range"];
                if (!string.IsNullOrEmpty(rangeHeader))
                {
                    AddRangeToRequest(req, rangeHeader);
                }

                using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
                {
                    ctx.Response.StatusCode = (int)resp.StatusCode;
                    AddCorsHeaders(ctx.Response);
                    ctx.Response.ContentType = !string.IsNullOrEmpty(resp.ContentType) ? resp.ContentType : "application/octet-stream";

                    string contentRange = resp.Headers["Content-Range"];
                    if (!string.IsNullOrEmpty(contentRange))
                    {
                        ctx.Response.Headers["Content-Range"] = contentRange;
                    }

                    string acceptRanges = resp.Headers["Accept-Ranges"];
                    ctx.Response.Headers["Accept-Ranges"] = !string.IsNullOrEmpty(acceptRanges) ? acceptRanges : "bytes";

                    if (resp.ContentLength >= 0)
                    {
                        ctx.Response.ContentLength64 = resp.ContentLength;
                    }

                    if (ctx.Request.HttpMethod != "HEAD")
                    {
                        using (Stream respStream = resp.GetResponseStream())
                        {
                            if (respStream != null)
                            {
                                byte[] buffer = new byte[32768];
                                int bytesRead;
                                while ((bytesRead = respStream.Read(buffer, 0, buffer.Length)) > 0)
                                {
                                    ctx.Response.OutputStream.Write(buffer, 0, bytesRead);
                                }
                            }
                        }
                    }
                }
            }
            catch (WebException wex)
            {
                HttpWebResponse errResp = wex.Response as HttpWebResponse;
                if (errResp != null)
                {
                    try { ctx.Response.StatusCode = (int)errResp.StatusCode; } catch { }
                }
                else
                {
                    try { ctx.Response.StatusCode = 502; } catch { }
                }
                AddCorsHeaders(ctx.Response);
            }
            catch (Exception ex)
            {
                Log("Erro em /api/proxy-media: " + ex.Message);
                try
                {
                    ctx.Response.StatusCode = 500;
                    AddCorsHeaders(ctx.Response);
                }
                catch { }
            }
            finally
            {
                try { ctx.Response.Close(); } catch { }
            }
        }

        private static void AddRangeToRequest(HttpWebRequest req, string rangeHeader)
        {
            try
            {
                // Formato típico: bytes=0-1023 ou bytes=1024-
                if (!rangeHeader.StartsWith("bytes=", StringComparison.OrdinalIgnoreCase)) return;
                string spec = rangeHeader.Substring(6).Trim();
                string[] parts = spec.Split('-');
                if (parts.Length == 2)
                {
                    long start;
                    long end;
                    if (long.TryParse(parts[0], out start))
                    {
                        if (!string.IsNullOrEmpty(parts[1]) && long.TryParse(parts[1], out end))
                        {
                            req.AddRange(start, end);
                        }
                        else
                        {
                            req.AddRange(start);
                        }
                    }
                }
            }
            catch { }
        }

        private static void HandleDbState(HttpListenerContext ctx, string baseDir)
        {
            if (!IsLocalAuthorizedRequest(ctx.Request))
            {
                WriteAuthJsonResponse(ctx, 403, "{\"ok\":false,\"error\":\"Forbidden\"}");
                return;
            }

            EnsureDirectories(baseDir);
            string dataDir = Path.Combine(baseDir, "data");
            string dbFile = Path.Combine(dataDir, "sonora_db.json");

            UserRecord sessionUser = GetAuthenticatedUser(ctx.Request, baseDir);
            if (sessionUser != null)
            {
                if (!IsValidUserId(sessionUser.Id))
                {
                    WriteAuthJsonResponse(ctx, 403, "{\"ok\":false,\"error\":\"Forbidden\"}");
                    return;
                }
                string usersRoot = Path.Combine(dataDir, "users");
                string canonicalUsersRoot = Path.GetFullPath(usersRoot).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar) + Path.DirectorySeparatorChar;
                string userDir = Path.GetFullPath(Path.Combine(usersRoot, sessionUser.Id));
                if (!userDir.StartsWith(canonicalUsersRoot, StringComparison.OrdinalIgnoreCase))
                {
                    WriteAuthJsonResponse(ctx, 403, "{\"ok\":false,\"error\":\"Forbidden\"}");
                    return;
                }
                if (!Directory.Exists(userDir)) Directory.CreateDirectory(userDir);
                dbFile = Path.Combine(userDir, "state.json");
            }

            if (ctx.Request.HttpMethod == "GET" || ctx.Request.HttpMethod == "HEAD")
            {
                string json = "{}";
                lock (_dbLock)
                {
                    try
                    {
                        if (File.Exists(dbFile))
                        {
                            string raw = File.ReadAllText(dbFile, Encoding.UTF8);
                            if (!string.IsNullOrEmpty(raw) && raw.Trim().Length > 0)
                            {
                                json = raw;
                            }
                        }
                    }
                    catch (Exception ex)
                    {
                        Log("Erro ao ler state db (" + dbFile + "): " + ex.Message);
                    }
                }
                WriteAuthJsonResponse(ctx, 200, json);
                return;
            }

            if (ctx.Request.HttpMethod == "POST")
            {
                // [SEC-04] Limite de payload de 5 MB
                if (ctx.Request.ContentLength64 > MaxJsonPayloadBytes)
                {
                    WriteAuthJsonResponse(ctx, 413, "{\"ok\":false,\"error\":\"Payload exceeds 5MB limit\"}");
                    return;
                }

                string body = "";
                try
                {
                    using (MemoryStream ms = new MemoryStream())
                    {
                        byte[] buf = new byte[16384];
                        int read;
                        int total = 0;
                        while ((read = ctx.Request.InputStream.Read(buf, 0, buf.Length)) > 0)
                        {
                            total += read;
                            if (total > MaxJsonPayloadBytes)
                            {
                                WriteAuthJsonResponse(ctx, 413, "{\"ok\":false,\"error\":\"Payload exceeds 5MB limit\"}");
                                return;
                            }
                            ms.Write(buf, 0, read);
                        }
                        body = Encoding.UTF8.GetString(ms.ToArray()).Trim();
                    }
                }
                catch (Exception ex)
                {
                    Log("Erro ao ler body em POST /api/db/state: " + ex.Message);
                    WriteAuthJsonResponse(ctx, 400, "{\"ok\":false,\"error\":\"Failed to read request body\"}");
                    return;
                }

                if (string.IsNullOrEmpty(body) || body.Length < 2 || body[0] != '{' || body[body.Length - 1] != '}')
                {
                    WriteAuthJsonResponse(ctx, 400, "{\"ok\":false,\"error\":\"Invalid JSON object payload\"}");
                    return;
                }

                lock (_dbLock)
                {
                    string tmpFile = dbFile + "." + Guid.NewGuid().ToString("N") + ".tmp";
                    try
                    {
                        UTF8Encoding utf8NoBom = new UTF8Encoding(false);
                        byte[] payloadBytes = utf8NoBom.GetBytes(body);
                        using (FileStream fs = new FileStream(tmpFile, FileMode.Create, FileAccess.Write, FileShare.None, 8192, FileOptions.WriteThrough))
                        {
                            fs.Write(payloadBytes, 0, payloadBytes.Length);
                            fs.Flush(true);
                        }
                        File.Copy(tmpFile, dbFile, true);
                        try { File.Delete(tmpFile); } catch { }
                    }
                    catch (Exception ex)
                    {
                        try { if (File.Exists(tmpFile)) File.Delete(tmpFile); } catch { }
                        Log("Erro ao salvar state db (" + dbFile + "): " + ex.Message);
                        WriteAuthJsonResponse(ctx, 500, "{\"ok\":false,\"error\":\"Database write error\"}");
                        return;
                    }
                }

                WriteAuthJsonResponse(ctx, 200, string.Format("{{\"ok\":true,\"size\":{0},\"updatedAt\":\"{1}\"}}", body.Length, DateTime.UtcNow.ToString("o")));
                return;
            }

            WriteAuthJsonResponse(ctx, 405, "{\"ok\":false,\"error\":\"Method not allowed\"}");
        }

        private static string BuildDownloadsJsonAndSync(string baseDir)
        {
            EnsureDirectories(baseDir);
            string downloadsDir = Path.Combine(baseDir, "downloads");
            string dataDir = Path.Combine(baseDir, "data");
            string downloadsDbFile = Path.Combine(dataDir, "downloads_db.json");
            string metaIndexFile = Path.Combine(dataDir, "downloads_meta.tsv");

            Dictionary<string, string[]> metaByFile = new Dictionary<string, string[]>(StringComparer.OrdinalIgnoreCase);
            lock (_dbLock)
            {
                try
                {
                    if (File.Exists(metaIndexFile))
                    {
                        string[] lines = File.ReadAllLines(metaIndexFile, Encoding.UTF8);
                        for (int i = 0; i < lines.Length; i++)
                        {
                            string line = lines[i];
                            if (string.IsNullOrEmpty(line)) continue;
                            string[] cols = line.Split('\t');
                            if (cols.Length >= 4 && !string.IsNullOrEmpty(cols[0]))
                            {
                                metaByFile[cols[0]] = cols;
                            }
                        }
                    }
                }
                catch { }
            }

            DirectoryInfo di = new DirectoryInfo(downloadsDir);
            FileInfo[] files = di.Exists ? di.GetFiles() : new FileInfo[0];
            Array.Sort(files, delegate(FileInfo a, FileInfo b) { return b.LastWriteTimeUtc.CompareTo(a.LastWriteTimeUtc); });

            StringBuilder sb = new StringBuilder();
            sb.Append("{\"ok\":true,\"downloads\":[");
            int count = 0;

            for (int i = 0; i < files.Length; i++)
            {
                FileInfo fi = files[i];
                string ext = fi.Extension.ToLowerInvariant();
                if (ext != ".mp3" && ext != ".m4a" && ext != ".wav" && ext != ".ogg" && ext != ".flac")
                {
                    continue;
                }

                string fileName = fi.Name;
                string baseName = Path.GetFileNameWithoutExtension(fileName);
                string artist = "Sonora";
                string title = baseName;
                string trackId = "dl_" + Math.Abs(fileName.ToLowerInvariant().GetHashCode());
                string cover = "";

                int sepIdx = baseName.IndexOf(" - ", StringComparison.Ordinal);
                if (sepIdx > 0)
                {
                    artist = baseName.Substring(0, sepIdx).Trim();
                    title = baseName.Substring(sepIdx + 3).Trim();
                }

                string[] savedMeta;
                if (metaByFile.TryGetValue(fileName, out savedMeta))
                {
                    if (savedMeta.Length > 1 && !string.IsNullOrEmpty(savedMeta[1])) trackId = savedMeta[1];
                    if (savedMeta.Length > 2 && !string.IsNullOrEmpty(savedMeta[2])) title = savedMeta[2];
                    if (savedMeta.Length > 3 && !string.IsNullOrEmpty(savedMeta[3])) artist = savedMeta[3];
                    if (savedMeta.Length > 4 && !string.IsNullOrEmpty(savedMeta[4])) cover = savedMeta[4];
                }

                string localUrl = "/downloads/" + Uri.EscapeDataString(fileName);
                string isoDate = fi.LastWriteTimeUtc.ToString("o");

                if (count > 0) sb.Append(",");
                sb.Append("{");
                sb.AppendFormat("\"id\":\"{0}\",", EscapeJsonString(trackId));
                sb.AppendFormat("\"title\":\"{0}\",", EscapeJsonString(title));
                sb.AppendFormat("\"artist\":\"{0}\",", EscapeJsonString(artist));
                sb.AppendFormat("\"cover\":\"{0}\",", EscapeJsonString(cover));
                sb.AppendFormat("\"fileName\":\"{0}\",", EscapeJsonString(fileName));
                sb.AppendFormat("\"localUrl\":\"{0}\",", EscapeJsonString(localUrl));
                sb.AppendFormat("\"url\":\"{0}\",", EscapeJsonString(localUrl));
                sb.AppendFormat("\"size\":{0},", fi.Length);
                sb.AppendFormat("\"date\":\"{0}\",", EscapeJsonString(isoDate));
                sb.AppendFormat("\"downloadedAt\":\"{0}\"", EscapeJsonString(isoDate));
                sb.Append("}");
                count++;
            }

            sb.Append("]}");
            string resultJson = sb.ToString();

            lock (_dbLock)
            {
                string tmpFile = downloadsDbFile + ".tmp";
                try
                {
                    UTF8Encoding utf8NoBom = new UTF8Encoding(false);
                    File.WriteAllText(tmpFile, resultJson, utf8NoBom);
                    File.Copy(tmpFile, downloadsDbFile, true);
                    try { File.Delete(tmpFile); } catch { }
                }
                catch { }
            }

            return resultJson;
        }

        private static void RecordDownloadMetadata(string baseDir, string fileName, string trackId, string title, string artist, string cover)
        {
            if (string.IsNullOrEmpty(fileName)) return;
            EnsureDirectories(baseDir);
            string metaIndexFile = Path.Combine(Path.Combine(baseDir, "data"), "downloads_meta.tsv");

            string cleanId = (trackId ?? "").Replace("\t", " ").Replace("\r", "").Replace("\n", "").Trim();
            string cleanTitle = (title ?? "").Replace("\t", " ").Replace("\r", "").Replace("\n", "").Trim();
            string cleanArtist = (artist ?? "").Replace("\t", " ").Replace("\r", "").Replace("\n", "").Trim();
            string cleanCover = (cover ?? "").Replace("\t", " ").Replace("\r", "").Replace("\n", "").Trim();

            lock (_dbLock)
            {
                try
                {
                    List<string> kept = new List<string>();
                    if (File.Exists(metaIndexFile))
                    {
                        string[] existing = File.ReadAllLines(metaIndexFile, Encoding.UTF8);
                        for (int i = 0; i < existing.Length; i++)
                        {
                            if (string.IsNullOrEmpty(existing[i])) continue;
                            if (!existing[i].StartsWith(fileName + "\t", StringComparison.OrdinalIgnoreCase))
                            {
                                kept.Add(existing[i]);
                            }
                        }
                    }
                    kept.Add(string.Join("\t", new string[] { fileName, cleanId, cleanTitle, cleanArtist, cleanCover }));
                    string tmp = metaIndexFile + ".tmp";
                    File.WriteAllLines(tmp, kept.ToArray(), new UTF8Encoding(false));
                    File.Copy(tmp, metaIndexFile, true);
                    try { File.Delete(tmp); } catch { }
                }
                catch (Exception ex)
                {
                    Log("Erro ao gravar downloads_meta.tsv: " + ex.Message);
                }
            }
        }

        private static void HandleDbDownloads(HttpListenerContext ctx, string baseDir)
        {
            if (!IsLocalAuthorizedRequest(ctx.Request))
            {
                WriteJsonResponse(ctx, 403, "{\"ok\":false,\"downloads\":[]}");
                return;
            }
            string json = BuildDownloadsJsonAndSync(baseDir);
            WriteJsonResponse(ctx, 200, json);
        }

        // [SEC-01] Higienização rigorosa de nome de arquivo contra Path Traversal e caracteres inválidos
        private static string SanitizeFileComponent(string input)
        {
            if (string.IsNullOrEmpty(input)) return "";
            string s = input.Trim();
            s = s.Replace("..", "_").Replace("/", "-").Replace("\\", "-");
            char[] invalid = Path.GetInvalidFileNameChars();
            StringBuilder sb = new StringBuilder(s.Length);
            for (int i = 0; i < s.Length; i++)
            {
                char c = s[i];
                if (c < 0x20 || Array.IndexOf(invalid, c) >= 0) continue;
                if (char.IsLetterOrDigit(c) || c == ' ' || c == '-' || c == '_' || c == '(' || c == ')' || c == '[' || c == ']' || c == '&' || c == '\'')
                {
                    sb.Append(c);
                }
            }
            string cleaned = Regex.Replace(sb.ToString(), "\\s+", " ").Trim(' ', '.', '-', '_');
            if (cleaned.Length > 70) cleaned = cleaned.Substring(0, 70).Trim(' ', '.', '-', '_');
            return cleaned;
        }

        private static string ResolveAudioUrlFromApis(string artist, string title)
        {
            string query = ((artist ?? "") + " " + (title ?? "")).Trim();
            if (string.IsNullOrEmpty(query)) return null;

            // 1. Tenta Deezer API
            try
            {
                string dzUrl = "https://api.deezer.com/search?q=" + Uri.EscapeDataString(query) + "&limit=5";
                HttpWebRequest req = (HttpWebRequest)WebRequest.Create(dzUrl);
                req.Method = "GET";
                req.UserAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36";
                req.Accept = "application/json";
                req.Timeout = 8000;
                req.ReadWriteTimeout = 8000;

                using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
                using (Stream s = resp.GetResponseStream())
                using (StreamReader r = new StreamReader(s, Encoding.UTF8))
                {
                    string json = r.ReadToEnd();
                    Match m = Regex.Match(json, "\"preview\"\\s*:\\s*\"(https?:[^\"]+)\"");
                    if (m.Success && m.Groups.Count > 1)
                    {
                        string previewUrl = m.Groups[1].Value.Replace("\\/", "/");
                        Uri testUri;
                        if (Uri.TryCreate(previewUrl, UriKind.Absolute, out testUri) && IsTrustedDomain(testUri.Host))
                        {
                            return previewUrl;
                        }
                    }
                }
            }
            catch (Exception ex)
            {
                Log("Fallback Deezer em /api/download falhou: " + ex.Message);
            }

            // 2. Fallback iTunes Search API
            try
            {
                string itunesUrl = "https://itunes.apple.com/search?term=" + Uri.EscapeDataString(query) + "&entity=song&limit=5";
                HttpWebRequest req = (HttpWebRequest)WebRequest.Create(itunesUrl);
                req.Method = "GET";
                req.UserAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36";
                req.Accept = "application/json";
                req.Timeout = 8000;
                req.ReadWriteTimeout = 8000;

                using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
                using (Stream s = resp.GetResponseStream())
                using (StreamReader r = new StreamReader(s, Encoding.UTF8))
                {
                    string json = r.ReadToEnd();
                    Match m = Regex.Match(json, "\"previewUrl\"\\s*:\\s*\"(https?:[^\"]+)\"");
                    if (m.Success && m.Groups.Count > 1)
                    {
                        string previewUrl = m.Groups[1].Value.Replace("\\/", "/");
                        Uri testUri;
                        if (Uri.TryCreate(previewUrl, UriKind.Absolute, out testUri) && IsTrustedDomain(testUri.Host))
                        {
                            return previewUrl;
                        }
                    }
                }
            }
            catch (Exception ex)
            {
                Log("Fallback iTunes em /api/download falhou: " + ex.Message);
            }

            return null;
        }

        private static bool DownloadUrlToFile(Uri mediaUri, string destFilePath)
        {
            string tmpFile = destFilePath + "." + Guid.NewGuid().ToString("N") + ".tmp";
            try
            {
                HttpWebRequest req = (HttpWebRequest)WebRequest.Create(mediaUri);
                req.Method = "GET";
                req.UserAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36";
                req.Timeout = 15000;
                req.ReadWriteTimeout = 15000;

                using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
                {
                    // [SEC-04] Limite de 50 MB para download de áudio
                    if (resp.ContentLength > MaxAudioDownloadBytes)
                    {
                        Log("Download abortado: Content-Length excede 50MB.");
                        return false;
                    }

                    using (Stream respStream = resp.GetResponseStream())
                    using (FileStream fs = new FileStream(tmpFile, FileMode.Create, FileAccess.Write, FileShare.None, 32768))
                    {
                        byte[] buffer = new byte[32768];
                        int bytesRead;
                        long totalRead = 0;
                        while ((bytesRead = respStream.Read(buffer, 0, buffer.Length)) > 0)
                        {
                            totalRead += bytesRead;
                            if (totalRead > MaxAudioDownloadBytes)
                            {
                                throw new InvalidOperationException("Download exceeded 50MB limit.");
                            }
                            fs.Write(buffer, 0, bytesRead);
                        }
                        fs.Flush(true);
                        if (totalRead < 512)
                        {
                            throw new InvalidOperationException("Downloaded audio stream too small.");
                        }
                    }
                }

                File.Copy(tmpFile, destFilePath, true);
                try { File.Delete(tmpFile); } catch { }
                return true;
            }
            catch (Exception ex)
            {
                try { if (File.Exists(tmpFile)) File.Delete(tmpFile); } catch { }
                Log("Erro em DownloadUrlToFile (" + mediaUri + "): " + ex.Message);
                return false;
            }
        }

        private static void HandleDownloadTrack(HttpListenerContext ctx, string baseDir)
        {
            if (!IsLocalAuthorizedRequest(ctx.Request))
            {
                WriteJsonResponse(ctx, 403, "{\"ok\":false,\"error\":\"Forbidden\"}");
                return;
            }

            EnsureDirectories(baseDir);
            string downloadsDir = Path.Combine(baseDir, "downloads");
            string canonicalDownloadsDir = Path.GetFullPath(downloadsDir).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar) + Path.DirectorySeparatorChar;

            string query = ctx.Request.Url.Query;
            string rawUrl = GetQueryParam(query, "url") ?? "";
            string title = GetQueryParam(query, "title") ?? "";
            string artist = GetQueryParam(query, "artist") ?? "";
            string trackId = GetQueryParam(query, "id") ?? "";
            string cover = GetQueryParam(query, "cover") ?? "";
            string mode = (GetQueryParam(query, "mode") ?? "").Trim().ToLowerInvariant();

            // Se a URL veio encapsulada em /api/proxy-media?url=..., desencapsula automaticamente
            int proxyIdx = rawUrl.IndexOf("api/proxy-media?", StringComparison.OrdinalIgnoreCase);
            if (proxyIdx >= 0)
            {
                string innerQuery = rawUrl.Substring(proxyIdx + "api/proxy-media".Length);
                string unwrapped = GetQueryParam(innerQuery, "url");
                if (!string.IsNullOrEmpty(unwrapped))
                {
                    rawUrl = unwrapped;
                }
            }

            Uri mediaUri = null;
            if (!string.IsNullOrEmpty(rawUrl) && !rawUrl.StartsWith("/downloads/", StringComparison.OrdinalIgnoreCase))
            {
                if (!Uri.TryCreate(rawUrl, UriKind.Absolute, out mediaUri) ||
                    (mediaUri.Scheme != Uri.UriSchemeHttp && mediaUri.Scheme != Uri.UriSchemeHttps) ||
                    !IsTrustedDomain(mediaUri.Host))
                {
                    Log("Domínio não confiável ou URL inválida em /api/download: " + rawUrl);
                    WriteJsonResponse(ctx, 403, "{\"ok\":false,\"error\":\"Untrusted or invalid media URL\"}");
                    return;
                }
            }

            if (mediaUri == null && (!string.IsNullOrEmpty(title) || !string.IsNullOrEmpty(artist)))
            {
                string resolved = ResolveAudioUrlFromApis(artist, title);
                if (!string.IsNullOrEmpty(resolved))
                {
                    Uri.TryCreate(resolved, UriKind.Absolute, out mediaUri);
                }
            }

            if (mediaUri == null && !rawUrl.StartsWith("/downloads/", StringComparison.OrdinalIgnoreCase))
            {
                WriteJsonResponse(ctx, 404, "{\"ok\":false,\"error\":\"Could not resolve audio stream URL\"}");
                return;
            }

            // Determina extensão segura (.mp3 ou .m4a)
            string ext = ".mp3";
            if (mediaUri != null)
            {
                string pathExt = Path.GetExtension(mediaUri.AbsolutePath).ToLowerInvariant();
                if (pathExt == ".m4a" || pathExt == ".mp3" || pathExt == ".ogg" || pathExt == ".wav" || pathExt == ".flac")
                {
                    ext = pathExt;
                }
                else if (mediaUri.Host.IndexOf("mzstatic.com", StringComparison.OrdinalIgnoreCase) >= 0 ||
                         mediaUri.Host.IndexOf("apple.com", StringComparison.OrdinalIgnoreCase) >= 0)
                {
                    ext = ".m4a";
                }
            }
            else if (rawUrl.StartsWith("/downloads/", StringComparison.OrdinalIgnoreCase))
            {
                string localExt = Path.GetExtension(Uri.UnescapeDataString(rawUrl)).ToLowerInvariant();
                if (localExt == ".m4a" || localExt == ".mp3" || localExt == ".ogg" || localExt == ".wav" || localExt == ".flac")
                {
                    ext = localExt;
                }
            }

            string safeArtist = SanitizeFileComponent(artist);
            string safeTitle = SanitizeFileComponent(title);
            string safeId = SanitizeFileComponent(trackId);

            string baseFileName;
            if (!string.IsNullOrEmpty(safeArtist) && !string.IsNullOrEmpty(safeTitle))
            {
                baseFileName = safeArtist + " - " + safeTitle;
            }
            else if (!string.IsNullOrEmpty(safeTitle))
            {
                baseFileName = safeTitle;
            }
            else if (!string.IsNullOrEmpty(safeId))
            {
                baseFileName = "Sonora - " + safeId;
            }
            else
            {
                baseFileName = "Sonora - Track";
            }

            string safeFileName = baseFileName + ext;
            string fullDestPath = Path.GetFullPath(Path.Combine(downloadsDir, safeFileName));

            // [SEC-01] Verificação canônica de diretório
            if (!fullDestPath.StartsWith(canonicalDownloadsDir, StringComparison.OrdinalIgnoreCase))
            {
                WriteJsonResponse(ctx, 403, "{\"ok\":false,\"error\":\"Invalid destination path\"}");
                return;
            }

            bool existsOnDisk = File.Exists(fullDestPath) && (new FileInfo(fullDestPath).Length >= 512);
            if (!existsOnDisk)
            {
                bool downloaded = false;
                if (mediaUri != null)
                {
                    downloaded = DownloadUrlToFile(mediaUri, fullDestPath);
                }

                // Se a URL passada expirou (ex: token CDN da Deezer expirado), tenta resolver uma nova URL fresca via API
                if (!downloaded && (!string.IsNullOrEmpty(title) || !string.IsNullOrEmpty(artist)))
                {
                    string freshUrl = ResolveAudioUrlFromApis(artist, title);
                    Uri freshUri;
                    if (!string.IsNullOrEmpty(freshUrl) && Uri.TryCreate(freshUrl, UriKind.Absolute, out freshUri))
                    {
                        downloaded = DownloadUrlToFile(freshUri, fullDestPath);
                    }
                }

                if (!downloaded)
                {
                    WriteJsonResponse(ctx, 502, "{\"ok\":false,\"error\":\"Failed to download audio stream\"}");
                    return;
                }
            }

            FileInfo finalFi = new FileInfo(fullDestPath);
            string finalId = !string.IsNullOrEmpty(trackId) ? trackId : ("dl_" + Math.Abs(safeFileName.ToLowerInvariant().GetHashCode()));
            RecordDownloadMetadata(baseDir, safeFileName, finalId, string.IsNullOrEmpty(title) ? baseFileName : title, string.IsNullOrEmpty(artist) ? "Sonora" : artist, cover);
            BuildDownloadsJsonAndSync(baseDir);

            string localFileUrl = "/downloads/" + Uri.EscapeDataString(safeFileName);

            bool sendAsAttachment = (mode == "attachment" || mode == "direct" || mode == "file" || mode == "browser");
            if (string.IsNullOrEmpty(mode))
            {
                string accept = ctx.Request.Headers["Accept"] ?? "";
                if (accept.IndexOf("text/html", StringComparison.OrdinalIgnoreCase) >= 0)
                {
                    sendAsAttachment = true;
                }
            }

            if (sendAsAttachment)
            {
                string asciiFallback = Regex.Replace(safeFileName, "[^\\x20-\\x7E]", "_").Replace("\"", "");
                ctx.Response.StatusCode = 200;
                AddCorsHeaders(ctx.Response);
                ctx.Response.ContentType = GetMimeType(ext);
                ctx.Response.Headers["Content-Disposition"] = "attachment; filename=\"" + asciiFallback + "\"; filename*=UTF-8''" + Uri.EscapeDataString(safeFileName);
                ctx.Response.ContentLength64 = finalFi.Length;

                if (ctx.Request.HttpMethod != "HEAD")
                {
                    using (FileStream fs = new FileStream(fullDestPath, FileMode.Open, FileAccess.Read, FileShare.Read))
                    {
                        byte[] buf = new byte[32768];
                        int r;
                        while ((r = fs.Read(buf, 0, buf.Length)) > 0)
                        {
                            ctx.Response.OutputStream.Write(buf, 0, r);
                        }
                    }
                }
                ctx.Response.Close();
                return;
            }

            StringBuilder jsonSb = new StringBuilder();
            jsonSb.Append("{");
            jsonSb.Append("\"ok\":true,");
            jsonSb.AppendFormat("\"id\":\"{0}\",", EscapeJsonString(finalId));
            jsonSb.AppendFormat("\"title\":\"{0}\",", EscapeJsonString(string.IsNullOrEmpty(title) ? baseFileName : title));
            jsonSb.AppendFormat("\"artist\":\"{0}\",", EscapeJsonString(string.IsNullOrEmpty(artist) ? "Sonora" : artist));
            jsonSb.AppendFormat("\"fileName\":\"{0}\",", EscapeJsonString(safeFileName));
            jsonSb.AppendFormat("\"localUrl\":\"{0}\",", EscapeJsonString(localFileUrl));
            jsonSb.AppendFormat("\"url\":\"{0}\",", EscapeJsonString(localFileUrl));
            jsonSb.AppendFormat("\"size\":{0},", finalFi.Length);
            jsonSb.AppendFormat("\"downloadedAt\":\"{0}\"", EscapeJsonString(finalFi.LastWriteTimeUtc.ToString("o")));
            jsonSb.Append("}");

            WriteJsonResponse(ctx, 200, jsonSb.ToString());
        }

        private static void ServeStaticFileWithRange(HttpListenerContext ctx, string fullCandidatePath, string ext)
        {
            FileInfo fi = new FileInfo(fullCandidatePath);
            long fileLength = fi.Length;

            AddCorsHeaders(ctx.Response);
            ctx.Response.Headers["X-Content-Type-Options"] = "nosniff";
            ctx.Response.Headers["Referrer-Policy"] = "no-referrer-when-downgrade";
            ctx.Response.Headers["Accept-Ranges"] = "bytes";
            ctx.Response.ContentType = GetMimeType(ext);

            long start = 0;
            long end = fileLength > 0 ? fileLength - 1 : 0;
            bool isPartial = false;

            string rangeHeader = ctx.Request.Headers["Range"];
            if (!string.IsNullOrEmpty(rangeHeader) && fileLength > 0 && rangeHeader.StartsWith("bytes=", StringComparison.OrdinalIgnoreCase))
            {
                string spec = rangeHeader.Substring(6).Trim();
                int dashIdx = spec.IndexOf('-');
                if (dashIdx >= 0)
                {
                    string left = spec.Substring(0, dashIdx).Trim();
                    string right = spec.Substring(dashIdx + 1).Trim();
                    long parsedStart;
                    long parsedEnd;
                    if (long.TryParse(left, out parsedStart) && parsedStart >= 0 && parsedStart < fileLength)
                    {
                        start = parsedStart;
                        if (!string.IsNullOrEmpty(right) && long.TryParse(right, out parsedEnd) && parsedEnd >= start && parsedEnd < fileLength)
                        {
                            end = parsedEnd;
                        }
                        isPartial = true;
                    }
                }
            }

            long contentLength = fileLength > 0 ? (end - start + 1) : 0;
            if (isPartial)
            {
                ctx.Response.StatusCode = 206;
                ctx.Response.Headers["Content-Range"] = string.Format("bytes {0}-{1}/{2}", start, end, fileLength);
            }
            else
            {
                ctx.Response.StatusCode = 200;
            }

            ctx.Response.ContentLength64 = contentLength;

            if (ctx.Request.HttpMethod != "HEAD" && contentLength > 0)
            {
                using (FileStream fs = new FileStream(fullCandidatePath, FileMode.Open, FileAccess.Read, FileShare.Read))
                {
                    if (start > 0)
                    {
                        fs.Seek(start, SeekOrigin.Begin);
                    }
                    byte[] buffer = new byte[32768];
                    long remaining = contentLength;
                    while (remaining > 0)
                    {
                        int toRead = (int)Math.Min(buffer.Length, remaining);
                        int read = fs.Read(buffer, 0, toRead);
                        if (read <= 0) break;
                        ctx.Response.OutputStream.Write(buffer, 0, read);
                        remaining -= read;
                    }
                }
            }
        }

        // =========================================================================
        // JSON PARSER / SERIALIZER (.NET 4.0 sem dependências externas)
        // =========================================================================
        private static class SimpleJson
        {
            private const int MaxDepth = 64;

            public static Dictionary<string, object> ParseObject(string json)
            {
                if (string.IsNullOrEmpty(json)) return null;
                int idx = 0;
                SkipWhitespace(json, ref idx);
                if (idx >= json.Length || json[idx] != '{') return null;
                try
                {
                    object val = ParseValue(json, ref idx, 0);
                    SkipWhitespace(json, ref idx);
                    if (idx != json.Length) return null;
                    return val as Dictionary<string, object>;
                }
                catch
                {
                    return null;
                }
            }

            public static string GetString(Dictionary<string, object> dict, string key)
            {
                if (dict == null || key == null) return null;
                object v;
                if (!dict.TryGetValue(key, out v) || v == null) return null;
                return v as string ?? Convert.ToString(v, CultureInfo.InvariantCulture);
            }

            public static long GetLong(Dictionary<string, object> dict, string key, long def)
            {
                if (dict == null || key == null) return def;
                object v;
                if (!dict.TryGetValue(key, out v) || v == null) return def;
                if (v is long) return (long)v;
                if (v is int) return (int)v;
                if (v is double) return (long)(double)v;
                long parsed;
                if (long.TryParse(Convert.ToString(v, CultureInfo.InvariantCulture), NumberStyles.Integer, CultureInfo.InvariantCulture, out parsed))
                {
                    return parsed;
                }
                return def;
            }

            public static int GetInt(Dictionary<string, object> dict, string key, int def)
            {
                long v = GetLong(dict, key, def);
                if (v < int.MinValue || v > int.MaxValue) return def;
                return (int)v;
            }

            private static void SkipWhitespace(string s, ref int idx)
            {
                while (idx < s.Length)
                {
                    char c = s[idx];
                    if (c == ' ' || c == '\t' || c == '\r' || c == '\n') idx++;
                    else break;
                }
            }

            private static object ParseValue(string s, ref int idx, int depth)
            {
                if (depth > MaxDepth) throw new InvalidOperationException("JSON depth limit");
                SkipWhitespace(s, ref idx);
                if (idx >= s.Length) throw new FormatException("Unexpected end of JSON");

                char c = s[idx];
                if (c == '{') return ParseObj(s, ref idx, depth + 1);
                if (c == '[') return ParseArr(s, ref idx, depth + 1);
                if (c == '"') return ParseStr(s, ref idx);
                if (c == 't')
                {
                    if (s.Length - idx >= 4 && s.Substring(idx, 4) == "true") { idx += 4; return true; }
                    throw new FormatException("Invalid literal");
                }
                if (c == 'f')
                {
                    if (s.Length - idx >= 5 && s.Substring(idx, 5) == "false") { idx += 5; return false; }
                    throw new FormatException("Invalid literal");
                }
                if (c == 'n')
                {
                    if (s.Length - idx >= 4 && s.Substring(idx, 4) == "null") { idx += 4; return null; }
                    throw new FormatException("Invalid literal");
                }
                if (c == '-' || (c >= '0' && c <= '9')) return ParseNum(s, ref idx);

                throw new FormatException("Unexpected token");
            }

            private static Dictionary<string, object> ParseObj(string s, ref int idx, int depth)
            {
                Dictionary<string, object> dict = new Dictionary<string, object>(StringComparer.Ordinal);
                idx++; // '{'
                SkipWhitespace(s, ref idx);
                if (idx < s.Length && s[idx] == '}') { idx++; return dict; }

                while (idx < s.Length)
                {
                    SkipWhitespace(s, ref idx);
                    if (idx >= s.Length || s[idx] != '"') throw new FormatException("Expected key");
                    string key = ParseStr(s, ref idx);
                    SkipWhitespace(s, ref idx);
                    if (idx >= s.Length || s[idx] != ':') throw new FormatException("Expected :");
                    idx++;
                    object val = ParseValue(s, ref idx, depth);
                    dict[key] = val;
                    SkipWhitespace(s, ref idx);
                    if (idx < s.Length && s[idx] == ',') { idx++; continue; }
                    if (idx < s.Length && s[idx] == '}') { idx++; return dict; }
                    throw new FormatException("Expected , or }");
                }
                throw new FormatException("Unterminated object");
            }

            private static List<object> ParseArr(string s, ref int idx, int depth)
            {
                List<object> list = new List<object>();
                idx++; // '['
                SkipWhitespace(s, ref idx);
                if (idx < s.Length && s[idx] == ']') { idx++; return list; }

                while (idx < s.Length)
                {
                    object val = ParseValue(s, ref idx, depth);
                    list.Add(val);
                    SkipWhitespace(s, ref idx);
                    if (idx < s.Length && s[idx] == ',') { idx++; continue; }
                    if (idx < s.Length && s[idx] == ']') { idx++; return list; }
                    throw new FormatException("Expected , or ]");
                }
                throw new FormatException("Unterminated array");
            }

            private static string ParseStr(string s, ref int idx)
            {
                idx++; // '"'
                StringBuilder sb = new StringBuilder();
                while (idx < s.Length)
                {
                    char c = s[idx++];
                    if (c == '"') return sb.ToString();
                    if (c == '\\')
                    {
                        if (idx >= s.Length) throw new FormatException("Unterminated escape");
                        char esc = s[idx++];
                        switch (esc)
                        {
                            case '"': sb.Append('"'); break;
                            case '\\': sb.Append('\\'); break;
                            case '/': sb.Append('/'); break;
                            case 'b': sb.Append('\b'); break;
                            case 'f': sb.Append('\f'); break;
                            case 'n': sb.Append('\n'); break;
                            case 'r': sb.Append('\r'); break;
                            case 't': sb.Append('\t'); break;
                            case 'u':
                                if (idx + 4 > s.Length) throw new FormatException("Invalid unicode escape");
                                string hex = s.Substring(idx, 4);
                                idx += 4;
                                int code = int.Parse(hex, NumberStyles.HexNumber, CultureInfo.InvariantCulture);
                                sb.Append((char)code);
                                break;
                            default:
                                throw new FormatException("Invalid escape");
                        }
                    }
                    else
                    {
                        sb.Append(c);
                    }
                }
                throw new FormatException("Unterminated string");
            }

            private static object ParseNum(string s, ref int idx)
            {
                int start = idx;
                bool isFloat = false;
                if (s[idx] == '-') idx++;
                while (idx < s.Length && s[idx] >= '0' && s[idx] <= '9') idx++;
                if (idx < s.Length && s[idx] == '.')
                {
                    isFloat = true;
                    idx++;
                    while (idx < s.Length && s[idx] >= '0' && s[idx] <= '9') idx++;
                }
                if (idx < s.Length && (s[idx] == 'e' || s[idx] == 'E'))
                {
                    isFloat = true;
                    idx++;
                    if (idx < s.Length && (s[idx] == '+' || s[idx] == '-')) idx++;
                    while (idx < s.Length && s[idx] >= '0' && s[idx] <= '9') idx++;
                }
                string raw = s.Substring(start, idx - start);
                if (!isFloat)
                {
                    long lval;
                    if (long.TryParse(raw, NumberStyles.Integer, CultureInfo.InvariantCulture, out lval))
                        return lval;
                }
                double dval;
                if (double.TryParse(raw, NumberStyles.Float, CultureInfo.InvariantCulture, out dval))
                    return dval;
                throw new FormatException("Invalid number");
            }
        }

        // =========================================================================
        // VALIDAÇÃO DE E-MAIL, BLOCKLIST DESCARTÁVEL E DNS MX (DnsQuery_W)
        // =========================================================================
        private const ushort DNS_TYPE_A = 0x0001;
        private const ushort DNS_TYPE_MX = 0x000F;
        private const uint DNS_QUERY_STANDARD = 0x00000000;
        private const int DNS_FREE_RECORD_LIST = 1;

        private const int DNS_ERROR_RCODE_NAME_ERROR = 9003; // NXDOMAIN
        private const int DNS_INFO_NO_RECORDS = 9501;

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        private struct DnsRecordHeader
        {
            public IntPtr pNext;
            public IntPtr pName;
            public ushort wType;
            public ushort wDataLength;
            public uint Flags;
            public uint dwTtl;
            public uint dwReserved;
        }

        [DllImport("dnsapi.dll", EntryPoint = "DnsQuery_W", CharSet = CharSet.Unicode, SetLastError = true, ExactSpelling = true)]
        private static extern int DnsQuery(
            [MarshalAs(UnmanagedType.LPWStr)] string pszName,
            ushort wType,
            uint options,
            IntPtr pExtra,
            out IntPtr ppQueryResults,
            IntPtr pReserved
        );

        [DllImport("dnsapi.dll", EntryPoint = "DnsRecordListFree")]
        private static extern void DnsRecordListFree(IntPtr pRecordList, int freeType);

        private sealed class DnsCacheEntry
        {
            public string Result; // "ok" ou "no_mx"
            public DateTime ExpiresAtUtc;
        }

        private static readonly Dictionary<string, DnsCacheEntry> _dnsCache = new Dictionary<string, DnsCacheEntry>(StringComparer.OrdinalIgnoreCase);
        private static HashSet<string> _disposableDomains = null;
        private static DateTime _disposableLoadedWriteTimeUtc = DateTime.MinValue;

        private static HashSet<string> GetDisposableDomains(string baseDir)
        {
            string filePath = Path.Combine(Path.Combine(baseDir, "config"), "disposable_domains.txt");
            lock (_disposableLock)
            {
                try
                {
                    if (!File.Exists(filePath))
                    {
                        if (_disposableDomains == null) _disposableDomains = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                        return _disposableDomains;
                    }
                    DateTime mtime = File.GetLastWriteTimeUtc(filePath);
                    if (_disposableDomains != null && mtime == _disposableLoadedWriteTimeUtc)
                    {
                        return _disposableDomains;
                    }
                    HashSet<string> loaded = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                    string[] lines = File.ReadAllLines(filePath, Encoding.UTF8);
                    for (int i = 0; i < lines.Length; i++)
                    {
                        string line = (lines[i] ?? "").Trim().ToLowerInvariant();
                        if (line.Length == 0 || line[0] == '#') continue;
                        loaded.Add(line);
                    }
                    _disposableDomains = loaded;
                    _disposableLoadedWriteTimeUtc = mtime;
                    return _disposableDomains;
                }
                catch (Exception ex)
                {
                    Log("Erro ao carregar config/disposable_domains.txt: " + ex.Message);
                    if (_disposableDomains == null) _disposableDomains = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                    return _disposableDomains;
                }
            }
        }

        private static bool IsDisposableDomain(string asciiDomain, string baseDir)
        {
            if (string.IsNullOrEmpty(asciiDomain)) return false;
            HashSet<string> set = GetDisposableDomains(baseDir);
            if (set.Count == 0) return false;

            string candidate = asciiDomain.ToLowerInvariant();
            while (!string.IsNullOrEmpty(candidate))
            {
                if (set.Contains(candidate)) return true;
                int dot = candidate.IndexOf('.');
                if (dot < 0 || dot + 1 >= candidate.Length) break;
                candidate = candidate.Substring(dot + 1);
            }
            return false;
        }

        private static string RunDnsQueryWithTimeout(string domain, ushort recordType, out bool hasValidRecord, out bool hasNullMx)
        {
            bool localValid = false;
            bool localNullMx = false;
            int status = -1;
            bool completed = false;

            ManualResetEvent done = new ManualResetEvent(false);
            Thread t = new Thread(() =>
            {
                IntPtr ptr = IntPtr.Zero;
                try
                {
                    int rc = DnsQuery(domain, recordType, DNS_QUERY_STANDARD, IntPtr.Zero, out ptr, IntPtr.Zero);
                    status = rc;
                    if (rc == 0 && ptr != IntPtr.Zero)
                    {
                        int headerSize = Marshal.SizeOf(typeof(DnsRecordHeader));
                        IntPtr curr = ptr;
                        while (curr != IntPtr.Zero)
                        {
                            DnsRecordHeader hdr = (DnsRecordHeader)Marshal.PtrToStructure(curr, typeof(DnsRecordHeader));
                            if (hdr.wType == DNS_TYPE_MX)
                            {
                                IntPtr pMxHost = Marshal.ReadIntPtr(curr, headerSize);
                                string mxHost = pMxHost != IntPtr.Zero ? (Marshal.PtrToStringUni(pMxHost) ?? "").Trim() : "";
                                if (mxHost == ".")
                                {
                                    localNullMx = true;
                                }
                                else if (mxHost.Length > 0)
                                {
                                    localValid = true;
                                }
                            }
                            else if (hdr.wType == DNS_TYPE_A)
                            {
                                uint ip = (uint)Marshal.ReadInt32(curr, headerSize);
                                if (ip != 0)
                                {
                                    localValid = true;
                                }
                            }
                            curr = hdr.pNext;
                        }
                    }
                }
                catch
                {
                    status = -1;
                }
                finally
                {
                    if (ptr != IntPtr.Zero)
                    {
                        try { DnsRecordListFree(ptr, DNS_FREE_RECORD_LIST); } catch { }
                    }
                    completed = true;
                    try { done.Set(); } catch { }
                }
            });
            t.IsBackground = true;
            t.Start();

            if (!done.WaitOne(DnsTimeoutMs))
            {
                hasValidRecord = false;
                hasNullMx = false;
                return "timeout";
            }
            done.Close();

            hasValidRecord = localValid;
            hasNullMx = localNullMx;

            if (!completed) return "error";
            if (status == 0) return "ok";
            if (status == DNS_ERROR_RCODE_NAME_ERROR) return "nxdomain";
            if (status == DNS_INFO_NO_RECORDS) return "no_records";
            return "error_" + status.ToString(CultureInfo.InvariantCulture);
        }

        private static string CheckDomainMxOrA(string asciiDomain)
        {
            DateTime now = DateTime.UtcNow;
            lock (_dnsCacheLock)
            {
                DnsCacheEntry cached;
                if (_dnsCache.TryGetValue(asciiDomain, out cached))
                {
                    if (cached.ExpiresAtUtc > now)
                    {
                        return cached.Result;
                    }
                    _dnsCache.Remove(asciiDomain);
                }
            }

            bool hasMx;
            bool hasNullMx;
            string mxStatus = RunDnsQueryWithTimeout(asciiDomain, DNS_TYPE_MX, out hasMx, out hasNullMx);

            string result;
            if (mxStatus == "ok")
            {
                if (hasMx)
                {
                    result = "ok";
                }
                else if (hasNullMx)
                {
                    result = "no_mx";
                }
                else
                {
                    result = CheckFallbackARecord(asciiDomain);
                }
            }
            else if (mxStatus == "nxdomain")
            {
                result = "no_mx";
            }
            else if (mxStatus == "no_records")
            {
                result = CheckFallbackARecord(asciiDomain);
            }
            else
            {
                // Falha de DNS / timeout / rede indisponível -> NÃO cacheia falha transitória
                return "dns_unavailable";
            }

            if (result == "ok" || result == "no_mx")
            {
                lock (_dnsCacheLock)
                {
                    if (_dnsCache.Count > 2000)
                    {
                        _dnsCache.Clear();
                    }
                    _dnsCache[asciiDomain] = new DnsCacheEntry
                    {
                        Result = result,
                        ExpiresAtUtc = now.Add(DnsCacheTtl)
                    };
                }
            }

            return result;
        }

        private static string CheckFallbackARecord(string asciiDomain)
        {
            bool hasA;
            bool unused;
            string aStatus = RunDnsQueryWithTimeout(asciiDomain, DNS_TYPE_A, out hasA, out unused);
            if (aStatus == "ok")
            {
                return hasA ? "ok" : "no_mx";
            }
            if (aStatus == "nxdomain" || aStatus == "no_records")
            {
                return "no_mx";
            }
            return "dns_unavailable";
        }

        private static bool TryNormalizeAndValidateEmailFormat(string rawEmail, out string normalizedEmail, out string asciiDomain)
        {
            normalizedEmail = null;
            asciiDomain = null;
            if (string.IsNullOrEmpty(rawEmail)) return false;

            string s = rawEmail.Trim().ToLowerInvariant();
            if (s.Length == 0 || s.Length > 254) return false;
            for (int i = 0; i < s.Length; i++)
            {
                if (s[i] <= 0x20 || s[i] == 0x7F) return false;
            }

            int atIdx = s.IndexOf('@');
            if (atIdx <= 0 || atIdx != s.LastIndexOf('@') || atIdx >= s.Length - 1) return false;

            string local = s.Substring(0, atIdx);
            string domain = s.Substring(atIdx + 1);

            if (local.Length < 1 || local.Length > 64) return false;
            if (local[0] == '.' || local[local.Length - 1] == '.' || local.Contains("..")) return false;
            if (!Regex.IsMatch(local, @"^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$")) return false;

            try
            {
                IdnMapping idn = new IdnMapping();
                asciiDomain = idn.GetAscii(domain).ToLowerInvariant();
            }
            catch
            {
                return false;
            }

            if (string.IsNullOrEmpty(asciiDomain) || asciiDomain.Length > 253) return false;
            if (!asciiDomain.Contains(".") || asciiDomain.Contains("..")) return false;
            if (asciiDomain[0] == '.' || asciiDomain[asciiDomain.Length - 1] == '.') return false;

            string[] labels = asciiDomain.Split('.');
            if (labels.Length < 2) return false;
            for (int i = 0; i < labels.Length; i++)
            {
                string label = labels[i];
                if (label.Length < 1 || label.Length > 63) return false;
                if (!Regex.IsMatch(label, @"^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$")) return false;
            }

            string tld = labels[labels.Length - 1];
            if (!Regex.IsMatch(tld, @"^([a-z]{2,63}|xn--[a-z0-9]{2,59})$")) return false;

            normalizedEmail = local + "@" + asciiDomain;
            return true;
        }

        private static bool ValidateEmailFull(string rawEmail, string baseDir, out string normalizedEmail, out string reason, out string errorMsg)
        {
            reason = null;
            errorMsg = null;
            string asciiDomain;
            if (!TryNormalizeAndValidateEmailFormat(rawEmail, out normalizedEmail, out asciiDomain))
            {
                reason = "format";
                errorMsg = "Formato de e-mail inválido.";
                return false;
            }

            if (IsDisposableDomain(asciiDomain, baseDir))
            {
                reason = "disposable";
                errorMsg = "E-mails temporários ou descartáveis não são permitidos.";
                return false;
            }

            string dnsResult = CheckDomainMxOrA(asciiDomain);
            if (dnsResult == "no_mx")
            {
                reason = "no_mx";
                errorMsg = "O domínio deste e-mail não possui servidor de correio válido (MX).";
                return false;
            }
            if (dnsResult == "dns_unavailable")
            {
                reason = "dns_unavailable";
                errorMsg = "Não foi possível verificar o domínio no DNS. Verifique sua conexão e tente novamente.";
                return false;
            }

            return true;
        }

        // =========================================================================
        // CONTAS, SESSÕES, PBKDF2, RATE LIMIT E AVATARES
        // =========================================================================
        private sealed class UserRecord
        {
            public string Id;
            public string Email;
            public string DisplayName;
            public string PasswordHash;
            public string Salt;
            public int Iterations;
            public string AvatarExt;
            public long AvatarVersion;
            public string CreatedAt;
        }

        private sealed class SessionRecord
        {
            public string TokenHash;
            public string UserId;
            public string CreatedAt;
            public DateTime ExpiresAtUtc;
        }

        private static readonly Dictionary<string, SessionRecord> _sessionCache = new Dictionary<string, SessionRecord>(StringComparer.Ordinal);
        private static bool _sessionsLoaded = false;
        private static readonly Dictionary<string, List<DateTime>> _loginFailures = new Dictionary<string, List<DateTime>>(StringComparer.OrdinalIgnoreCase);

        private static long GetUnixTimeMs()
        {
            return (long)(DateTime.UtcNow - UnixEpochUtc).TotalMilliseconds;
        }

        private static bool IsValidUserId(string id)
        {
            if (string.IsNullOrEmpty(id)) return false;
            return Regex.IsMatch(id, "^[a-zA-Z0-9_-]{1,64}$");
        }

        private static bool IsValidPassword(string password)
        {
            if (string.IsNullOrEmpty(password)) return false;
            if (password.Length < 8 || password.Length > 128) return false;
            bool hasLetter = false;
            bool hasDigit = false;
            for (int i = 0; i < password.Length; i++)
            {
                char c = password[i];
                if (char.IsLetter(c)) hasLetter = true;
                else if (char.IsDigit(c)) hasDigit = true;
            }
            return hasLetter && hasDigit;
        }

        private static string GenerateRandomHex(int numBytes)
        {
            byte[] buf = new byte[numBytes];
            using (RNGCryptoServiceProvider rng = new RNGCryptoServiceProvider())
            {
                rng.GetBytes(buf);
            }
            StringBuilder sb = new StringBuilder(numBytes * 2);
            for (int i = 0; i < buf.Length; i++)
            {
                sb.Append(buf[i].ToString("x2", CultureInfo.InvariantCulture));
            }
            return sb.ToString();
        }

        private static string ComputeSha256Hex(string input)
        {
            byte[] data = Encoding.UTF8.GetBytes(input ?? "");
            using (SHA256Managed sha = new SHA256Managed())
            {
                byte[] hash = sha.ComputeHash(data);
                StringBuilder sb = new StringBuilder(hash.Length * 2);
                for (int i = 0; i < hash.Length; i++)
                {
                    sb.Append(hash[i].ToString("x2", CultureInfo.InvariantCulture));
                }
                return sb.ToString();
            }
        }

        private static bool ConstantTimeEquals(byte[] a, byte[] b)
        {
            if (a == null || b == null) return false;
            if (a.Length != b.Length) return false;
            int diff = 0;
            for (int i = 0; i < a.Length; i++)
            {
                diff |= a[i] ^ b[i];
            }
            return diff == 0;
        }

        private static void HashPassword(string password, out string hashBase64, out string saltBase64, out int iterations)
        {
            byte[] salt = new byte[16];
            using (RNGCryptoServiceProvider rng = new RNGCryptoServiceProvider())
            {
                rng.GetBytes(salt);
            }
            iterations = Pbkdf2Iterations;
            using (Rfc2898DeriveBytes pbkdf2 = new Rfc2898DeriveBytes(password, salt, iterations))
            {
                byte[] hash = pbkdf2.GetBytes(32);
                hashBase64 = Convert.ToBase64String(hash);
                saltBase64 = Convert.ToBase64String(salt);
            }
        }

        private static bool VerifyPassword(string password, string storedHashBase64, string storedSaltBase64, int iterations)
        {
            if (string.IsNullOrEmpty(password) || string.IsNullOrEmpty(storedHashBase64) || string.IsNullOrEmpty(storedSaltBase64))
            {
                return false;
            }
            if (iterations < 10000) return false;
            try
            {
                byte[] salt = Convert.FromBase64String(storedSaltBase64);
                byte[] expected = Convert.FromBase64String(storedHashBase64);
                using (Rfc2898DeriveBytes pbkdf2 = new Rfc2898DeriveBytes(password, salt, iterations))
                {
                    byte[] actual = pbkdf2.GetBytes(expected.Length);
                    return ConstantTimeEquals(actual, expected);
                }
            }
            catch
            {
                return false;
            }
        }

        private static void DummyPasswordWork(string password)
        {
            try
            {
                byte[] dummySalt = new byte[16];
                using (Rfc2898DeriveBytes pbkdf2 = new Rfc2898DeriveBytes(password ?? "dummy", dummySalt, Pbkdf2Iterations))
                {
                    pbkdf2.GetBytes(32);
                }
            }
            catch { }
        }

        private static void AtomicWriteText(string filePath, string content)
        {
            string tmpFile = filePath + "." + Guid.NewGuid().ToString("N") + ".tmp";
            try
            {
                UTF8Encoding utf8NoBom = new UTF8Encoding(false);
                byte[] bytes = utf8NoBom.GetBytes(content);
                using (FileStream fs = new FileStream(tmpFile, FileMode.Create, FileAccess.Write, FileShare.None, 8192, FileOptions.WriteThrough))
                {
                    fs.Write(bytes, 0, bytes.Length);
                    fs.Flush(true);
                }
                File.Copy(tmpFile, filePath, true);
                try { File.Delete(tmpFile); } catch { }
            }
            catch
            {
                try { if (File.Exists(tmpFile)) File.Delete(tmpFile); } catch { }
                throw;
            }
        }

        private static List<UserRecord> LoadUsersLocked(string baseDir)
        {
            List<UserRecord> list = new List<UserRecord>();
            string usersFile = Path.Combine(Path.Combine(baseDir, "data"), "users.json");
            if (!File.Exists(usersFile)) return list;

            string raw = File.ReadAllText(usersFile, Encoding.UTF8);
            Dictionary<string, object> root = SimpleJson.ParseObject(raw);
            if (root == null) return list;

            object usersObj;
            if (!root.TryGetValue("users", out usersObj)) return list;
            List<object> arr = usersObj as List<object>;
            if (arr == null) return list;

            for (int i = 0; i < arr.Count; i++)
            {
                Dictionary<string, object> item = arr[i] as Dictionary<string, object>;
                if (item == null) continue;
                UserRecord u = new UserRecord
                {
                    Id = SimpleJson.GetString(item, "id") ?? "",
                    Email = (SimpleJson.GetString(item, "email") ?? "").ToLowerInvariant(),
                    DisplayName = SimpleJson.GetString(item, "displayName") ?? "",
                    PasswordHash = SimpleJson.GetString(item, "passwordHash") ?? "",
                    Salt = SimpleJson.GetString(item, "salt") ?? "",
                    Iterations = SimpleJson.GetInt(item, "iterations", Pbkdf2Iterations),
                    AvatarExt = SimpleJson.GetString(item, "avatarExt"),
                    AvatarVersion = SimpleJson.GetLong(item, "avatarVersion", 0),
                    CreatedAt = SimpleJson.GetString(item, "createdAt") ?? ""
                };
                if (!string.IsNullOrEmpty(u.Id) && !string.IsNullOrEmpty(u.Email))
                {
                    list.Add(u);
                }
            }
            return list;
        }

        private static void SaveUsersLocked(string baseDir, List<UserRecord> users)
        {
            EnsureDirectories(baseDir);
            string usersFile = Path.Combine(Path.Combine(baseDir, "data"), "users.json");
            StringBuilder sb = new StringBuilder();
            sb.Append("{\"users\":[");
            for (int i = 0; i < users.Count; i++)
            {
                UserRecord u = users[i];
                if (i > 0) sb.Append(",");
                sb.Append("{");
                sb.AppendFormat("\"id\":\"{0}\",", EscapeJsonString(u.Id));
                sb.AppendFormat("\"email\":\"{0}\",", EscapeJsonString(u.Email));
                sb.AppendFormat("\"displayName\":\"{0}\",", EscapeJsonString(u.DisplayName));
                sb.AppendFormat("\"passwordHash\":\"{0}\",", EscapeJsonString(u.PasswordHash));
                sb.AppendFormat("\"salt\":\"{0}\",", EscapeJsonString(u.Salt));
                sb.AppendFormat("\"iterations\":{0},", u.Iterations);
                if (string.IsNullOrEmpty(u.AvatarExt))
                {
                    sb.Append("\"avatarExt\":null,");
                }
                else
                {
                    sb.AppendFormat("\"avatarExt\":\"{0}\",", EscapeJsonString(u.AvatarExt));
                }
                sb.AppendFormat("\"avatarVersion\":{0},", u.AvatarVersion);
                sb.AppendFormat("\"createdAt\":\"{0}\"", EscapeJsonString(u.CreatedAt));
                sb.Append("}");
            }
            sb.Append("]}");
            AtomicWriteText(usersFile, sb.ToString());
        }

        private static void EnsureSessionsLoadedLocked(string baseDir)
        {
            if (_sessionsLoaded) return;
            _sessionsLoaded = true;
            try
            {
                string sessionsFile = Path.Combine(Path.Combine(baseDir, "data"), "sessions.json");
                if (!File.Exists(sessionsFile)) return;
                string raw = File.ReadAllText(sessionsFile, Encoding.UTF8);
                Dictionary<string, object> root = SimpleJson.ParseObject(raw);
                if (root == null) return;
                object sessObj;
                if (!root.TryGetValue("sessions", out sessObj)) return;
                List<object> arr = sessObj as List<object>;
                if (arr == null) return;
                DateTime now = DateTime.UtcNow;
                for (int i = 0; i < arr.Count; i++)
                {
                    Dictionary<string, object> item = arr[i] as Dictionary<string, object>;
                    if (item == null) continue;
                    string tokenHash = SimpleJson.GetString(item, "tokenHash");
                    string userId = SimpleJson.GetString(item, "userId");
                    string createdAt = SimpleJson.GetString(item, "createdAt") ?? "";
                    string expiresStr = SimpleJson.GetString(item, "expiresAt") ?? "";
                    DateTime exp;
                    if (!string.IsNullOrEmpty(tokenHash) && !string.IsNullOrEmpty(userId) &&
                        DateTime.TryParse(expiresStr, CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out exp))
                    {
                        if (exp > now)
                        {
                            _sessionCache[tokenHash] = new SessionRecord
                            {
                                TokenHash = tokenHash,
                                UserId = userId,
                                CreatedAt = createdAt,
                                ExpiresAtUtc = exp
                            };
                        }
                    }
                }
            }
            catch (Exception ex)
            {
                Log("Erro ao carregar sessions.json: " + ex.Message);
            }
        }

        private static void SaveSessionsLocked(string baseDir)
        {
            EnsureDirectories(baseDir);
            string sessionsFile = Path.Combine(Path.Combine(baseDir, "data"), "sessions.json");
            StringBuilder sb = new StringBuilder();
            sb.Append("{\"sessions\":[");
            bool first = true;
            DateTime now = DateTime.UtcNow;
            foreach (KeyValuePair<string, SessionRecord> kv in _sessionCache)
            {
                if (kv.Value.ExpiresAtUtc <= now) continue;
                if (!first) sb.Append(",");
                first = false;
                sb.Append("{");
                sb.AppendFormat("\"tokenHash\":\"{0}\",", EscapeJsonString(kv.Value.TokenHash));
                sb.AppendFormat("\"userId\":\"{0}\",", EscapeJsonString(kv.Value.UserId));
                sb.AppendFormat("\"createdAt\":\"{0}\",", EscapeJsonString(kv.Value.CreatedAt));
                sb.AppendFormat("\"expiresAt\":\"{0}\"", EscapeJsonString(kv.Value.ExpiresAtUtc.ToString("o")));
                sb.Append("}");
            }
            sb.Append("]}");
            AtomicWriteText(sessionsFile, sb.ToString());
        }

        private static string CreateSessionForUser(string userId, string baseDir)
        {
            string rawToken = GenerateRandomHex(32); // 32 bytes aleatórios (64 hex chars)
            string tokenHash = ComputeSha256Hex(rawToken);
            DateTime now = DateTime.UtcNow;
            SessionRecord rec = new SessionRecord
            {
                TokenHash = tokenHash,
                UserId = userId,
                CreatedAt = now.ToString("o"),
                ExpiresAtUtc = now.Add(SessionTtl)
            };
            lock (_sessionsLock)
            {
                EnsureSessionsLoadedLocked(baseDir);
                _sessionCache[tokenHash] = rec;
                SaveSessionsLocked(baseDir);
            }
            return rawToken;
        }

        private static void SetSessionCookie(HttpListenerResponse res, string rawToken)
        {
            string cookieVal = string.Format(
                "sonora_session={0}; HttpOnly; SameSite=Strict; Path=/; Max-Age={1}",
                rawToken,
                (int)SessionTtl.TotalSeconds
            );
            res.Headers.Add("Set-Cookie", cookieVal);
        }

        private static void ClearSessionCookie(HttpListenerResponse res)
        {
            res.Headers.Add("Set-Cookie", "sonora_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT");
        }

        private static string ExtractSessionToken(HttpListenerRequest req)
        {
            if (req == null) return null;
            string cookieHeader = req.Headers["Cookie"];
            if (string.IsNullOrEmpty(cookieHeader)) return null;
            string[] parts = cookieHeader.Split(';');
            for (int i = 0; i < parts.Length; i++)
            {
                string part = parts[i].Trim();
                int eq = part.IndexOf('=');
                if (eq > 0)
                {
                    string name = part.Substring(0, eq).Trim();
                    if (name.Equals("sonora_session", StringComparison.Ordinal))
                    {
                        string val = part.Substring(eq + 1).Trim();
                        if (val.Length >= 32 && val.Length <= 128)
                        {
                            return val;
                        }
                    }
                }
            }
            return null;
        }

        private static UserRecord GetAuthenticatedUser(HttpListenerRequest req, string baseDir)
        {
            string rawToken = ExtractSessionToken(req);
            if (string.IsNullOrEmpty(rawToken)) return null;
            string tokenHash = ComputeSha256Hex(rawToken);
            string userId = null;
            lock (_sessionsLock)
            {
                EnsureSessionsLoadedLocked(baseDir);
                SessionRecord sess;
                if (_sessionCache.TryGetValue(tokenHash, out sess))
                {
                    if (sess.ExpiresAtUtc > DateTime.UtcNow)
                    {
                        userId = sess.UserId;
                    }
                    else
                    {
                        _sessionCache.Remove(tokenHash);
                        try { SaveSessionsLocked(baseDir); } catch { }
                    }
                }
            }
            if (string.IsNullOrEmpty(userId)) return null;
            lock (_usersLock)
            {
                List<UserRecord> users = LoadUsersLocked(baseDir);
                for (int i = 0; i < users.Count; i++)
                {
                    if (users[i].Id.Equals(userId, StringComparison.Ordinal))
                    {
                        return users[i];
                    }
                }
            }
            return null;
        }

        private static string FindAvatarFileForUser(string baseDir, UserRecord user, out string foundExt)
        {
            foundExt = null;
            if (user == null || !IsValidUserId(user.Id)) return null;
            string avatarsDir = Path.Combine(Path.Combine(baseDir, "data"), "avatars");
            string canonicalAvatarsDir = Path.GetFullPath(avatarsDir).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar) + Path.DirectorySeparatorChar;

            string[] candidateExts = new string[] { ".png", ".jpg", ".webp" };
            if (!string.IsNullOrEmpty(user.AvatarExt))
            {
                string cand = Path.GetFullPath(Path.Combine(avatarsDir, user.Id + user.AvatarExt));
                if (cand.StartsWith(canonicalAvatarsDir, StringComparison.OrdinalIgnoreCase) && File.Exists(cand))
                {
                    foundExt = user.AvatarExt;
                    return cand;
                }
            }
            for (int i = 0; i < candidateExts.Length; i++)
            {
                string cand = Path.GetFullPath(Path.Combine(avatarsDir, user.Id + candidateExts[i]));
                if (cand.StartsWith(canonicalAvatarsDir, StringComparison.OrdinalIgnoreCase) && File.Exists(cand))
                {
                    foundExt = candidateExts[i];
                    return cand;
                }
            }
            return null;
        }

        private static string BuildUserJson(UserRecord u, string baseDir)
        {
            string avatarUrl = null;
            string foundExt;
            if (!string.IsNullOrEmpty(u.AvatarExt) && FindAvatarFileForUser(baseDir, u, out foundExt) != null)
            {
                long v = u.AvatarVersion > 0 ? u.AvatarVersion : 1;
                avatarUrl = "/api/avatar/" + u.Id + "?v=" + v.ToString(CultureInfo.InvariantCulture);
            }

            StringBuilder sb = new StringBuilder();
            sb.Append("{");
            sb.AppendFormat("\"id\":\"{0}\",", EscapeJsonString(u.Id));
            sb.AppendFormat("\"email\":\"{0}\",", EscapeJsonString(u.Email));
            sb.AppendFormat("\"displayName\":\"{0}\",", EscapeJsonString(u.DisplayName));
            if (avatarUrl == null)
            {
                sb.Append("\"avatarUrl\":null,");
            }
            else
            {
                sb.AppendFormat("\"avatarUrl\":\"{0}\",", EscapeJsonString(avatarUrl));
            }
            sb.AppendFormat("\"createdAt\":\"{0}\"", EscapeJsonString(u.CreatedAt));
            sb.Append("}");
            return sb.ToString();
        }

        private static bool TryReadRequestBytes(HttpListenerRequest req, int maxBytes, out byte[] data, out bool tooLarge)
        {
            data = null;
            tooLarge = false;
            if (req.ContentLength64 > maxBytes)
            {
                tooLarge = true;
                return false;
            }
            try
            {
                using (MemoryStream ms = new MemoryStream())
                {
                    byte[] buf = new byte[16384];
                    int read;
                    int total = 0;
                    while ((read = req.InputStream.Read(buf, 0, buf.Length)) > 0)
                    {
                        total += read;
                        if (total > maxBytes)
                        {
                            tooLarge = true;
                            return false;
                        }
                        ms.Write(buf, 0, read);
                    }
                    data = ms.ToArray();
                    return true;
                }
            }
            catch
            {
                return false;
            }
        }

        private static Dictionary<string, object> ReadAuthJsonBody(HttpListenerContext ctx, out bool failed)
        {
            failed = false;
            byte[] bytes;
            bool tooLarge;
            if (!TryReadRequestBytes(ctx.Request, MaxAuthJsonBytes, out bytes, out tooLarge))
            {
                failed = true;
                WriteAuthJsonResponse(ctx, tooLarge ? 413 : 400, tooLarge
                    ? "{\"ok\":false,\"error\":\"Payload excede limite permitido.\"}"
                    : "{\"ok\":false,\"error\":\"Corpo da requisição inválido.\"}");
                return null;
            }
            string raw = Encoding.UTF8.GetString(bytes).Trim();
            Dictionary<string, object> obj = SimpleJson.ParseObject(raw);
            if (obj == null)
            {
                failed = true;
                WriteAuthJsonResponse(ctx, 400, "{\"ok\":false,\"error\":\"JSON inválido.\"}");
                return null;
            }
            return obj;
        }

        private static bool IsLoginRateLimited(string email)
        {
            if (string.IsNullOrEmpty(email)) return false;
            DateTime cutoff = DateTime.UtcNow.Subtract(LoginWindow);
            lock (_rateLimitLock)
            {
                List<DateTime> list;
                if (!_loginFailures.TryGetValue(email, out list)) return false;
                list.RemoveAll(dt => dt < cutoff);
                if (list.Count == 0)
                {
                    _loginFailures.Remove(email);
                    return false;
                }
                return list.Count >= MaxLoginFailures;
            }
        }

        private static void RecordLoginFailure(string email)
        {
            if (string.IsNullOrEmpty(email)) return;
            DateTime now = DateTime.UtcNow;
            DateTime cutoff = now.Subtract(LoginWindow);
            lock (_rateLimitLock)
            {
                List<DateTime> list;
                if (!_loginFailures.TryGetValue(email, out list))
                {
                    list = new List<DateTime>();
                    _loginFailures[email] = list;
                }
                list.RemoveAll(dt => dt < cutoff);
                list.Add(now);
            }
        }

        private static void ClearLoginFailures(string email)
        {
            if (string.IsNullOrEmpty(email)) return;
            lock (_rateLimitLock)
            {
                _loginFailures.Remove(email);
            }
        }

        private static void HandleAuthCheckEmail(HttpListenerContext ctx, string baseDir)
        {
            if (ctx.Request.HttpMethod != "POST")
            {
                WriteAuthJsonResponse(ctx, 405, "{\"ok\":false,\"error\":\"Method not allowed\"}");
                return;
            }
            if (!IsLocalAuthorizedRequest(ctx.Request))
            {
                WriteAuthJsonResponse(ctx, 403, "{\"ok\":false,\"error\":\"Forbidden\"}");
                return;
            }
            bool failed;
            Dictionary<string, object> body = ReadAuthJsonBody(ctx, out failed);
            if (failed) return;

            string email = SimpleJson.GetString(body, "email") ?? "";
            string normalized;
            string reason;
            string errMsg;
            if (!ValidateEmailFull(email, baseDir, out normalized, out reason, out errMsg))
            {
                WriteAuthJsonResponse(ctx, 200, string.Format(
                    "{{\"ok\":false,\"reason\":\"{0}\",\"error\":\"{1}\"}}",
                    EscapeJsonString(reason),
                    EscapeJsonString(errMsg)
                ));
                return;
            }

            WriteAuthJsonResponse(ctx, 200, "{\"ok\":true}");
        }

        private static void HandleAuthRegister(HttpListenerContext ctx, string baseDir)
        {
            if (ctx.Request.HttpMethod != "POST")
            {
                WriteAuthJsonResponse(ctx, 405, "{\"ok\":false,\"error\":\"Method not allowed\"}");
                return;
            }
            if (!IsLocalAuthorizedRequest(ctx.Request))
            {
                WriteAuthJsonResponse(ctx, 403, "{\"ok\":false,\"error\":\"Forbidden\"}");
                return;
            }
            bool failed;
            Dictionary<string, object> body = ReadAuthJsonBody(ctx, out failed);
            if (failed) return;

            string rawEmail = SimpleJson.GetString(body, "email") ?? "";
            string password = SimpleJson.GetString(body, "password") ?? "";
            string displayName = (SimpleJson.GetString(body, "displayName") ?? "").Trim();

            string normalizedEmail;
            string reason;
            string errMsg;
            if (!ValidateEmailFull(rawEmail, baseDir, out normalizedEmail, out reason, out errMsg))
            {
                WriteAuthJsonResponse(ctx, 400, string.Format(
                    "{{\"ok\":false,\"reason\":\"{0}\",\"error\":\"{1}\"}}",
                    EscapeJsonString(reason),
                    EscapeJsonString(errMsg)
                ));
                return;
            }

            if (!IsValidPassword(password))
            {
                WriteAuthJsonResponse(ctx, 400, "{\"ok\":false,\"reason\":\"password\",\"error\":\"A senha deve ter pelo menos 8 caracteres, com pelo menos 1 letra e 1 dígito.\"}");
                return;
            }

            if (string.IsNullOrEmpty(displayName) || displayName.Length > 80)
            {
                WriteAuthJsonResponse(ctx, 400, "{\"ok\":false,\"reason\":\"displayName\",\"error\":\"Informe um nome de exibição válido (até 80 caracteres).\"}");
                return;
            }

            string hashB64;
            string saltB64;
            int iterations;
            HashPassword(password, out hashB64, out saltB64, out iterations);

            UserRecord newUser = new UserRecord
            {
                Id = "usr_" + GenerateRandomHex(8),
                Email = normalizedEmail,
                DisplayName = displayName,
                PasswordHash = hashB64,
                Salt = saltB64,
                Iterations = iterations,
                AvatarExt = null,
                AvatarVersion = 0,
                CreatedAt = DateTime.UtcNow.ToString("o")
            };

            lock (_usersLock)
            {
                List<UserRecord> users = LoadUsersLocked(baseDir);
                for (int i = 0; i < users.Count; i++)
                {
                    if (users[i].Email.Equals(normalizedEmail, StringComparison.OrdinalIgnoreCase))
                    {
                        WriteAuthJsonResponse(ctx, 409, "{\"ok\":false,\"reason\":\"exists\",\"error\":\"Este e-mail já está cadastrado.\"}");
                        return;
                    }
                }
                users.Add(newUser);
                SaveUsersLocked(baseDir, users);
            }

            string rawToken = CreateSessionForUser(newUser.Id, baseDir);
            SetSessionCookie(ctx.Response, rawToken);
            string userJson = BuildUserJson(newUser, baseDir);
            WriteAuthJsonResponse(ctx, 201, "{\"ok\":true,\"user\":" + userJson + "}");
        }

        private static void HandleAuthLogin(HttpListenerContext ctx, string baseDir)
        {
            if (ctx.Request.HttpMethod != "POST")
            {
                WriteAuthJsonResponse(ctx, 405, "{\"ok\":false,\"error\":\"Method not allowed\"}");
                return;
            }
            if (!IsLocalAuthorizedRequest(ctx.Request))
            {
                WriteAuthJsonResponse(ctx, 403, "{\"ok\":false,\"error\":\"Forbidden\"}");
                return;
            }
            bool failed;
            Dictionary<string, object> body = ReadAuthJsonBody(ctx, out failed);
            if (failed) return;

            string email = (SimpleJson.GetString(body, "email") ?? "").Trim().ToLowerInvariant();
            string password = SimpleJson.GetString(body, "password") ?? "";

            if (string.IsNullOrEmpty(email) || string.IsNullOrEmpty(password))
            {
                WriteAuthJsonResponse(ctx, 401, "{\"ok\":false,\"error\":\"E-mail ou senha inválidos.\"}");
                return;
            }

            if (IsLoginRateLimited(email))
            {
                ctx.Response.Headers["Retry-After"] = "300";
                WriteAuthJsonResponse(ctx, 429, "{\"ok\":false,\"error\":\"Muitas tentativas de login falharam. Tente novamente em alguns minutos.\"}");
                return;
            }

            UserRecord matched = null;
            lock (_usersLock)
            {
                List<UserRecord> users = LoadUsersLocked(baseDir);
                for (int i = 0; i < users.Count; i++)
                {
                    if (users[i].Email.Equals(email, StringComparison.OrdinalIgnoreCase))
                    {
                        matched = users[i];
                        break;
                    }
                }
            }

            bool ok = false;
            if (matched != null)
            {
                ok = VerifyPassword(password, matched.PasswordHash, matched.Salt, matched.Iterations);
            }
            else
            {
                DummyPasswordWork(password);
            }

            if (!ok)
            {
                RecordLoginFailure(email);
                WriteAuthJsonResponse(ctx, 401, "{\"ok\":false,\"error\":\"E-mail ou senha inválidos.\"}");
                return;
            }

            ClearLoginFailures(email);
            string rawToken = CreateSessionForUser(matched.Id, baseDir);
            SetSessionCookie(ctx.Response, rawToken);
            string userJson = BuildUserJson(matched, baseDir);
            WriteAuthJsonResponse(ctx, 200, "{\"ok\":true,\"user\":" + userJson + "}");
        }

        private static void HandleAuthLogout(HttpListenerContext ctx, string baseDir)
        {
            if (ctx.Request.HttpMethod != "POST")
            {
                WriteAuthJsonResponse(ctx, 405, "{\"ok\":false,\"error\":\"Method not allowed\"}");
                return;
            }
            if (!IsLocalAuthorizedRequest(ctx.Request))
            {
                WriteAuthJsonResponse(ctx, 403, "{\"ok\":false,\"error\":\"Forbidden\"}");
                return;
            }
            string rawToken = ExtractSessionToken(ctx.Request);
            if (!string.IsNullOrEmpty(rawToken))
            {
                string tokenHash = ComputeSha256Hex(rawToken);
                lock (_sessionsLock)
                {
                    EnsureSessionsLoadedLocked(baseDir);
                    if (_sessionCache.Remove(tokenHash))
                    {
                        try { SaveSessionsLocked(baseDir); } catch { }
                    }
                }
            }
            ClearSessionCookie(ctx.Response);
            WriteAuthJsonResponse(ctx, 200, "{\"ok\":true}");
        }

        private static void HandleAuthSession(HttpListenerContext ctx, string baseDir)
        {
            if (ctx.Request.HttpMethod != "GET" && ctx.Request.HttpMethod != "HEAD")
            {
                WriteAuthJsonResponse(ctx, 405, "{\"ok\":false,\"error\":\"Method not allowed\"}");
                return;
            }
            if (!IsLocalAuthorizedRequest(ctx.Request))
            {
                WriteAuthJsonResponse(ctx, 403, "{\"ok\":false,\"error\":\"Forbidden\"}");
                return;
            }
            UserRecord user = GetAuthenticatedUser(ctx.Request, baseDir);
            if (user == null)
            {
                WriteAuthJsonResponse(ctx, 401, "{\"ok\":false,\"error\":\"Sessão inexistente ou expirada.\"}");
                return;
            }
            string userJson = BuildUserJson(user, baseDir);
            WriteAuthJsonResponse(ctx, 200, "{\"ok\":true,\"user\":" + userJson + "}");
        }

        private static void HandleAuthProfile(HttpListenerContext ctx, string baseDir)
        {
            if (ctx.Request.HttpMethod != "PATCH")
            {
                WriteAuthJsonResponse(ctx, 405, "{\"ok\":false,\"error\":\"Method not allowed\"}");
                return;
            }
            if (!IsLocalAuthorizedRequest(ctx.Request))
            {
                WriteAuthJsonResponse(ctx, 403, "{\"ok\":false,\"error\":\"Forbidden\"}");
                return;
            }
            UserRecord sessionUser = GetAuthenticatedUser(ctx.Request, baseDir);
            if (sessionUser == null)
            {
                WriteAuthJsonResponse(ctx, 401, "{\"ok\":false,\"error\":\"Não autenticado.\"}");
                return;
            }

            bool failed;
            Dictionary<string, object> body = ReadAuthJsonBody(ctx, out failed);
            if (failed) return;

            string displayName = (SimpleJson.GetString(body, "displayName") ?? "").Trim();
            if (string.IsNullOrEmpty(displayName) || displayName.Length > 80)
            {
                WriteAuthJsonResponse(ctx, 400, "{\"ok\":false,\"error\":\"Informe um nome de exibição válido (até 80 caracteres).\"}");
                return;
            }

            UserRecord updated = null;
            lock (_usersLock)
            {
                List<UserRecord> users = LoadUsersLocked(baseDir);
                for (int i = 0; i < users.Count; i++)
                {
                    if (users[i].Id.Equals(sessionUser.Id, StringComparison.Ordinal))
                    {
                        users[i].DisplayName = displayName;
                        updated = users[i];
                        break;
                    }
                }
                if (updated != null)
                {
                    SaveUsersLocked(baseDir, users);
                }
            }

            if (updated == null)
            {
                WriteAuthJsonResponse(ctx, 404, "{\"ok\":false,\"error\":\"Usuário não encontrado.\"}");
                return;
            }

            WriteAuthJsonResponse(ctx, 200, "{\"ok\":true,\"user\":" + BuildUserJson(updated, baseDir) + "}");
        }

        private static void HandleAuthPassword(HttpListenerContext ctx, string baseDir)
        {
            if (ctx.Request.HttpMethod != "POST")
            {
                WriteAuthJsonResponse(ctx, 405, "{\"ok\":false,\"error\":\"Method not allowed\"}");
                return;
            }
            if (!IsLocalAuthorizedRequest(ctx.Request))
            {
                WriteAuthJsonResponse(ctx, 403, "{\"ok\":false,\"error\":\"Forbidden\"}");
                return;
            }
            UserRecord sessionUser = GetAuthenticatedUser(ctx.Request, baseDir);
            if (sessionUser == null)
            {
                WriteAuthJsonResponse(ctx, 401, "{\"ok\":false,\"error\":\"Não autenticado.\"}");
                return;
            }

            bool failed;
            Dictionary<string, object> body = ReadAuthJsonBody(ctx, out failed);
            if (failed) return;

            string currentPwd = SimpleJson.GetString(body, "current") ?? "";
            string newPwd = SimpleJson.GetString(body, "new") ?? "";

            if (!VerifyPassword(currentPwd, sessionUser.PasswordHash, sessionUser.Salt, sessionUser.Iterations))
            {
                WriteAuthJsonResponse(ctx, 401, "{\"ok\":false,\"error\":\"Senha atual incorreta.\"}");
                return;
            }

            if (!IsValidPassword(newPwd))
            {
                WriteAuthJsonResponse(ctx, 400, "{\"ok\":false,\"reason\":\"password\",\"error\":\"A nova senha deve ter pelo menos 8 caracteres, com pelo menos 1 letra e 1 dígito.\"}");
                return;
            }

            string newHash;
            string newSalt;
            int newIters;
            HashPassword(newPwd, out newHash, out newSalt, out newIters);

            UserRecord updated = null;
            lock (_usersLock)
            {
                List<UserRecord> users = LoadUsersLocked(baseDir);
                for (int i = 0; i < users.Count; i++)
                {
                    if (users[i].Id.Equals(sessionUser.Id, StringComparison.Ordinal))
                    {
                        users[i].PasswordHash = newHash;
                        users[i].Salt = newSalt;
                        users[i].Iterations = newIters;
                        updated = users[i];
                        break;
                    }
                }
                if (updated != null)
                {
                    SaveUsersLocked(baseDir, users);
                }
            }

            if (updated == null)
            {
                WriteAuthJsonResponse(ctx, 404, "{\"ok\":false,\"error\":\"Usuário não encontrado.\"}");
                return;
            }

            WriteAuthJsonResponse(ctx, 200, "{\"ok\":true,\"user\":" + BuildUserJson(updated, baseDir) + "}");
        }

        private static void DeleteUserAvatarsOnDisk(string baseDir, string userId)
        {
            if (!IsValidUserId(userId)) return;
            string avatarsDir = Path.Combine(Path.Combine(baseDir, "data"), "avatars");
            string canonicalAvatarsDir = Path.GetFullPath(avatarsDir).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar) + Path.DirectorySeparatorChar;
            string[] exts = new string[] { ".png", ".jpg", ".webp" };
            for (int i = 0; i < exts.Length; i++)
            {
                string cand = Path.GetFullPath(Path.Combine(avatarsDir, userId + exts[i]));
                if (cand.StartsWith(canonicalAvatarsDir, StringComparison.OrdinalIgnoreCase) && File.Exists(cand))
                {
                    try { File.Delete(cand); } catch { }
                }
            }
        }

        private static void HandleAuthAccountDelete(HttpListenerContext ctx, string baseDir)
        {
            if (ctx.Request.HttpMethod != "DELETE")
            {
                WriteAuthJsonResponse(ctx, 405, "{\"ok\":false,\"error\":\"Method not allowed\"}");
                return;
            }
            if (!IsLocalAuthorizedRequest(ctx.Request))
            {
                WriteAuthJsonResponse(ctx, 403, "{\"ok\":false,\"error\":\"Forbidden\"}");
                return;
            }
            UserRecord sessionUser = GetAuthenticatedUser(ctx.Request, baseDir);
            if (sessionUser == null)
            {
                WriteAuthJsonResponse(ctx, 401, "{\"ok\":false,\"error\":\"Não autenticado.\"}");
                return;
            }

            bool failed;
            Dictionary<string, object> body = ReadAuthJsonBody(ctx, out failed);
            if (failed) return;

            string password = SimpleJson.GetString(body, "password") ?? "";
            if (!VerifyPassword(password, sessionUser.PasswordHash, sessionUser.Salt, sessionUser.Iterations))
            {
                WriteAuthJsonResponse(ctx, 401, "{\"ok\":false,\"error\":\"Senha incorreta.\"}");
                return;
            }

            string userId = sessionUser.Id;
            lock (_usersLock)
            {
                List<UserRecord> users = LoadUsersLocked(baseDir);
                users.RemoveAll(u => u.Id.Equals(userId, StringComparison.Ordinal));
                SaveUsersLocked(baseDir, users);
            }

            lock (_sessionsLock)
            {
                EnsureSessionsLoadedLocked(baseDir);
                List<string> toRemove = new List<string>();
                foreach (KeyValuePair<string, SessionRecord> kv in _sessionCache)
                {
                    if (kv.Value.UserId.Equals(userId, StringComparison.Ordinal))
                    {
                        toRemove.Add(kv.Key);
                    }
                }
                for (int i = 0; i < toRemove.Count; i++)
                {
                    _sessionCache.Remove(toRemove[i]);
                }
                try { SaveSessionsLocked(baseDir); } catch { }
            }

            DeleteUserAvatarsOnDisk(baseDir, userId);

            if (IsValidUserId(userId))
            {
                string usersDir = Path.Combine(Path.Combine(baseDir, "data"), "users");
                string canonicalUsersDir = Path.GetFullPath(usersDir).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar) + Path.DirectorySeparatorChar;
                string userFolder = Path.GetFullPath(Path.Combine(usersDir, userId));
                if (userFolder.StartsWith(canonicalUsersDir, StringComparison.OrdinalIgnoreCase) && Directory.Exists(userFolder))
                {
                    try { Directory.Delete(userFolder, true); } catch { }
                }
            }

            ClearSessionCookie(ctx.Response);
            WriteAuthJsonResponse(ctx, 200, "{\"ok\":true}");
        }

        private static string DetectAndValidateAvatarFormat(string contentTypeHeader, byte[] data)
        {
            if (string.IsNullOrEmpty(contentTypeHeader) || data == null || data.Length < 12) return null;
            string ct = contentTypeHeader.Split(';')[0].Trim().ToLowerInvariant();

            if (ct == "image/png")
            {
                if (data.Length >= 8 &&
                    data[0] == 0x89 && data[1] == 0x50 && data[2] == 0x4E && data[3] == 0x47 &&
                    data[4] == 0x0D && data[5] == 0x0A && data[6] == 0x1A && data[7] == 0x0A)
                {
                    return ".png";
                }
                return null;
            }
            if (ct == "image/jpeg")
            {
                if (data.Length >= 3 && data[0] == 0xFF && data[1] == 0xD8 && data[2] == 0xFF)
                {
                    return ".jpg";
                }
                return null;
            }
            if (ct == "image/webp")
            {
                if (data.Length >= 12 &&
                    data[0] == 0x52 && data[1] == 0x49 && data[2] == 0x46 && data[3] == 0x46 &&
                    data[8] == 0x57 && data[9] == 0x45 && data[10] == 0x42 && data[11] == 0x50)
                {
                    return ".webp";
                }
                return null;
            }
            return null;
        }

        private static void HandleAuthAvatar(HttpListenerContext ctx, string baseDir)
        {
            if (ctx.Request.HttpMethod != "POST" && ctx.Request.HttpMethod != "DELETE")
            {
                WriteAuthJsonResponse(ctx, 405, "{\"ok\":false,\"error\":\"Method not allowed\"}");
                return;
            }
            if (!IsLocalAuthorizedRequest(ctx.Request))
            {
                WriteAuthJsonResponse(ctx, 403, "{\"ok\":false,\"error\":\"Forbidden\"}");
                return;
            }
            UserRecord sessionUser = GetAuthenticatedUser(ctx.Request, baseDir);
            if (sessionUser == null)
            {
                WriteAuthJsonResponse(ctx, 401, "{\"ok\":false,\"error\":\"Não autenticado.\"}");
                return;
            }

            if (ctx.Request.HttpMethod == "DELETE")
            {
                DeleteUserAvatarsOnDisk(baseDir, sessionUser.Id);
                UserRecord updated = null;
                lock (_usersLock)
                {
                    List<UserRecord> users = LoadUsersLocked(baseDir);
                    for (int i = 0; i < users.Count; i++)
                    {
                        if (users[i].Id.Equals(sessionUser.Id, StringComparison.Ordinal))
                        {
                            users[i].AvatarExt = null;
                            users[i].AvatarVersion = 0;
                            updated = users[i];
                            break;
                        }
                    }
                    if (updated != null) SaveUsersLocked(baseDir, users);
                }
                if (updated == null)
                {
                    WriteAuthJsonResponse(ctx, 404, "{\"ok\":false,\"error\":\"Usuário não encontrado.\"}");
                    return;
                }
                WriteAuthJsonResponse(ctx, 200, "{\"ok\":true,\"user\":" + BuildUserJson(updated, baseDir) + "}");
                return;
            }

            // POST /api/auth/avatar
            byte[] imgBytes;
            bool tooLarge;
            if (!TryReadRequestBytes(ctx.Request, MaxAvatarBytes, out imgBytes, out tooLarge))
            {
                WriteAuthJsonResponse(ctx, tooLarge ? 413 : 400, tooLarge
                    ? "{\"ok\":false,\"error\":\"Imagem excede o limite de 2 MB.\"}"
                    : "{\"ok\":false,\"error\":\"Falha ao ler imagem enviada.\"}");
                return;
            }

            string ext = DetectAndValidateAvatarFormat(ctx.Request.ContentType, imgBytes);
            if (ext == null)
            {
                WriteAuthJsonResponse(ctx, 400, "{\"ok\":false,\"error\":\"Formato de imagem inválido. Envie PNG, JPEG ou WebP válido.\"}");
                return;
            }

            EnsureDirectories(baseDir);
            if (!IsValidUserId(sessionUser.Id))
            {
                WriteAuthJsonResponse(ctx, 403, "{\"ok\":false,\"error\":\"Forbidden\"}");
                return;
            }

            string avatarsDir = Path.Combine(Path.Combine(baseDir, "data"), "avatars");
            string canonicalAvatarsDir = Path.GetFullPath(avatarsDir).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar) + Path.DirectorySeparatorChar;
            string destPath = Path.GetFullPath(Path.Combine(avatarsDir, sessionUser.Id + ext));
            if (!destPath.StartsWith(canonicalAvatarsDir, StringComparison.OrdinalIgnoreCase))
            {
                WriteAuthJsonResponse(ctx, 403, "{\"ok\":false,\"error\":\"Forbidden\"}");
                return;
            }

            string tmpFile = destPath + "." + Guid.NewGuid().ToString("N") + ".tmp";
            try
            {
                using (FileStream fs = new FileStream(tmpFile, FileMode.Create, FileAccess.Write, FileShare.None, 8192, FileOptions.WriteThrough))
                {
                    fs.Write(imgBytes, 0, imgBytes.Length);
                    fs.Flush(true);
                }
                // Remove extensões antigas diferentes
                string[] allExts = new string[] { ".png", ".jpg", ".webp" };
                for (int i = 0; i < allExts.Length; i++)
                {
                    if (!allExts[i].Equals(ext, StringComparison.OrdinalIgnoreCase))
                    {
                        string oldPath = Path.GetFullPath(Path.Combine(avatarsDir, sessionUser.Id + allExts[i]));
                        if (oldPath.StartsWith(canonicalAvatarsDir, StringComparison.OrdinalIgnoreCase) && File.Exists(oldPath))
                        {
                            try { File.Delete(oldPath); } catch { }
                        }
                    }
                }
                File.Copy(tmpFile, destPath, true);
                try { File.Delete(tmpFile); } catch { }
            }
            catch (Exception ex)
            {
                try { if (File.Exists(tmpFile)) File.Delete(tmpFile); } catch { }
                Log("Erro ao gravar avatar: " + ex.Message);
                WriteAuthJsonResponse(ctx, 500, "{\"ok\":false,\"error\":\"Erro ao salvar avatar.\"}");
                return;
            }

            long version = GetUnixTimeMs();
            UserRecord savedUser = null;
            lock (_usersLock)
            {
                List<UserRecord> users = LoadUsersLocked(baseDir);
                for (int i = 0; i < users.Count; i++)
                {
                    if (users[i].Id.Equals(sessionUser.Id, StringComparison.Ordinal))
                    {
                        users[i].AvatarExt = ext;
                        users[i].AvatarVersion = version;
                        savedUser = users[i];
                        break;
                    }
                }
                if (savedUser != null) SaveUsersLocked(baseDir, users);
            }

            if (savedUser == null)
            {
                WriteAuthJsonResponse(ctx, 404, "{\"ok\":false,\"error\":\"Usuário não encontrado.\"}");
                return;
            }

            WriteAuthJsonResponse(ctx, 200, "{\"ok\":true,\"user\":" + BuildUserJson(savedUser, baseDir) + "}");
        }

        private static void HandleServeAvatar(HttpListenerContext ctx, string baseDir, string rawId)
        {
            if (ctx.Request.HttpMethod != "GET" && ctx.Request.HttpMethod != "HEAD")
            {
                ctx.Response.StatusCode = 405;
                ctx.Response.Close();
                return;
            }
            if (!IsLocalAuthorizedRequest(ctx.Request))
            {
                ctx.Response.StatusCode = 403;
                ctx.Response.Close();
                return;
            }
            if (!IsValidUserId(rawId))
            {
                ctx.Response.StatusCode = 403;
                ctx.Response.Close();
                return;
            }

            string avatarsDir = Path.Combine(Path.Combine(baseDir, "data"), "avatars");
            string canonicalAvatarsDir = Path.GetFullPath(avatarsDir).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar) + Path.DirectorySeparatorChar;

            string[] exts = new string[] { ".png", ".jpg", ".webp" };
            string foundPath = null;
            string foundExt = null;
            for (int i = 0; i < exts.Length; i++)
            {
                string cand = Path.GetFullPath(Path.Combine(avatarsDir, rawId + exts[i]));
                if (!cand.StartsWith(canonicalAvatarsDir, StringComparison.OrdinalIgnoreCase))
                {
                    ctx.Response.StatusCode = 403;
                    ctx.Response.Close();
                    return;
                }
                if (File.Exists(cand))
                {
                    foundPath = cand;
                    foundExt = exts[i];
                    break;
                }
            }

            if (foundPath == null)
            {
                ctx.Response.StatusCode = 404;
                ctx.Response.Close();
                return;
            }

            FileInfo fi = new FileInfo(foundPath);
            ctx.Response.StatusCode = 200;
            ctx.Response.ContentType = GetMimeType(foundExt);
            ctx.Response.Headers["X-Content-Type-Options"] = "nosniff";
            ctx.Response.Headers["Cache-Control"] = "no-cache";
            ctx.Response.ContentLength64 = fi.Length;

            if (ctx.Request.HttpMethod != "HEAD" && fi.Length > 0)
            {
                using (FileStream fs = new FileStream(foundPath, FileMode.Open, FileAccess.Read, FileShare.Read))
                {
                    byte[] buf = new byte[32768];
                    int r;
                    while ((r = fs.Read(buf, 0, buf.Length)) > 0)
                    {
                        ctx.Response.OutputStream.Write(buf, 0, r);
                    }
                }
            }
            ctx.Response.Close();
        }

        private static void HandleRequest(HttpListenerContext ctx, string baseDir)
        {
            try
            {
                if (ctx.Request.HttpMethod == "OPTIONS")
                {
                    ctx.Response.StatusCode = 204;
                    string reqOrigin = ctx.Request.Headers["Origin"];
                    if (!string.IsNullOrEmpty(reqOrigin) && IsLocalOriginValue(reqOrigin))
                    {
                        AddAuthSecurityHeaders(ctx);
                    }
                    else
                    {
                        AddCorsHeaders(ctx.Response);
                    }
                    ctx.Response.Close();
                    return;
                }

                string rawPath = ctx.Request.Url.AbsolutePath;
                string decodedPath = Uri.UnescapeDataString(rawPath).TrimStart('/', '\\');

                // Cancela shutdown pendente em caso de reload / navegação / chamada de API local
                if (!decodedPath.Equals("shutdown", StringComparison.OrdinalIgnoreCase) &&
                    (string.IsNullOrEmpty(decodedPath) ||
                     decodedPath.Equals("index.html", StringComparison.OrdinalIgnoreCase) ||
                     decodedPath.Equals("heartbeat", StringComparison.OrdinalIgnoreCase) ||
                     decodedPath.StartsWith("api/", StringComparison.OrdinalIgnoreCase)))
                {
                    if (IsLocalAuthorizedRequest(ctx.Request))
                    {
                        Interlocked.Increment(ref _shutdownEpoch);
                    }
                }

                // Endpoints de Autenticação e Contas (/api/auth/*)
                if (decodedPath.Equals("api/auth/check-email", StringComparison.OrdinalIgnoreCase))
                {
                    HandleAuthCheckEmail(ctx, baseDir);
                    return;
                }
                if (decodedPath.Equals("api/auth/register", StringComparison.OrdinalIgnoreCase))
                {
                    HandleAuthRegister(ctx, baseDir);
                    return;
                }
                if (decodedPath.Equals("api/auth/login", StringComparison.OrdinalIgnoreCase))
                {
                    HandleAuthLogin(ctx, baseDir);
                    return;
                }
                if (decodedPath.Equals("api/auth/logout", StringComparison.OrdinalIgnoreCase))
                {
                    HandleAuthLogout(ctx, baseDir);
                    return;
                }
                if (decodedPath.Equals("api/auth/session", StringComparison.OrdinalIgnoreCase))
                {
                    HandleAuthSession(ctx, baseDir);
                    return;
                }
                if (decodedPath.Equals("api/auth/profile", StringComparison.OrdinalIgnoreCase))
                {
                    HandleAuthProfile(ctx, baseDir);
                    return;
                }
                if (decodedPath.Equals("api/auth/password", StringComparison.OrdinalIgnoreCase))
                {
                    HandleAuthPassword(ctx, baseDir);
                    return;
                }
                if (decodedPath.Equals("api/auth/account", StringComparison.OrdinalIgnoreCase))
                {
                    HandleAuthAccountDelete(ctx, baseDir);
                    return;
                }
                if (decodedPath.Equals("api/auth/avatar", StringComparison.OrdinalIgnoreCase))
                {
                    HandleAuthAvatar(ctx, baseDir);
                    return;
                }
                if (decodedPath.StartsWith("api/avatar/", StringComparison.OrdinalIgnoreCase))
                {
                    string avatarId = decodedPath.Substring("api/avatar/".Length);
                    HandleServeAvatar(ctx, baseDir, avatarId);
                    return;
                }

                // Banco de Dados Persistente de Usuários e Músicas (/api/db/state)
                if (decodedPath.Equals("api/db/state", StringComparison.OrdinalIgnoreCase))
                {
                    HandleDbState(ctx, baseDir);
                    return;
                }

                // Lista de Músicas Baixadas em Disco (/api/db/downloads)
                if (decodedPath.Equals("api/db/downloads", StringComparison.OrdinalIgnoreCase))
                {
                    HandleDbDownloads(ctx, baseDir);
                    return;
                }

                // Motor de Download de Músicas (/api/download)
                if (decodedPath.Equals("api/download", StringComparison.OrdinalIgnoreCase))
                {
                    HandleDownloadTrack(ctx, baseDir);
                    return;
                }

                // Endpoint de busca dinâmica de videoIds no YouTube
                if (decodedPath.Equals("api/yt-search", StringComparison.OrdinalIgnoreCase))
                {
                    HandleYoutubeSearch(ctx);
                    return;
                }

                // Endpoint de proxy para catálogo da Deezer (MP3 + Capas HD + Fotos de Artistas)
                if (decodedPath.Equals("api/deezer", StringComparison.OrdinalIgnoreCase))
                {
                    HandleDeezerProxy(ctx);
                    return;
                }

                // Endpoint de proxy de streams de áudio e imagens (elimina CORS Media Tainting no Web Audio API)
                if (decodedPath.Equals("api/proxy-media", StringComparison.OrdinalIgnoreCase))
                {
                    HandleMediaProxy(ctx);
                    return;
                }

                // Heartbeat / ping de integridade
                if (decodedPath.Equals("heartbeat", StringComparison.OrdinalIgnoreCase))
                {
                    ctx.Response.StatusCode = 200;
                    AddCorsHeaders(ctx.Response);
                    ctx.Response.ContentType = "text/plain; charset=utf-8";
                    byte[] hbBytes = Encoding.UTF8.GetBytes("pong");
                    ctx.Response.ContentLength64 = hbBytes.Length;
                    ctx.Response.OutputStream.Write(hbBytes, 0, hbBytes.Length);
                    ctx.Response.Close();
                    return;
                }

                // Health check
                if (decodedPath.Equals("health", StringComparison.OrdinalIgnoreCase))
                {
                    ctx.Response.StatusCode = 200;
                    AddCorsHeaders(ctx.Response);
                    ctx.Response.ContentType = "text/plain; charset=utf-8";
                    byte[] okBytes = Encoding.UTF8.GetBytes("OK");
                    ctx.Response.ContentLength64 = okBytes.Length;
                    if (ctx.Request.HttpMethod == "GET")
                    {
                        ctx.Response.OutputStream.Write(okBytes, 0, okBytes.Length);
                    }
                    ctx.Response.Close();
                    return;
                }

                // Shutdown explícito e limpo do servidor local [SEC-02]
                if (decodedPath.Equals("shutdown", StringComparison.OrdinalIgnoreCase))
                {
                    if (ctx.Request.HttpMethod != "POST")
                    {
                        ctx.Response.StatusCode = 405;
                        ctx.Response.Close();
                        return;
                    }
                    if (!IsLocalAuthorizedRequest(ctx.Request))
                    {
                        ctx.Response.StatusCode = 403;
                        ctx.Response.Close();
                        return;
                    }
                    string graceStr = GetQueryParam(ctx.Request.Url.Query, "grace");
                    if (!string.IsNullOrEmpty(graceStr))
                    {
                        int graceMs;
                        if (!int.TryParse(graceStr.Trim(), out graceMs))
                        {
                            ctx.Response.StatusCode = 400;
                            AddCorsHeaders(ctx.Response);
                            ctx.Response.ContentType = "text/plain; charset=utf-8";
                            byte[] errBytes = Encoding.UTF8.GetBytes("invalid_grace");
                            ctx.Response.ContentLength64 = errBytes.Length;
                            ctx.Response.OutputStream.Write(errBytes, 0, errBytes.Length);
                            ctx.Response.Close();
                            return;
                        }
                        if (graceMs < 500) graceMs = 500;
                        if (graceMs > 5000) graceMs = 5000;

                        long scheduledEpoch = Interlocked.Increment(ref _shutdownEpoch);
                        Log("Shutdown agendado via /shutdown?grace=" + graceMs + "ms (epoch=" + scheduledEpoch + ").");

                        ctx.Response.StatusCode = 200;
                        AddCorsHeaders(ctx.Response);
                        ctx.Response.ContentType = "text/plain; charset=utf-8";
                        byte[] schedBytes = Encoding.UTF8.GetBytes("shutdown_scheduled");
                        ctx.Response.ContentLength64 = schedBytes.Length;
                        ctx.Response.OutputStream.Write(schedBytes, 0, schedBytes.Length);
                        ctx.Response.Close();

                        Thread t = new Thread(() =>
                        {
                            Thread.Sleep(graceMs);
                            if (Interlocked.Read(ref _shutdownEpoch) == scheduledEpoch)
                            {
                                Log("Shutdown agendado efetivado após " + graceMs + "ms (epoch=" + scheduledEpoch + ").");
                                _quitEvent.Set();
                            }
                            else
                            {
                                Log("Shutdown agendado cancelado por nova requisição (epoch=" + scheduledEpoch + ").");
                            }
                        });
                        t.IsBackground = true;
                        t.Start();
                        return;
                    }

                    Interlocked.Increment(ref _shutdownEpoch);
                    Log("Shutdown imediato solicitado explicitamente via /shutdown.");
                    ctx.Response.StatusCode = 200;
                    AddCorsHeaders(ctx.Response);
                    ctx.Response.ContentType = "text/plain; charset=utf-8";
                    byte[] byeBytes = Encoding.UTF8.GetBytes("shutting_down");
                    ctx.Response.ContentLength64 = byeBytes.Length;
                    ctx.Response.OutputStream.Write(byeBytes, 0, byeBytes.Length);
                    ctx.Response.Close();
                    _quitEvent.Set();
                    return;
                }

                if (ctx.Request.HttpMethod != "GET" && ctx.Request.HttpMethod != "HEAD")
                {
                    ctx.Response.StatusCode = 405;
                    ctx.Response.Close();
                    return;
                }

                if (string.IsNullOrEmpty(decodedPath))
                {
                    decodedPath = "index.html";
                }

                // [SEC-01] Bloqueia acesso estático direto à pasta data/, config/ ou arquivos internos de banco de dados
                string normCheck = decodedPath.Replace('\\', '/').TrimStart('/');
                if (normCheck.StartsWith("data/", StringComparison.OrdinalIgnoreCase) ||
                    normCheck.Equals("data", StringComparison.OrdinalIgnoreCase) ||
                    normCheck.StartsWith("config/", StringComparison.OrdinalIgnoreCase) ||
                    normCheck.Equals("config", StringComparison.OrdinalIgnoreCase) ||
                    normCheck.IndexOf("users.json", StringComparison.OrdinalIgnoreCase) >= 0 ||
                    normCheck.IndexOf("sessions.json", StringComparison.OrdinalIgnoreCase) >= 0 ||
                    normCheck.IndexOf("state.json", StringComparison.OrdinalIgnoreCase) >= 0 ||
                    normCheck.IndexOf("sonora_db.json", StringComparison.OrdinalIgnoreCase) >= 0 ||
                    normCheck.IndexOf("downloads_db.json", StringComparison.OrdinalIgnoreCase) >= 0 ||
                    normCheck.IndexOf("downloads_meta.tsv", StringComparison.OrdinalIgnoreCase) >= 0)
                {
                    ctx.Response.StatusCode = 403;
                    ctx.Response.Close();
                    return;
                }

                decodedPath = decodedPath.Replace('/', Path.DirectorySeparatorChar)
                                         .Replace('\\', Path.DirectorySeparatorChar);

                string fullCandidatePath = Path.GetFullPath(Path.Combine(baseDir, decodedPath));
                string canonicalBaseDir = baseDir.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar) + Path.DirectorySeparatorChar;

                if (!fullCandidatePath.StartsWith(canonicalBaseDir, StringComparison.OrdinalIgnoreCase))
                {
                    ctx.Response.StatusCode = 403;
                    ctx.Response.Close();
                    return;
                }

                string ext = Path.GetExtension(fullCandidatePath).ToLowerInvariant();
                bool isAllowedExt = false;
                for (int i = 0; i < AllowedExtensions.Length; i++)
                {
                    if (AllowedExtensions[i].Equals(ext, StringComparison.OrdinalIgnoreCase))
                    {
                        isAllowedExt = true;
                        break;
                    }
                }

                if (!isAllowedExt || !File.Exists(fullCandidatePath))
                {
                    ctx.Response.StatusCode = 404;
                    ctx.Response.Close();
                    return;
                }

                ServeStaticFileWithRange(ctx, fullCandidatePath, ext);
            }
            catch (Exception ex)
            {
                Log("Erro ao atender requisição: " + ex.Message);
                try { ctx.Response.StatusCode = 500; } catch { }
            }
            finally
            {
                try { ctx.Response.Close(); } catch { }
            }
        }

        private static string GetMimeType(string ext)
        {
            switch (ext)
            {
                case ".html":
                case ".htm": return "text/html; charset=utf-8";
                case ".css": return "text/css; charset=utf-8";
                case ".js": return "application/javascript; charset=utf-8";
                case ".json": return "application/json; charset=utf-8";
                case ".png": return "image/png";
                case ".jpg":
                case ".jpeg": return "image/jpeg";
                case ".webp": return "image/webp";
                case ".svg": return "image/svg+xml";
                case ".ico": return "image/x-icon";
                case ".mp3": return "audio/mpeg";
                case ".m4a": return "audio/mp4";
                case ".wav": return "audio/wav";
                case ".ogg": return "audio/ogg";
                case ".flac": return "audio/flac";
                case ".woff": return "font/woff";
                case ".woff2": return "font/woff2";
                case ".ttf": return "font/ttf";
                default: return "application/octet-stream";
            }
        }
    }
}
