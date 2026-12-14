// ============================================================
//  NEON SNAKE - C++ Game Engine + HTTP Server
//  All game logic lives here (movement, collision, food, score).
//  The browser frontend only renders the state and sends input.
//  Build: g++ -O2 -std=c++17 -static -o snake_server.exe snake_server.cpp -lws2_32
// ============================================================
#define WIN32_LEAN_AND_MEAN
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>

#include <string>
#include <vector>
#include <mutex>
#include <thread>
#include <atomic>
#include <chrono>
#include <random>
#include <fstream>
#include <sstream>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <cctype>
#include <algorithm>

#pragma comment(lib, "ws2_32.lib")

// ------------------------------------------------------------ utils
using Clock = std::chrono::steady_clock;

static inline double msSince(const Clock::time_point& t) {
    return std::chrono::duration<double, std::milli>(Clock::now() - t).count();
}

static std::string fmtNum(double v, int prec = 3) {
    char b[64];
    std::snprintf(b, sizeof(b), "%.*f", prec, v);
    return std::string(b);
}

// ------------------------------------------------------------ game model
struct Vec {
    int x = 0, y = 0;
};
static inline bool operator==(const Vec& a, const Vec& b) { return a.x == b.x && a.y == b.y; }

enum Dir { DIR_UP = 0, DIR_RIGHT = 1, DIR_DOWN = 2, DIR_LEFT = 3 };
static inline Dir oppositeOf(Dir d) { return (Dir)((d + 2) % 4); }

struct Game {
    int cols = 28, rows = 28;

    std::vector<Vec> snake;      // head = index 0
    std::vector<Vec> prevSnake;  // previous tick, for smooth interpolation
    Vec food{0, 0};

    Dir dir = DIR_RIGHT;
    int pendingDir = -1;         // -1 = nothing queued

    bool running = false;
    bool paused = false;
    bool alive = true;
    bool won = false;
    bool wrap = false;
    bool started = false;        // false = waiting for the first input

    int score = 0;
    int best = 0;

    int cfgSpeed = 130;          // difficulty chosen in the UI
    int baseMs = 130;            // difficulty: ms per tick
    double tickMs = 130.0;
    double progress = 0.0;       // 0..1 inside current tick

    Clock::time_point lastTick = Clock::now();
};

static Game G;
static std::mutex GM;
static std::mt19937 RNG((unsigned)Clock::now().time_since_epoch().count());

// ------------------------------------------------------------ best score persistence
static std::string g_bestPath;

static void loadBest() {
    std::ifstream f(g_bestPath);
    int v = 0;
    if (f >> v) G.best = std::max(0, v);
}
static void saveBest() {
    std::ofstream f(g_bestPath, std::ios::trunc);
    if (f) f << G.best;
}

// ------------------------------------------------------------ game logic
static void spawnFood(Game& g) {
    std::vector<Vec> free;
    free.reserve((size_t)g.cols * g.rows);
    for (int y = 0; y < g.rows; ++y)
        for (int x = 0; x < g.cols; ++x) {
            bool taken = false;
            for (const auto& s : g.snake)
                if (s.x == x && s.y == y) { taken = true; break; }
            if (!taken) free.push_back({x, y});
        }
    if (free.empty()) { g.won = true; g.running = false; return; }
    std::uniform_int_distribution<size_t> pick(0, free.size() - 1);
    g.food = free[pick(RNG)];
}

static void initGame(Game& g, int speedMs, bool wrapWalls) {
    g.cols = 28;
    g.rows = 28;
    g.baseMs = (speedMs < 45) ? 45 : (speedMs > 400 ? 400 : speedMs);
    g.cfgSpeed = g.baseMs;
    g.tickMs = (double)g.baseMs;
    g.wrap = wrapWalls;
    g.started = false;

    g.snake.clear();
    int cx = g.cols / 2, cy = g.rows / 2;
    g.snake.push_back({cx, cy});
    g.snake.push_back({cx - 1, cy});
    g.snake.push_back({cx - 2, cy});
    g.prevSnake = g.snake;

    g.dir = DIR_RIGHT;
    g.pendingDir = -1;
    g.alive = true;
    g.won = false;
    g.paused = false;
    g.running = true;
    g.score = 0;
    g.progress = 0.0;
    g.lastTick = Clock::now();

    spawnFood(g);
}

