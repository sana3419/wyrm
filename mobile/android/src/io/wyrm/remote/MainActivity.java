package io.wyrm.remote;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.DialogInterface;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.Editable;
import android.text.TextWatcher;
import android.view.KeyEvent;
import android.view.LayoutInflater;
import android.view.MotionEvent;
import android.view.View;
import android.view.WindowManager;
import android.view.inputmethod.EditorInfo;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Wyrm Remote（预览）：只控制桌面 Wyrm 当前由用户主动分享的一个会话。
 * - 仅显示会话纯文本消息、忙碌状态与待电脑确认提示；发送文本需桌面确认后才执行；停止按 runId 精确停止。
 * - 令牌与配对码只在内存中保留，不写入 SharedPreferences、不写日志、不参与备份（allowBackup=false）。
 * - 前台轮询（2.5s）+ 手动刷新 / 下拉刷新；退后台停止轮询；断网自动重试，401/403 立即回到配对界面。
 */
public class MainActivity extends Activity {
    private static final long POLL_INTERVAL_MS = 2500L;
    private static final int MAX_MESSAGES_SHOWN = 200;
    private static final long PENDING_LOCAL_GRACE_MS = 4000L;

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private ExecutorService io;

    private View connectView;
    private View sessionView;
    private EditText serverUrl;
    private EditText pairCode;
    private Button pairBtn;
    private TextView connectStatus;
    private TextView sessionTitle;
    private TextView sessionMeta;
    private TextView connBanner;
    private TextView pendingBanner;
    private TextView truncatedNote;
    private TextView pullHint;
    private ScrollView messageScroll;
    private LinearLayout messageList;
    private EditText promptInput;
    private Button sendBtn;
    private Button stopBtn;
    private Button refreshBtn;
    private Button disconnectBtn;

    // 仅内存保存的连接状态（不持久化）
    private String token;
    private String baseUrl;
    private long tokenExpiresAt;
    private RemoteClient.Session session;
    private String lastSentText;
    private boolean pendingLocal;
    private long pendingLocalAt;
    private boolean pairBusy;
    private boolean inFlight;
    private boolean sending;
    private boolean stopping;
    private boolean resumed;
    private boolean bannerSticky;
    private int netFailures;
    private int seq;
    private String lastRenderSig = "";

