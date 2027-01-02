package io.wyrm.remote;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/**
 * Wyrm Remote 的受控 HTTP 客户端。
 * 仅使用 Android SDK 内置 API：HTTPS 使用系统证书校验与默认主机名校验，禁止重定向与 Cookie，
 * 明文 HTTP 仅允许回环 127.0.0.1（adb reverse / SSH 本地转发）。令牌只在调用方内存中保存，本类不写日志、不持久化。
 */
final class RemoteClient {
    static final int CONNECT_TIMEOUT_MS = 8000;
    static final int READ_TIMEOUT_MS = 10000;
    static final int MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
    static final int MAX_PROMPT_CHARS = 4000;
    static final int MAX_PAIR_CODE_CHARS = 200;

    private RemoteClient() {}

    static final class ApiException extends Exception {
        final int status;
        final boolean network;

        ApiException(String message, int status, boolean network) {
            super(message);
            this.status = status;
            this.network = network;
        }
    }

    static final class Message {
        final String role;
        final String text;

        Message(String role, String text) {
            this.role = role;
            this.text = text;
        }
    }

    static final class Session {
        String title = "";
        boolean busy;
        String runId;
        boolean truncated;
        boolean pending;
        final List<Message> messages = new ArrayList<Message>();
    }

    static final class PairResult {
        String token;
        long expiresAt;
    }

    /**
     * 校验并规范化用户输入的服务器地址：
     * - https://host[:port]（系统证书校验，路径只允许空或 /）
     * - http://127.0.0.1:port（仅回环，用于 SSH / adb reverse 本地转发）
     * 拒绝用户名密码、查询参数、片段、任意路径与非回环明文地址。
     */
    static String normalizeBaseUrl(String raw) throws ApiException {
        String s = raw == null ? "" : raw.trim();
        if (s.isEmpty()) throw new ApiException("请输入服务器地址", 0, false);
        if (s.length() > 500) throw new ApiException("服务器地址过长", 0, false);
        URL url;
        try {
            url = new URL(s);
        } catch (Exception e) {
            throw new ApiException("服务器地址格式无效", 0, false);
        }
        String scheme = url.getProtocol() == null ? "" : url.getProtocol().toLowerCase(Locale.ROOT);
        String host = url.getHost();
        if (host == null || host.isEmpty()) throw new ApiException("服务器地址缺少主机名", 0, false);
        if (url.getUserInfo() != null) throw new ApiException("服务器地址不能包含用户名或密码", 0, false);
        if (url.getQuery() != null || url.getRef() != null) throw new ApiException("服务器地址不能包含查询参数或片段", 0, false);
        String path = url.getPath() == null ? "" : url.getPath();
        if (!(path.isEmpty() || "/".equals(path))) throw new ApiException("服务器地址只填写到主机与端口，不要包含路径", 0, false);
        int port = url.getPort();
        if ("https".equals(scheme)) {
            return "https://" + host + (port > 0 ? ":" + port : "");
        }
        if ("http".equals(scheme)) {
            // 明文仅允许回环：127.0.0.1（localhost 归一为 127.0.0.1，避免解析到其他地址）。
            if (!"127.0.0.1".equals(host) && !"localhost".equalsIgnoreCase(host)) throw new ApiException("明文 HTTP 仅允许回环地址 127.0.0.1", 0, false);
            if (port <= 0 || port > 65535) throw new ApiException("回环地址请包含端口，例如 http://127.0.0.1:4319", 0, false);
            return "http://127.0.0.1:" + port;
        }
        throw new ApiException("仅支持 HTTPS 私网地址或回环 http://127.0.0.1:4319", 0, false);
    }

    private static String readLimited(InputStream in) throws ApiException, java.io.IOException {
        if (in == null) return "";
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        int total = 0;
        try {
            while ((n = in.read(buf)) != -1) {
                total += n;
                if (total > MAX_RESPONSE_BYTES) throw new ApiException("响应过大，已中止读取", 0, false);
                out.write(buf, 0, n);
            }
        } finally {
            try {
                in.close();
            } catch (Exception ignored) {
            }
        }
        return new String(out.toByteArray(), StandardCharsets.UTF_8);
    }