static void tick(Game& g) {
    g.prevSnake = g.snake;

    if (g.pendingDir >= 0) {
        Dir want = (Dir)g.pendingDir;
        if (want != oppositeOf(g.dir)) g.dir = want;
        g.pendingDir = -1;
    }

    Vec head = g.snake.front();
    switch (g.dir) {
        case DIR_UP:    head.y -= 1; break;
        case DIR_DOWN:  head.y += 1; break;
        case DIR_LEFT:  head.x -= 1; break;
        case DIR_RIGHT: head.x += 1; break;
    }

    if (g.wrap) {
        head.x = ((head.x % g.cols) + g.cols) % g.cols;
        head.y = ((head.y % g.rows) + g.rows) % g.rows;
    } else if (head.x < 0 || head.y < 0 || head.x >= g.cols || head.y >= g.rows) {
        g.alive = false;
        g.running = false;
        g.progress = 1.0;
        if (g.score > g.best) { g.best = g.score; saveBest(); }
        return;
    }

    const bool grow = (head == g.food);

    std::vector<Vec> ns;
    ns.reserve(g.snake.size() + 1);
    ns.push_back(head);
    for (size_t i = 0; i < g.snake.size(); ++i) {
        if (!grow && i + 1 == g.snake.size()) break;  // drop tail
        ns.push_back(g.snake[i]);
    }

    for (size_t i = 1; i < ns.size(); ++i) {
        if (ns[i] == head) {
            g.alive = false;
            g.running = false;
            g.progress = 1.0;
            if (g.score > g.best) { g.best = g.score; saveBest(); }
            return;
        }
    }

    g.snake.swap(ns);

    if (grow) {
        g.score += 10;
        if (g.score > g.best) { g.best = g.score; saveBest(); }
        // gentle speed ramp, floor at 62ms
        double nm = (double)g.baseMs - g.score * 0.55;
        g.tickMs = (nm < 62.0) ? 62.0 : nm;
        spawnFood(g);
    }
}

// ------------------------------------------------------------ json
static std::string stateJson(const Game& g) {
    std::string s;
    s.reserve(2048);
    s += "{\"cols\":";
    s += std::to_string(g.cols);
    s += ",\"rows\":";
    s += std::to_string(g.rows);
    s += ",\"score\":";
    s += std::to_string(g.score);
    s += ",\"best\":";
    s += std::to_string(g.best);
    s += ",\"len\":";
    s += std::to_string((int)g.snake.size());
    s += ",\"dir\":";
    s += std::to_string((int)g.dir);
    s += ",\"tickMs\":";
    s += fmtNum(g.tickMs, 2);
    s += ",\"progress\":";
    s += fmtNum(g.progress, 4);
    s += ",\"wrap\":";
    s += (g.wrap ? "true" : "false");
    s += ",\"alive\":";
    s += (g.alive ? "true" : "false");
    s += ",\"paused\":";
    s += (g.paused ? "true" : "false");
    s += ",\"running\":";
    s += (g.running ? "true" : "false");
    s += ",\"started\":";
    s += (g.started ? "true" : "false");
    s += ",\"won\":";
    s += (g.won ? "true" : "false");
    s += ",\"food\":[";
    s += std::to_string(g.food.x) + "," + std::to_string(g.food.y) + "]";

    s += ",\"snake\":[";
    for (size_t i = 0; i < g.snake.size(); ++i) {
        if (i) s += ",";
        s += "[" + std::to_string(g.snake[i].x) + "," + std::to_string(g.snake[i].y) + "]";
    }
    s += "],\"prev\":[";
    for (size_t i = 0; i < g.prevSnake.size(); ++i) {
        if (i) s += ",";
        s += "[" + std::to_string(g.prevSnake[i].x) + "," + std::to_string(g.prevSnake[i].y) + "]";
    }
    s += "]}";
    return s;
}