    private final Runnable pollRunnable = new Runnable() {
        @Override
        public void run() {
            if (!resumed || token == null) return;
            refreshNow(false);
            mainHandler.postDelayed(this, POLL_INTERVAL_MS);
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        // 软键盘弹出时压缩窗口高度（输入栏与消息列表随之上移，不被键盘遮挡）。
        getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE | WindowManager.LayoutParams.SOFT_INPUT_STATE_HIDDEN);
        setContentView(R.layout.activity_main);
        io = Executors.newSingleThreadExecutor();

        View container = findViewById(R.id.container);
        LayoutInflater inflater = LayoutInflater.from(this);
        connectView = inflater.inflate(R.layout.view_connect, (android.view.ViewGroup) container, false);
        sessionView = inflater.inflate(R.layout.view_session, (android.view.ViewGroup) container, false);
        ((android.view.ViewGroup) container).addView(connectView);
        ((android.view.ViewGroup) container).addView(sessionView);

        serverUrl = (EditText) connectView.findViewById(R.id.serverUrl);
        pairCode = (EditText) connectView.findViewById(R.id.pairCode);
        pairBtn = (Button) connectView.findViewById(R.id.pairBtn);
        connectStatus = (TextView) connectView.findViewById(R.id.connectStatus);

        sessionTitle = (TextView) sessionView.findViewById(R.id.sessionTitle);
        sessionMeta = (TextView) sessionView.findViewById(R.id.sessionMeta);
        connBanner = (TextView) sessionView.findViewById(R.id.connBanner);
        pendingBanner = (TextView) sessionView.findViewById(R.id.pendingBanner);
        truncatedNote = (TextView) sessionView.findViewById(R.id.truncatedNote);
        pullHint = (TextView) sessionView.findViewById(R.id.pullHint);
        messageScroll = (ScrollView) sessionView.findViewById(R.id.messageScroll);
        messageList = (LinearLayout) sessionView.findViewById(R.id.messageList);
        promptInput = (EditText) sessionView.findViewById(R.id.promptInput);
        sendBtn = (Button) sessionView.findViewById(R.id.sendBtn);
        stopBtn = (Button) sessionView.findViewById(R.id.stopBtn);
        refreshBtn = (Button) sessionView.findViewById(R.id.refreshBtn);
        disconnectBtn = (Button) sessionView.findViewById(R.id.disconnectBtn);

        pairBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                doPair();
            }
        });
        serverUrl.setOnEditorActionListener(new TextView.OnEditorActionListener() {
            @Override
            public boolean onEditorAction(TextView v, int actionId, KeyEvent event) {
                if (actionId == EditorInfo.IME_ACTION_NEXT || actionId == EditorInfo.IME_ACTION_DONE) {
                    pairCode.requestFocus();
                    return true;
                }
                return false;
            }
        });
        pairCode.setOnEditorActionListener(new TextView.OnEditorActionListener() {
            @Override
            public boolean onEditorAction(TextView v, int actionId, KeyEvent event) {
                if (actionId == EditorInfo.IME_ACTION_DONE) {
                    doPair();
                    return true;
                }
                return false;
            }
        });
        promptInput.addTextChangedListener(new TextWatcher() {
            @Override
            public void beforeTextChanged(CharSequence s, int start, int count, int after) {}

            @Override
            public void onTextChanged(CharSequence s, int start, int before, int count) {}

            @Override
            public void afterTextChanged(Editable s) {
                updateSendEnabled();
            }
        });
        promptInput.setOnEditorActionListener(new TextView.OnEditorActionListener() {
            @Override
            public boolean onEditorAction(TextView v, int actionId, KeyEvent event) {
                if (actionId == EditorInfo.IME_ACTION_SEND) {
                    doSend();
                    return true;
                }
                return false;
            }
        });
        sendBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                doSend();
            }
        });
        stopBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                confirmStop();
            }
        });
        refreshBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                refreshNow(true);
            }
        });
        disconnectBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                disconnect(getString(R.string.disconnected));
            }
        });

        // 软键盘/焦点：输入框获得焦点或窗口高度因键盘变化时，保持消息列表贴底，输入栏不被遮挡。
        promptInput.setOnFocusChangeListener(new View.OnFocusChangeListener() {
            @Override
            public void onFocusChange(View v, boolean hasFocus) {
                if (hasFocus) scrollMessagesToBottom();
            }
        });
        sessionView.getViewTreeObserver().addOnGlobalLayoutListener(new android.view.ViewTreeObserver.OnGlobalLayoutListener() {
            private int lastHeight;

            @Override
            public void onGlobalLayout() {
                int h = sessionView.getHeight();
                if (h != lastHeight) {
                    lastHeight = h;
                    if (promptInput.hasFocus()) scrollMessagesToBottom();
                }
            }
        });

        final float pullThreshold = 64f * getResources().getDisplayMetrics().density;
        messageScroll.setOnTouchListener(new View.OnTouchListener() {
            private float downY;
            private boolean pulling;

            @Override
            public boolean onTouch(View v, MotionEvent event) {
                switch (event.getActionMasked()) {
                    case MotionEvent.ACTION_DOWN:
                        downY = event.getY();
                        pulling = messageScroll.getScrollY() <= 0;
                        break;
                    case MotionEvent.ACTION_MOVE:
                        if (pulling) {
                            float dy = event.getY() - downY;
                            if (dy > 12f) {
                                pullHint.setVisibility(View.VISIBLE);
                                pullHint.setText(dy > pullThreshold ? R.string.pull_release : R.string.pull_hint);
                            }
                        }
                        break;
                    case MotionEvent.ACTION_UP:
                    case MotionEvent.ACTION_CANCEL:
                        if (pulling) {
                            float dy = event.getY() - downY;
                            pullHint.setVisibility(View.GONE);
                            if (event.getActionMasked() == MotionEvent.ACTION_UP && dy > pullThreshold) refreshNow(true);
                        }
                        pulling = false;
                        break;
                    default:
                        break;
                }
                return false;
            }
        });

        showConnect("", false);
    }

    @Override
    protected void onStart() {
        super.onStart();
        resumed = true;
        if (token != null) {
            startPolling();
            refreshNow(false);
        }
    }

    @Override
    protected void onStop() {
        super.onStop();
        resumed = false;
        stopPolling();
    }

    @Override
    protected void onDestroy() {
        super.onDestroy();
        stopPolling();
        if (io != null) io.shutdownNow();
    }

    private void startPolling() {
        mainHandler.removeCallbacks(pollRunnable);
        mainHandler.postDelayed(pollRunnable, POLL_INTERVAL_MS);
    }

    private void stopPolling() {
        mainHandler.removeCallbacks(pollRunnable);
    }

    private void showConnectStatus(String message, boolean error) {
        if (message == null || message.isEmpty()) {
            connectStatus.setVisibility(View.GONE);
            connectStatus.setText("");
            return;
        }
        connectStatus.setVisibility(View.VISIBLE);
        connectStatus.setText(message);
        connectStatus.setTextColor(getResources().getColor(error ? R.color.danger : R.color.muted));
    }

    private void showConnect(String status, boolean error) {
        connectView.setVisibility(View.VISIBLE);
        sessionView.setVisibility(View.GONE);
        pairBtn.setEnabled(!pairBusy);
        showConnectStatus(status, error);
    }

    private void showSession() {
        connectView.setVisibility(View.GONE);
        sessionView.setVisibility(View.VISIBLE);
        lastRenderSig = "";
        renderSession();
    }

    private boolean stale(String requestToken) {
        return requestToken == null || token == null || !requestToken.equals(token);
    }

    private void expireSession(String message) {
        stopPolling();
        seq++;
        token = null;
        baseUrl = null;
        tokenExpiresAt = 0L;
        session = null;
        lastSentText = null;
        pendingLocal = false;
        pairBusy = false;
        inFlight = false;
        sending = false;
        stopping = false;
        bannerSticky = false;
        netFailures = 0;
        lastRenderSig = "";
        // 撤销/过期时清空本机残留：消息、待确认文本、输入内容、服务器地址与配对码（令牌仅内存，已置 null）。
        messageList.removeAllViews();
        promptInput.setText("");
        serverUrl.setText("");
        pairCode.setText("");
        sessionTitle.setText("");
        sessionMeta.setText("");
        connBanner.setText("");
        pendingBanner.setText("");
        connBanner.setVisibility(View.GONE);
        pendingBanner.setVisibility(View.GONE);
        truncatedNote.setVisibility(View.GONE);
        pullHint.setVisibility(View.GONE);
        showConnect(message, true);
    }

    private void disconnect(String message) {
        String keep = baseUrl;
        expireSession(message);
        if (keep != null && !keep.isEmpty()) serverUrl.setText(keep);
    }

    private void doPair() {
        if (pairBusy) return;
        final String rawUrl = serverUrl.getText().toString();
        final String code = pairCode.getText().toString().trim();
        if (code.isEmpty()) {
            showConnectStatus("请输入配对码", true);
            return;
        }
        final String base;
        try {
            base = RemoteClient.normalizeBaseUrl(rawUrl);
        } catch (RemoteClient.ApiException e) {
            showConnectStatus(e.getMessage(), true);
            return;
        }
        pairBusy = true;
        pairBtn.setEnabled(false);
        showConnectStatus(getString(R.string.pairing), false);
        io.execute(new Runnable() {
            @Override
            public void run() {
                try {
                    final RemoteClient.PairResult result = RemoteClient.pair(base, code);
                    mainHandler.post(new Runnable() {
                        @Override
                        public void run() {
                            pairBusy = false;
                            pairBtn.setEnabled(true);
                            if (isFinishing() || isDestroyed()) return;
                            token = result.token;
                            tokenExpiresAt = normalizeEpochMs(result.expiresAt);
                            baseUrl = base;
                            session = null;
                            lastSentText = null;
                            pendingLocal = false;
                            inFlight = false;
                            sending = false;
                            stopping = false;
                            netFailures = 0;
                            seq++;
                            pairCode.setText("");
                            serverUrl.setText(base);
                            showConnectStatus("", false);
                            showSession();
                            startPolling();
                            refreshNow(false);
                        }
                    });
                } catch (final RemoteClient.ApiException e) {
                    mainHandler.post(new Runnable() {
                        @Override
                        public void run() {
                            pairBusy = false;
                            pairBtn.setEnabled(true);
                            if (isFinishing() || isDestroyed()) return;
                            showConnectStatus(e.getMessage(), true);
                        }
                    });
                }
            }
        });
    }

    private void refreshNow(final boolean manual) {
        final String t = token;
        final String base = baseUrl;
        if (t == null || base == null) return;
        if (tokenExpiresAt > 0 && System.currentTimeMillis() > tokenExpiresAt) {
            expireSession(getString(R.string.expired));
            return;
        }
        if (inFlight) {
            if (manual) {
                connBanner.setVisibility(View.VISIBLE);
                connBanner.setText(R.string.refreshing);
            }
            return;
        }
        inFlight = true;
        final int mySeq = ++seq;
        if (manual) {
            bannerSticky = false;
            connBanner.setVisibility(View.VISIBLE);
            connBanner.setText(R.string.refreshing);
        }
        io.execute(new Runnable() {
            @Override
            public void run() {
                try {
                    final RemoteClient.Session next = RemoteClient.fetchSession(base, t);
                    mainHandler.post(new Runnable() {
                        @Override
                        public void run() {
                            inFlight = false;
                            if (mySeq != seq || stale(t) || isFinishing() || isDestroyed()) return;
                            session = next;
                            netFailures = 0;
                            if (next.pending) {
                                pendingLocal = false;
                            } else if (pendingLocal) {
                                boolean accepted = lastSentText != null && containsUserMessage(next, lastSentText);
                                if (accepted || System.currentTimeMillis() - pendingLocalAt > PENDING_LOCAL_GRACE_MS) {
                                    pendingLocal = false;
                                    lastSentText = null;
                                }
                            }
                            if (!bannerSticky) connBanner.setVisibility(View.GONE);
                            renderSession();
                        }
                    });
                } catch (final RemoteClient.ApiException e) {
                    mainHandler.post(new Runnable() {
                        @Override
                        public void run() {
                            inFlight = false;
                            if (mySeq != seq || stale(t) || isFinishing() || isDestroyed()) return;
                            if (e.status == 401 || e.status == 403 || e.status == 404 || e.status == 410) {
                                expireSession(getString(R.string.share_stopped));
                                return;
                            }
                            if (e.network) {
                                netFailures++;
                                if (netFailures >= 3) {
                                    // 连续连接失败（分享停止/桌面重启会关闭监听）：回配对页并提示重新开启分享。
                                    expireSession(getString(R.string.share_stopped));
                                    return;
                                }
                                bannerSticky = true;
                                connBanner.setVisibility(View.VISIBLE);
                                connBanner.setText(R.string.offline_retry);
                            } else {
                                bannerSticky = true;
                                connBanner.setVisibility(View.VISIBLE);
                                connBanner.setText("请求失败：" + e.getMessage() + "，正在重试…");
                            }
                            renderSession();
                        }
                    });
                }
            }
        });
    }

    private void doSend() {
        if (token == null || baseUrl == null) {
            connBanner.setVisibility(View.VISIBLE);
            connBanner.setText(R.string.offline_send_blocked);
            return;
        }
        if (sending) return;
        final String text = promptInput.getText().toString().trim();
        if (text.isEmpty()) return;
        if (text.length() > RemoteClient.MAX_PROMPT_CHARS) {
            connBanner.setVisibility(View.VISIBLE);
            connBanner.setText(getString(R.string.message_too_long, RemoteClient.MAX_PROMPT_CHARS));
            return;
        }
        final String t = token;
        final String base = baseUrl;
        final String requestId = UUID.randomUUID().toString();
        sending = true;
        renderSession();
        io.execute(new Runnable() {
            @Override
            public void run() {
                try {
                    RemoteClient.sendPrompt(base, t, text, requestId);
                    mainHandler.post(new Runnable() {
                        @Override
                        public void run() {
                            sending = false;
                            if (stale(t) || isFinishing() || isDestroyed()) return;
                            if (promptInput.getText().toString().trim().equals(text)) promptInput.setText("");
                            lastSentText = text;
                            pendingLocal = true;
                            pendingLocalAt = System.currentTimeMillis();
                            bannerSticky = false;
                            connBanner.setVisibility(View.GONE);
                            renderSession();
                            refreshNow(false);
                        }
                    });
                } catch (final RemoteClient.ApiException e) {
                    mainHandler.post(new Runnable() {
                        @Override
                        public void run() {
                            sending = false;
                            if (stale(t) || isFinishing() || isDestroyed()) return;
                            if (e.status == 401 || e.status == 403 || e.status == 404 || e.status == 410) {
                                expireSession(getString(R.string.share_stopped));
                                return;
                            }
                            bannerSticky = true;
                            connBanner.setVisibility(View.VISIBLE);
                            connBanner.setText("发送失败：" + e.getMessage());
                            renderSession();
                        }
                    });
                }
            }
        });
    }

    private void confirmStop() {
        final RemoteClient.Session s = session;
        if (s == null || !s.busy || s.runId == null || s.runId.isEmpty() || stopping || token == null) return;
        new AlertDialog.Builder(this)
                .setTitle(R.string.stop_title)
                .setMessage(R.string.stop_message)
                .setNegativeButton(R.string.cancel, null)
                .setPositiveButton(R.string.stop_confirm, new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface dialog, int which) {
                        doStop(s.runId);
                    }
                })
                .show();
    }

    private void doStop(String runId) {
        final String t = token;
        final String base = baseUrl;
        if (t == null || base == null) return;
        stopping = true;
        renderSession();
        io.execute(new Runnable() {
            @Override
            public void run() {
                try {
                    RemoteClient.stop(base, t, runId);
                    mainHandler.post(new Runnable() {
                        @Override
                        public void run() {
                            stopping = false;
                            if (stale(t) || isFinishing() || isDestroyed()) return;
                            renderSession();
                            refreshNow(false);
                        }
                    });
                } catch (final RemoteClient.ApiException e) {
                    mainHandler.post(new Runnable() {
                        @Override
                        public void run() {
                            stopping = false;
                            if (stale(t) || isFinishing() || isDestroyed()) return;
                            if (e.status == 401 || e.status == 403 || e.status == 404 || e.status == 410) {
                                expireSession(getString(R.string.share_stopped));
                                return;
                            }
                            bannerSticky = true;
                            connBanner.setVisibility(View.VISIBLE);
                            connBanner.setText("停止失败：" + e.getMessage());
                            renderSession();
                        }
                    });
                }
            }
        });
    }

    private void scrollMessagesToBottom() {
        messageScroll.post(new Runnable() {
            @Override
            public void run() {
                messageScroll.fullScroll(View.FOCUS_DOWN);
            }
        });
    }

    private void updateSendEnabled() {
        boolean ready = token != null && !sending && promptInput.getText().toString().trim().length() > 0;
        sendBtn.setEnabled(ready);
    }

    private void renderSession() {
        RemoteClient.Session s = session;
        String title = s != null && s.title != null && !s.title.trim().isEmpty() ? s.title.trim() : "（未命名会话）";
        sessionTitle.setText(title);
        StringBuilder meta = new StringBuilder();
        if (s != null) {
            meta.append(s.busy ? getString(R.string.busy) : getString(R.string.idle));
            if (s.busy && s.runId != null && !s.runId.isEmpty()) meta.append(" · ").append(shortId(s.runId));
        } else {
            meta.append(getString(R.string.connecting));
        }
        if (tokenExpiresAt > 0) meta.append(" · ").append(getString(R.string.token_expiry, formatTime(tokenExpiresAt)));
        if (baseUrl != null && !baseUrl.isEmpty()) meta.append(" · ").append(baseUrl);
        sessionMeta.setText(meta.toString());

        truncatedNote.setVisibility(s != null && s.truncated ? View.VISIBLE : View.GONE);

        boolean serverPending = s != null && s.pending;
        if (serverPending) {
            pendingBanner.setVisibility(View.VISIBLE);
            String text = lastSentText != null ? lastSentText : "";
            pendingBanner.setText(text.isEmpty() ? getString(R.string.pending_waiting) : getString(R.string.pending_banner, text));
        } else if (pendingLocal) {
            pendingBanner.setVisibility(View.VISIBLE);
            pendingBanner.setText(R.string.pending_waiting);
        } else {
            pendingBanner.setVisibility(View.GONE);
        }

        boolean canStop = s != null && s.busy && s.runId != null && !s.runId.isEmpty();
        stopBtn.setVisibility(canStop ? View.VISIBLE : View.GONE);
        stopBtn.setEnabled(canStop && !stopping);
        stopBtn.setText(stopping ? R.string.stopping : R.string.stop);

        sendBtn.setText(sending ? R.string.sending : R.string.send);
        updateSendEnabled();
        renderMessages(s);
    }

    private void renderMessages(RemoteClient.Session s) {
        final int count = s == null ? 0 : s.messages.size();
        String sig = buildSig(s);
        boolean same = sig.equals(lastRenderSig) && messageList.getChildCount() > 0;
        if (same) return;
        boolean hadMessages = messageList.getChildCount() > 0;
        boolean nearBottom = !hadMessages
                || messageScroll.getScrollY() + messageScroll.getHeight() >= messageList.getHeight() - dp(48);
        lastRenderSig = sig;
        messageList.removeAllViews();
        if (count == 0) {
            TextView empty = new TextView(this);
            empty.setText(R.string.empty_messages);
            empty.setTextColor(getResources().getColor(R.color.sub));
            empty.setTextSize(13f);
            empty.setGravity(android.view.Gravity.CENTER);
            LinearLayout.LayoutParams elp = new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
            elp.topMargin = dp(28);
            messageList.addView(empty, elp);
            return;
        }
        int from = Math.max(0, count - MAX_MESSAGES_SHOWN);
        int maxWidth = (int) (getResources().getDisplayMetrics().widthPixels * 0.82f);
        for (int i = from; i < count; i++) {
            RemoteClient.Message m = s.messages.get(i);
            TextView tv = new TextView(this);
            tv.setText(m.text);
            tv.setTextSize(15f);
            tv.setLineSpacing(dp(3), 1.0f);
            tv.setPadding(dp(12), dp(9), dp(12), dp(9));
            tv.setTextIsSelectable(true);
            boolean mine = "user".equals(m.role);
            if (mine) {
                tv.setBackgroundResource(R.drawable.bg_bubble_user);
                tv.setTextColor(getResources().getColor(R.color.white));
            } else {
                tv.setBackgroundResource(R.drawable.bg_bubble_assistant);
                tv.setTextColor(getResources().getColor(R.color.ink));
            }
            tv.setMaxWidth(maxWidth);
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
            lp.topMargin = dp(6);
            lp.gravity = mine ? android.view.Gravity.END : android.view.Gravity.START;
            messageList.addView(tv, lp);
        }
        if (nearBottom) {
            messageScroll.post(new Runnable() {
                @Override
                public void run() {
                    messageScroll.fullScroll(View.FOCUS_DOWN);
                }
            });
        }
    }

    private boolean containsUserMessage(RemoteClient.Session s, String text) {
        if (s == null || text == null) return false;
        String want = text.trim();
        if (want.isEmpty()) return false;
        for (int i = s.messages.size() - 1; i >= 0 && i >= s.messages.size() - 6; i--) {
            RemoteClient.Message m = s.messages.get(i);
            if ("user".equals(m.role) && want.equals(m.text.trim())) return true;
        }
        return false;
    }

    private String buildSig(RemoteClient.Session s) {
        if (s == null) return "null";
        StringBuilder sb = new StringBuilder();
        sb.append(s.messages.size()).append('|').append(s.busy).append('|').append(s.truncated);
        if (!s.messages.isEmpty()) {
            RemoteClient.Message last = s.messages.get(s.messages.size() - 1);
            RemoteClient.Message first = s.messages.get(0);
            sb.append('|').append(last.role).append(':').append(last.text.length()).append(':').append(last.text.hashCode());
            sb.append('|').append(first.role).append(':').append(first.text.length()).append(':').append(first.text.hashCode());
        }
        return sb.toString();
    }

    private static long normalizeEpochMs(long value) {
        if (value <= 0) return 0L;
        return value < 100000000000L ? value * 1000L : value;
    }

    private static String formatTime(long epochMs) {
        if (epochMs <= 0) return "";
        try {
            return new SimpleDateFormat("HH:mm", Locale.getDefault()).format(new Date(epochMs));
        } catch (Exception e) {
            return "";
        }
    }

    private static String shortId(String id) {
        if (id == null) return "";
        return id.length() > 12 ? id.substring(0, 12) : id;
    }

    private int dp(int value) {
        return (int) (value * getResources().getDisplayMetrics().density + 0.5f);
    }
}