    private static String request(String baseUrl, String method, String path, String token, JSONObject body) throws ApiException {
        HttpURLConnection conn = null;
        try {
            URL url = new URL(baseUrl + path);
            conn = (HttpURLConnection) url.openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setUseCaches(false);
            conn.setConnectTimeout(CONNECT_TIMEOUT_MS);
            conn.setReadTimeout(READ_TIMEOUT_MS);
            conn.setRequestMethod(method);
            conn.setRequestProperty("Accept", "application/json");
            conn.setRequestProperty("Connection", "close");
            if (token != null && !token.isEmpty()) conn.setRequestProperty("Authorization", "Bearer " + token);
            if (body != null) {
                byte[] payload = body.toString().getBytes(StandardCharsets.UTF_8);
                conn.setDoOutput(true);
                conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                conn.setFixedLengthStreamingMode(payload.length);
                OutputStream os = conn.getOutputStream();
                try {
                    os.write(payload);
                    os.flush();
                } finally {
                    try {
                        os.close();
                    } catch (Exception ignored) {
                    }
                }
            }
            int status = conn.getResponseCode();
            if (status >= 300 && status < 400) throw new ApiException("服务器返回重定向，已拒绝跟随", status, false);
            boolean ok = status >= 200 && status < 300;
            String text = readLimited(ok ? conn.getInputStream() : conn.getErrorStream());
            if (!ok) {
                String message = "请求失败（HTTP " + status + "）";
                try {
                    JSONObject err = new JSONObject(text);
                    String e = err.optString("error", "");
                    if (e != null && !e.trim().isEmpty()) message = e.trim();
                } catch (Exception ignored) {
                }
                throw new ApiException(message, status, false);
            }
            return text;
        } catch (ApiException e) {
            throw e;
        } catch (java.net.SocketTimeoutException e) {
            throw new ApiException("连接超时，请检查私网地址与转发是否可用", 0, true);
        } catch (javax.net.ssl.SSLException e) {
            throw new ApiException("HTTPS 证书校验失败，请确认使用可信私网证书", 0, true);
        } catch (java.io.IOException e) {
            throw new ApiException("网络连接失败，请检查网络与地址", 0, true);
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    static PairResult pair(String baseUrl, String code) throws ApiException {
        String c = code == null ? "" : code.trim();
        if (c.isEmpty()) throw new ApiException("请输入配对码", 0, false);
        if (c.length() > MAX_PAIR_CODE_CHARS) throw new ApiException("配对码过长", 0, false);
        try {
            JSONObject body = new JSONObject();
            body.put("code", c);
            String text = request(baseUrl, "POST", "/v1/pair", null, body);
            JSONObject obj = new JSONObject(text);
            String token = obj.optString("token", "");
            if (token == null || token.isEmpty() || token.length() > 4096) throw new ApiException("配对响应无效", 0, false);
            PairResult out = new PairResult();
            out.token = token;
            out.expiresAt = obj.optLong("expiresAt", 0L);
            return out;
        } catch (ApiException e) {
            throw e;
        } catch (Exception e) {
            throw new ApiException("配对响应解析失败", 0, false);
        }
    }

    static Session fetchSession(String baseUrl, String token) throws ApiException {
        try {
            String text = request(baseUrl, "GET", "/v1/session", token, null);
            JSONObject obj = new JSONObject(text);
            Session s = new Session();
            s.title = obj.optString("title", "");
            s.busy = obj.optBoolean("busy", false);
            s.truncated = obj.optBoolean("truncated", false);
            s.pending = obj.optBoolean("pending", false);
            if (!obj.isNull("runId")) {
                String rid = obj.optString("runId", "");
                s.runId = rid.isEmpty() ? null : rid;
            }
            JSONArray arr = obj.optJSONArray("messages");
            if (arr != null) {
                for (int i = 0; i < arr.length(); i++) {
                    JSONObject m = arr.optJSONObject(i);
                    if (m == null) continue;
                    String role = m.optString("role", "");
                    if (!"user".equals(role) && !"assistant".equals(role)) continue;
                    String body = m.optString("text", "");
                    if (body == null) body = "";
                    if (body.length() > 20000) body = body.substring(0, 20000) + "…";
                    s.messages.add(new Message(role, body));
                }
            }
            return s;
        } catch (ApiException e) {
            throw e;
        } catch (Exception e) {
            throw new ApiException("会话响应解析失败", 0, false);
        }
    }

    static void sendPrompt(String baseUrl, String token, String text, String requestId) throws ApiException {
        try {
            JSONObject body = new JSONObject();
            body.put("text", text);
            body.put("requestId", requestId);
            String res = request(baseUrl, "POST", "/v1/prompt", token, body);
            JSONObject obj = new JSONObject(res);
            if (!obj.optBoolean("ok", false)) throw new ApiException(obj.optString("error", "发送失败"), 0, false);
        } catch (ApiException e) {
            throw e;
        } catch (Exception e) {
            throw new ApiException("发送响应解析失败", 0, false);
        }
    }

    static void stop(String baseUrl, String token, String runId) throws ApiException {
        try {
            JSONObject body = new JSONObject();
            body.put("runId", runId);
            String res = request(baseUrl, "POST", "/v1/stop", token, body);
            JSONObject obj = new JSONObject(res);
            if (!obj.optBoolean("ok", false)) throw new ApiException(obj.optString("error", "停止失败"), 0, false);
        } catch (ApiException e) {
            throw e;
        } catch (Exception e) {
            throw new ApiException("停止响应解析失败", 0, false);
        }
    }
}