static int jsonInt(const std::string& b, const char* key, int def) {
    std::string k = std::string("\"") + key + "\"";
    size_t p = b.find(k);
    if (p == std::string::npos) return def;
    p = b.find(':', p + k.size());
    if (p == std::string::npos) return def;
    ++p;
    while (p < b.size() && (b[p] == ' ' || b[p] == '\t')) ++p;
    if (p >= b.size()) return def;
    if (!std::isdigit((unsigned char)b[p]) && b[p] != '-') return def;
    return std::atoi(b.c_str() + p);
}

static std::string jsonStr(const std::string& b, const char* key) {
    std::string k = std::string("\"") + key + "\"";
    size_t p = b.find(k);
    if (p == std::string::npos) return "";
    p = b.find(':', p + k.size());
    if (p == std::string::npos) return "";
    p = b.find('"', p);
    if (p == std::string::npos) return "";
    size_t e = b.find('"', p + 1);
    if (e == std::string::npos) return "";
    return b.substr(p + 1, e - p - 1);
}

// ------------------------------------------------------------ http helpers
static std::string httpResponse(int code, const std::string& status,
                                const std::string& type, const std::string& body,
                                bool keepAlive) {
    std::string r;
    r += "HTTP/1.1 " + std::to_string(code) + " " + status + "\r\n";
    r += "Content-Type: " + type + "\r\n";
    r += "Content-Length: " + std::to_string(body.size()) + "\r\n";
    r += "Cache-Control: no-store\r\n";
    r += "Access-Control-Allow-Origin: *\r\n";
    r += keepAlive ? "Connection: keep-alive\r\n" : "Connection: close\r\n";
    r += "\r\n";
    r += body;
    return r;
}

static std::string mimeFor(const std::string& path) {
    auto ends = [&](const char* ext) {
        size_t n = std::strlen(ext);
        return path.size() >= n && path.compare(path.size() - n, n, ext) == 0;
    };
    if (ends(".html") || ends(".htm")) return "text/html; charset=utf-8";
    if (ends(".css"))  return "text/css; charset=utf-8";
    if (ends(".js"))   return "application/javascript; charset=utf-8";
    if (ends(".json")) return "application/json; charset=utf-8";
    if (ends(".svg"))  return "image/svg+xml";
    if (ends(".png"))  return "image/png";
    if (ends(".jpg") || ends(".jpeg")) return "image/jpeg";
    if (ends(".ico"))  return "image/x-icon";
    if (ends(".woff2")) return "font/woff2";
    return "application/octet-stream";
}

static std::string g_webRoot;

static bool readFile(const std::string& p, std::string& out) {
    std::ifstream f(p, std::ios::binary);
    if (!f) return false;
    std::ostringstream ss;
    ss << f.rdbuf();
    out = ss.str();
    return true;
}

// ------------------------------------------------------------ request handling
static std::string handleApi(const std::string& path, const std::string& body) {
    std::lock_guard<std::mutex> lk(GM);

    if (path == "/api/state") {
        return stateJson(G);
    }

    if (path == "/api/sync") {
        std::string action = jsonStr(body, "action");
        int dir = jsonInt(body, "dir", -1);

        // settings are always taken from the request, so a toggle takes
        // effect immediately - not only on the next fresh game
        if (body.find("\"wrap\"") != std::string::npos) {
            G.wrap = (jsonInt(body, "wrap", 0) != 0);
        }
        if (body.find("\"speed\"") != std::string::npos) {
            int sp = jsonInt(body, "speed", G.cfgSpeed);
            if (sp >= 45 && sp <= 400) G.cfgSpeed = sp;
        }

        if (action == "new") {
            initGame(G, G.cfgSpeed, G.wrap);
        } else if (action == "restart") {
            initGame(G, G.cfgSpeed, G.wrap);
        } else if (action == "pause") {
            if (G.running && G.alive) {
                G.paused = true;
                G.prevSnake = G.snake;   // freeze cleanly, no visual pop
                G.progress = 1.0;
            }
        } else if (action == "resume") {
            if (G.running && G.alive) {
                G.paused = false;
                G.lastTick = Clock::now();
                G.progress = 0.0;
                G.prevSnake = G.snake;
            }
        }

        if (dir >= 0 && dir <= 3 && G.running && G.alive && !G.paused) {
            G.pendingDir = dir;
            if (!G.started) {
                G.started = true;
                G.lastTick = Clock::now();
                G.progress = 0.0;
                G.prevSnake = G.snake;
            }
        }
        return stateJson(G);
    }

    return "{\"error\":\"unknown endpoint\"}";
}

static void handleClient(SOCKET s) {
    DWORD timeout = 20000;
    setsockopt(s, SOL_SOCKET, SO_RCVTIMEO, (const char*)&timeout, sizeof(timeout));
    setsockopt(s, SOL_SOCKET, SO_SNDTIMEO, (const char*)&timeout, sizeof(timeout));

    std::string buf;
    char tmp[8192];

    while (true) {
        // --- read headers
        size_t hdrEnd;
        while ((hdrEnd = buf.find("\r\n\r\n")) == std::string::npos) {
            int n = recv(s, tmp, sizeof(tmp), 0);
            if (n <= 0) { closesocket(s); return; }
            buf.append(tmp, (size_t)n);
            if (buf.size() > (2u << 20)) { closesocket(s); return; }
        }

        std::string head = buf.substr(0, hdrEnd);

        // --- parse request line
        size_t eol = head.find("\r\n");
        std::string line = head.substr(0, eol == std::string::npos ? head.size() : eol);
        std::istringstream ls(line);
        std::string method, target, version;
        ls >> method >> target >> version;
        if (method.empty() || target.empty()) { closesocket(s); return; }

        // --- content length
        size_t contentLen = 0;
        {
            std::string lower = head;
            std::transform(lower.begin(), lower.end(), lower.begin(),
                           [](unsigned char c) { return (char)std::tolower(c); });
            size_t p = lower.find("content-length:");
            if (p != std::string::npos) {
                contentLen = (size_t)std::strtoul(head.c_str() + p + 15, nullptr, 10);
            }
        }

        // --- read body
        size_t total = hdrEnd + 4 + contentLen;
        while (buf.size() < total) {
            int n = recv(s, tmp, sizeof(tmp), 0);
            if (n <= 0) { closesocket(s); return; }
            buf.append(tmp, (size_t)n);
        }

        std::string body = buf.substr(hdrEnd + 4, contentLen);
        buf.erase(0, total);

        // --- strip query string
        std::string path = target;
        size_t q = path.find('?');
        if (q != std::string::npos) path = path.substr(0, q);

        bool keepAlive = (version == "HTTP/1.1");

        std::string resp;
        if (path.rfind("/api/", 0) == 0) {
            std::string json = handleApi(path, body);
            resp = httpResponse(200, "OK", "application/json; charset=utf-8", json, keepAlive);
        } else {
            std::string rel = (path == "/" || path.empty()) ? "/index.html" : path;
            if (rel.find("..") != std::string::npos) {
                resp = httpResponse(403, "Forbidden", "text/plain", "forbidden", keepAlive);
            } else {
                std::string file = g_webRoot + rel;
                std::string data;
                if (readFile(file, data)) {
                    resp = httpResponse(200, "OK", mimeFor(file), data, keepAlive);
                } else {
                    std::string nf = "<h1 style='font-family:sans-serif'>404 - not found</h1>";
                    resp = httpResponse(404, "Not Found", "text/html; charset=utf-8", nf, keepAlive);
                }
            }
        }

        // --- send all
        size_t sent = 0;
        while (sent < resp.size()) {
            int n = send(s, resp.c_str() + sent, (int)(resp.size() - sent), 0);
            if (n <= 0) { closesocket(s); return; }
            sent += (size_t)n;
        }

        if (!keepAlive) { closesocket(s); return; }
    }
}

// ------------------------------------------------------------ ticker
static void tickerLoop() {
    while (true) {
        std::this_thread::sleep_for(std::chrono::milliseconds(2));

        std::lock_guard<std::mutex> lk(GM);
        if (!G.running || G.paused || !G.alive || !G.started) {
            G.lastTick = Clock::now();
            if (!G.started) G.progress = 0.0;
            continue;
        }

        double elapsed = msSince(G.lastTick);
        if (elapsed >= G.tickMs) {
            G.lastTick = Clock::now();
            tick(G);
            G.progress = 0.0;
        } else {
            double p = elapsed / G.tickMs;
            G.progress = p < 0 ? 0 : (p > 1 ? 1 : p);
        }
    }
}

// ------------------------------------------------------------ main
static std::string exeDir() {
    char buf[MAX_PATH];
    DWORD n = GetModuleFileNameA(nullptr, buf, MAX_PATH);
    std::string p(buf, n);
    size_t s = p.find_last_of("\\/");
    return (s == std::string::npos) ? std::string(".") : p.substr(0, s);
}

int main(int argc, char** argv) {
    SetConsoleOutputCP(CP_UTF8);

    int port = 8080;
    if (argc > 1) port = std::atoi(argv[1]);
    if (port <= 0 || port > 65535) port = 8080;

    std::string base = exeDir();
    g_webRoot = base + "\\web";
    {
        std::string probe = g_webRoot + "\\index.html";
        std::ifstream f(probe);
        if (!f) g_webRoot = "web";  // fallback: relative to cwd
    }
    g_bestPath = base + "\\best.txt";

    WSADATA wsa;
    if (WSAStartup(MAKEWORD(2, 2), &wsa) != 0) {
        std::printf("WSAStartup failed\n");
        return 1;
    }

    SOCKET srv = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
    if (srv == INVALID_SOCKET) { std::printf("socket() failed\n"); return 1; }

    int yes = 1;
    setsockopt(srv, SOL_SOCKET, SO_REUSEADDR, (const char*)&yes, sizeof(yes));

    sockaddr_in addr{};
    addr.sin_family = AF_INET;
    addr.sin_addr.s_addr = inet_addr("127.0.0.1");
    addr.sin_port = htons((u_short)port);

    if (bind(srv, (sockaddr*)&addr, sizeof(addr)) == SOCKET_ERROR) {
        std::printf("Port %d is busy. Try: snake_server.exe 8081\n", port);
        return 1;
    }
    if (listen(srv, 128) == SOCKET_ERROR) { std::printf("listen() failed\n"); return 1; }

    {
        std::lock_guard<std::mutex> lk(GM);
        loadBest();
        G.running = false;
        G.alive = true;
        G.paused = false;
        G.started = false;
        G.tickMs = (double)G.baseMs;
        G.prevSnake = G.snake;
        // idle board so the UI has something to draw before "Start"
        G.snake.clear();
        int cx = G.cols / 2, cy = G.rows / 2;
        G.snake.push_back({cx, cy});
        G.snake.push_back({cx - 1, cy});
        G.snake.push_back({cx - 2, cy});
        G.prevSnake = G.snake;
        G.dir = DIR_RIGHT;
        G.food = {cx + 5, cy - 3};
    }

    std::thread(tickerLoop).detach();

    std::printf("=========================================\n");
    std::printf("  NEON SNAKE  -  C++ engine running\n");
    std::printf("  http://localhost:%d\n", port);
    std::printf("  web root: %s\n", g_webRoot.c_str());
    std::printf("  Ctrl+C to stop\n");
    std::printf("=========================================\n");
    std::fflush(stdout);

    while (true) {
        SOCKET c = accept(srv, nullptr, nullptr);
        if (c == INVALID_SOCKET) continue;
        std::thread(handleClient, c).detach();
    }

    WSACleanup();
    return 0;
}
