package ai.lusor.local.ui;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ClipData;
import android.content.ClipDescription;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Bundle;
import android.os.PersistableBundle;
import android.provider.Settings;
import android.text.TextUtils;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.Switch;
import android.widget.TextView;
import android.widget.Toast;

import java.io.IOException;

import ai.lusor.local.BuildConfig;
import ai.lusor.local.LocalApp;
import ai.lusor.local.LocalStore;
import ai.lusor.local.R;
import ai.lusor.local.engine.EngineController;
import ai.lusor.local.server.ControlService;
import ai.lusor.local.server.LocalControlServer;
import ai.lusor.local.shizuku.ShizukuBridge;

public final class MainActivity extends Activity {

    private static final int REQ_NOTIFICATIONS = 101;
    private static final int REQ_SHIZUKU = 102;

    private TextView modePill;
    private TextView serverStatusText;
    private TextView serverAddressText;
    private Button startServerButton;
    private Button stopServerButton;
    private Switch lanSwitch;
    private LinearLayout tokenSection;
    private TextView tokenValueText;
    private Button tokenRevealButton;

    private TextView a11yStatusText;
    private TextView notifyStatusText;
    private Switch overlaySwitch;
    private TextView dexStatusText;
    private TextView shizukuStatusText;
    private Button dexConnectButton;
    private Button shizukuGrantButton;

    private boolean tokenRevealed;
    private boolean updatingUi;
    private final Runnable stateListener = () -> runOnUiThread(this::refreshUi);

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(buildLayout());
        requestNotificationPermissionIfNeeded();
        if (savedInstanceState == null && !LocalApp.get().server().isRunningOrStarting()) {
            ControlService.startServer(this);
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        EngineController.addStateListener(stateListener);
        refreshUi();
    }

    @Override
    protected void onPause() {
        EngineController.removeStateListener(stateListener);
        super.onPause();
    }

    private View buildLayout() {
        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        scroll.setBackgroundColor(getColor(R.color.page_bg));

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        int pad = dp(20);
        root.setPadding(pad, dp(24), pad, dp(32));
        scroll.addView(root, new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        root.addView(buildHeader());
        root.addView(spacer(16));
        root.addView(buildServerCard());
        root.addView(spacer(16));
        root.addView(buildSetupCard());

        return scroll;
    }

    private View buildHeader() {
        LinearLayout header = new LinearLayout(this);
        header.setOrientation(LinearLayout.HORIZONTAL);
        header.setGravity(Gravity.CENTER_VERTICAL);

        LinearLayout titles = new LinearLayout(this);
        titles.setOrientation(LinearLayout.VERTICAL);
        LinearLayout.LayoutParams titleLp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        header.addView(titles, titleLp);

        TextView title = new TextView(this);
        title.setText(getString(R.string.app_name));
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 24);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        title.setTextColor(getColor(R.color.text_primary));
        titles.addView(title);

        TextView subtitle = new TextView(this);
        subtitle.setText(getString(R.string.header_subtitle, BuildConfig.VERSION_NAME));
        subtitle.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        subtitle.setTextColor(getColor(R.color.text_secondary));
        titles.addView(subtitle);

        modePill = new TextView(this);
        modePill.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        modePill.setTypeface(Typeface.DEFAULT_BOLD);
        modePill.setPadding(dp(12), dp(6), dp(12), dp(6));
        header.addView(modePill);

        return header;
    }

    private View buildServerCard() {
        LinearLayout card = makeCard();

        card.addView(sectionTitle(getString(R.string.section_local_control_server)));

        serverStatusText = bodyText("");
        card.addView(serverStatusText);

        serverAddressText = new TextView(this);
        serverAddressText.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        serverAddressText.setTypeface(Typeface.MONOSPACE);
        serverAddressText.setTextColor(getColor(R.color.text_primary));
        serverAddressText.setPadding(0, dp(4), 0, dp(12));
        card.addView(serverAddressText);

        LinearLayout serverButtons = new LinearLayout(this);
        serverButtons.setOrientation(LinearLayout.HORIZONTAL);
        startServerButton = primaryButton(getString(R.string.action_start_server), v -> {
            if (!shouldStopOnToggle(LocalApp.get().server())) {
                ControlService.startServer(this);
            }
            refreshUi();
        });
        stopServerButton = secondaryButton(getString(R.string.action_stop_server), v -> {
            if (shouldStopOnToggle(LocalApp.get().server())) {
                ControlService.stopServer(this);
            }
            refreshUi();
        });
        serverButtons.addView(startServerButton, new LinearLayout.LayoutParams(
                0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        serverButtons.addView(hSpacer(8));
        serverButtons.addView(stopServerButton, new LinearLayout.LayoutParams(
                0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        card.addView(serverButtons);

        card.addView(divider());

        LinearLayout lanRow = new LinearLayout(this);
        lanRow.setOrientation(LinearLayout.HORIZONTAL);
        lanRow.setGravity(Gravity.CENTER_VERTICAL);

        LinearLayout lanCopy = new LinearLayout(this);
        lanCopy.setOrientation(LinearLayout.VERTICAL);
        TextView lanTitle = rowTitle(getString(R.string.lan_title));
        TextView lanSub = bodyText(getString(R.string.lan_subtitle));
        lanCopy.addView(lanTitle);
        lanCopy.addView(lanSub);
        lanRow.addView(lanCopy, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        lanSwitch = new Switch(this);
        lanSwitch.setOnCheckedChangeListener((btn, checked) -> {
            if (updatingUi) return;
            LocalApp.get().store().setLanEnabled(checked);
            if (!checked) tokenRevealed = false;
            if (LocalApp.get().server().isRunningOrStarting()) {
                ControlService.restartServer(this);
            }
            refreshUi();
        });
        lanRow.addView(lanSwitch);
        card.addView(lanRow);

        tokenSection = new LinearLayout(this);
        tokenSection.setOrientation(LinearLayout.VERTICAL);
        tokenSection.setPadding(0, dp(12), 0, 0);

        TextView tokenLabel = bodyText(getString(R.string.bearer_token_label));
        tokenSection.addView(tokenLabel);

        tokenValueText = new TextView(this);
        tokenValueText.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        tokenValueText.setTypeface(Typeface.MONOSPACE);
        tokenValueText.setTextColor(getColor(R.color.text_primary));
        tokenValueText.setPadding(0, dp(6), 0, dp(8));
        tokenValueText.setSingleLine(false);
        tokenSection.addView(tokenValueText);

        LinearLayout tokenButtons = new LinearLayout(this);
        tokenButtons.setOrientation(LinearLayout.HORIZONTAL);
        tokenRevealButton = secondaryButton(getString(R.string.action_show), v -> {
            tokenRevealed = !tokenRevealed;
            refreshUi();
        });
        Button copyBtn = secondaryButton(getString(R.string.action_copy_token), v -> copyBearerToken());
        Button rotateBtn = secondaryButton(getString(R.string.action_rotate_token), v -> rotateBearerToken());

        LinearLayout.LayoutParams btnLp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        tokenButtons.addView(tokenRevealButton, btnLp);
        tokenButtons.addView(hSpacer(8));
        tokenButtons.addView(copyBtn, btnLp);
        tokenButtons.addView(hSpacer(8));
        tokenButtons.addView(rotateBtn, btnLp);
        tokenSection.addView(tokenButtons);

        card.addView(tokenSection);
        return card;
    }

    private View buildSetupCard() {
        LinearLayout card = makeCard();
        card.addView(sectionTitle(getString(R.string.section_setup_and_features)));

        a11yStatusText = bodyText("");
        card.addView(buildActionRow(
                getString(R.string.setup_accessibility_title),
                a11yStatusText,
                secondaryButton(
                        getString(R.string.action_open_settings),
                        v -> openSettings(Settings.ACTION_ACCESSIBILITY_SETTINGS))));

        card.addView(divider());

        notifyStatusText = bodyText("");
        card.addView(buildActionRow(
                getString(R.string.setup_notifications_title),
                notifyStatusText,
                secondaryButton(
                        getString(R.string.action_open_settings),
                        v -> openSettings(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS))));

        card.addView(divider());

        LinearLayout overlayRow = new LinearLayout(this);
        overlayRow.setOrientation(LinearLayout.HORIZONTAL);
        overlayRow.setGravity(Gravity.CENTER_VERTICAL);
        LinearLayout overlayText = new LinearLayout(this);
        overlayText.setOrientation(LinearLayout.VERTICAL);
        overlayText.addView(rowTitle(getString(R.string.setup_overlay_title)));
        overlayText.addView(bodyText(getString(R.string.setup_overlay_subtitle)));
        overlayRow.addView(overlayText, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        overlaySwitch = new Switch(this);
        overlaySwitch.setOnCheckedChangeListener((btn, checked) -> {
            if (updatingUi) return;
            try {
                LocalApp.get().engine().setOverlay(checked);
            } catch (Exception e) {
                toast(e.getMessage());
            }
            refreshUi();
        });
        overlayRow.addView(overlaySwitch);
        card.addView(overlayRow);

        card.addView(divider());

        card.addView(rowTitle(getString(R.string.setup_dex_title)));
        dexStatusText = bodyText("");
        card.addView(dexStatusText);
        shizukuStatusText = bodyText("");
        shizukuStatusText.setPadding(0, dp(2), 0, dp(10));
        card.addView(shizukuStatusText);

        LinearLayout dexButtons = new LinearLayout(this);
        dexButtons.setOrientation(LinearLayout.HORIZONTAL);

        Button pairBtn = secondaryButton(getString(R.string.action_pair), v -> startWirelessPairing());
        dexConnectButton = primaryButton(getString(R.string.action_connect), v -> {
            if (LocalApp.get().engine().dex().isConnected()) {
                ControlService.disconnectDex(this);
            } else {
                ControlService.connectDex(this);
                toast(getString(R.string.toast_connecting_dex));
            }
        });
        shizukuGrantButton = secondaryButton(
                getString(R.string.action_grant_shizuku),
                v -> ShizukuBridge.requestPermission(REQ_SHIZUKU));

        LinearLayout.LayoutParams half = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        dexButtons.addView(pairBtn, half);
        dexButtons.addView(hSpacer(8));
        dexButtons.addView(dexConnectButton, half);
        card.addView(dexButtons);
        card.addView(spacer(8));
        card.addView(shizukuGrantButton, fullWidthLp());

        return card;
    }

    private void refreshUi() {
        updatingUi = true;
        try {
            EngineController engine = LocalApp.get().engine();
            LocalControlServer server = LocalApp.get().server();
            LocalStore store = LocalApp.get().store();

            String mode = engine.activeMode();
            if ("dex".equals(mode)) {
                stylePill(modePill, getString(R.string.mode_full_access_dex), R.color.pill_dex_bg, R.color.pill_dex_text);
            } else if ("accessibility".equals(mode)) {
                stylePill(modePill, getString(R.string.mode_accessibility), R.color.pill_a11y_bg, R.color.pill_a11y_text);
            } else {
                stylePill(modePill, getString(R.string.mode_setup_needed), R.color.pill_warn_bg, R.color.pill_warn_text);
            }

            boolean running = server.isRunning();
            boolean active = running || shouldStopOnToggle(server);
            updateServerActionButtons(startServerButton, stopServerButton, active);
            serverStatusText.setText(serverStatusLabel(this, running, active));
            serverAddressText.setText(serverAddressLabel(this, running, active, server, store));

            boolean lan = store.isLanEnabled();
            lanSwitch.setChecked(lan);
            tokenSection.setVisibility(lan ? View.VISIBLE : View.GONE);
            if (lan) {
                try {
                    String token = store.getOrCreateBearerToken();
                    tokenValueText.setText(tokenRevealed ? token : LocalStore.maskToken(token));
                    tokenRevealButton.setText(getString(tokenRevealed ? R.string.action_hide : R.string.action_show));
                } catch (IOException e) {
                    tokenValueText.setText(getString(R.string.bearer_token_unavailable));
                }
            }

            boolean a11yOn = engine.accessibility().isConnected();
            a11yStatusText.setText(getString(a11yOn
                    ? R.string.setup_accessibility_enabled
                    : R.string.setup_accessibility_disabled));

            boolean notifyOn = engine.notifications().isListenerConnected();
            int notifCount = engine.notifications().count();
            notifyStatusText.setText(notifyOn
                    ? getString(R.string.setup_notifications_enabled, notifCount)
                    : getString(R.string.setup_notifications_disabled));

            overlaySwitch.setEnabled(a11yOn);
            overlaySwitch.setChecked(a11yOn && engine.accessibility().isOverlayEnabled());

            boolean dexConnected = engine.dex().isConnected();
            dexStatusText.setText(dexConnected
                    ? getString(R.string.dex_connected_via, formatDexTransportName(engine.dex().transportName()))
                    : engine.dex().formatStatus(this));
            dexConnectButton.setText(getString(dexConnected ? R.string.action_disconnect : R.string.action_connect));

            boolean shizukuAvail = ShizukuBridge.isBinderAvailable();
            boolean shizukuUsable = ShizukuBridge.isUsable();
            if (shizukuUsable) {
                shizukuStatusText.setText(getString(R.string.shizuku_status_ready));
                shizukuGrantButton.setVisibility(View.GONE);
            } else if (shizukuAvail) {
                shizukuStatusText.setText(getString(R.string.shizuku_status_permission_required));
                shizukuGrantButton.setVisibility(View.VISIBLE);
            } else {
                shizukuStatusText.setText(getString(R.string.shizuku_status_not_running));
                shizukuGrantButton.setVisibility(View.GONE);
            }
        } finally {
            updatingUi = false;
        }
    }

    private String formatDexTransportName(String transportName) {
        if ("shizuku".equals(transportName)) {
            return getString(R.string.dex_transport_shizuku);
        }
        if ("adb".equals(transportName)) {
            return getString(R.string.dex_transport_wireless_debugging);
        }
        return transportName;
    }

    static boolean shouldStopOnToggle(LocalControlServer server) {
        return server.isRunningOrStarting();
    }

    static void updateServerActionButtons(Button startButton, Button stopButton, boolean active) {
        updateActionButtonEnabled(startButton, !active);
        updateActionButtonEnabled(stopButton, active);
    }

    private static void updateActionButtonEnabled(Button button, boolean enabled) {
        button.setEnabled(enabled);
        button.setAlpha(enabled ? 1f : 0.45f);
        if (!enabled) {
            button.cancelPendingInputEvents();
            button.setPressed(false);
        }
    }

    static String serverStatusLabel(Context context, boolean running, boolean runningOrStarting) {
        if (running) return context.getString(R.string.server_status_running);
        return context.getString(runningOrStarting ? R.string.server_status_starting : R.string.server_status_stopped);
    }

    static String serverAddressLabel(
            Context context,
            boolean running,
            boolean runningOrStarting,
            LocalControlServer server,
            LocalStore store) {
        if (running) return server.displayAddress();
        String host = store.isLanEnabled() ? "0.0.0.0" : "127.0.0.1";
        return context.getString(
                runningOrStarting ? R.string.server_address_starting : R.string.server_address_stopped,
                host,
                store.getPort());
    }

    private void startWirelessPairing() {
        ControlService.PairingNotificationState state = ControlService.checkPairingNotifications(this);
        if (state != ControlService.PairingNotificationState.AVAILABLE) {
            showPairingNotificationsRequiredDialog(state);
            return;
        }
        ControlService.startPairingWatch(this);
        toast(getString(R.string.toast_pairing_instructions));
        openSettings(Settings.ACTION_APPLICATION_DEVELOPMENT_SETTINGS);
    }

    private void showPairingNotificationsRequiredDialog(ControlService.PairingNotificationState state) {
        String message = state == ControlService.PairingNotificationState.CHANNEL_DISABLED
                ? getString(R.string.dialog_pairing_notifications_channel_disabled)
                : getString(R.string.dialog_pairing_notifications_disabled);
        AlertDialog.Builder builder = new AlertDialog.Builder(this)
                .setTitle(getString(R.string.dialog_pairing_notifications_title))
                .setMessage(message)
                .setPositiveButton(
                        getString(R.string.action_open_notification_settings),
                        (dialog, which) -> openNotificationSettings(state))
                .setNegativeButton(getString(R.string.action_cancel), null);
        if (state == ControlService.PairingNotificationState.PERMISSION_DENIED && Build.VERSION.SDK_INT >= 33) {
            builder.setNeutralButton(
                    getString(R.string.action_allow_now),
                    (dialog, which) -> requestNotificationPermissionIfNeeded());
        }
        builder.show();
    }

    private void openNotificationSettings(ControlService.PairingNotificationState state) {
        try {
            Intent intent;
            if (state == ControlService.PairingNotificationState.CHANNEL_DISABLED) {
                intent = new Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS)
                        .putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName())
                        .putExtra(Settings.EXTRA_CHANNEL_ID, ControlService.CHANNEL_PAIRING);
            } else {
                intent = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                        .putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName());
            }
            startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        } catch (Exception e) {
            openSettings(Settings.ACTION_APP_NOTIFICATION_SETTINGS);
        }
    }

    private void copyBearerToken() {
        try {
            String token = LocalApp.get().store().getOrCreateBearerToken();
            ClipboardManager cm = getSystemService(ClipboardManager.class);
            if (cm == null) return;
            ClipData clip = ClipData.newPlainText(getString(R.string.clipboard_bearer_token_label), token);
            if (Build.VERSION.SDK_INT >= 33) {
                PersistableBundle extras = new PersistableBundle();
                extras.putBoolean(ClipDescription.EXTRA_IS_SENSITIVE, true);
                clip.getDescription().setExtras(extras);
            }
            cm.setPrimaryClip(clip);
            toast(getString(R.string.toast_bearer_token_copied));
        } catch (IOException e) {
            toast(getString(R.string.toast_bearer_token_copy_failed));
        }
    }

    private void rotateBearerToken() {
        try {
            LocalApp.get().server().rotateBearerToken();
            tokenRevealed = false;
            refreshUi();
            toast(getString(R.string.toast_bearer_token_rotated));
        } catch (IOException e) {
            toast(getString(R.string.toast_bearer_token_rotate_failed));
        }
    }

    private void openSettings(String action) {
        try {
            startActivity(new Intent(action).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        } catch (Exception e) {
            try {
                startActivity(new Intent(Settings.ACTION_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            } catch (Exception ignored) {
            }
        }
    }

    private void requestNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT >= 33
                && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[] {Manifest.permission.POST_NOTIFICATIONS}, REQ_NOTIFICATIONS);
        }
    }

    private LinearLayout makeCard() {
        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        int p = dp(16);
        card.setPadding(p, p, p, p);
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(getColor(R.color.card_bg));
        bg.setCornerRadius(dp(14));
        bg.setStroke(dp(1), getColor(R.color.card_stroke));
        card.setBackground(bg);
        return card;
    }

    private LinearLayout buildActionRow(String titleText, TextView statusView, Button actionButton) {
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        LinearLayout left = new LinearLayout(this);
        left.setOrientation(LinearLayout.VERTICAL);
        left.setPadding(0, 0, dp(12), 0);
        left.addView(rowTitle(titleText));
        left.addView(statusView);
        row.addView(left, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        row.addView(actionButton);
        return row;
    }

    private void stylePill(TextView pill, String text, int bgColorRes, int textColorRes) {
        pill.setText(text);
        pill.setTextColor(getColor(textColorRes));
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(getColor(bgColorRes));
        bg.setCornerRadius(dp(999));
        pill.setBackground(bg);
    }

    private TextView sectionTitle(String text) {
        TextView tv = new TextView(this);
        tv.setText(text);
        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        tv.setTypeface(Typeface.DEFAULT_BOLD);
        tv.setTextColor(getColor(R.color.text_primary));
        tv.setPadding(0, 0, 0, dp(10));
        return tv;
    }

    private TextView rowTitle(String text) {
        TextView tv = new TextView(this);
        tv.setText(text);
        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        tv.setTypeface(Typeface.DEFAULT_BOLD);
        tv.setTextColor(getColor(R.color.text_primary));
        return tv;
    }

    private TextView bodyText(String text) {
        TextView tv = new TextView(this);
        tv.setText(text);
        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        tv.setTextColor(getColor(R.color.text_secondary));
        return tv;
    }

    private Button primaryButton(String text, View.OnClickListener listener) {
        Button b = styledButton(text, R.color.accent, R.color.accent_text);
        b.setOnClickListener(listener);
        return b;
    }

    private Button secondaryButton(String text, View.OnClickListener listener) {
        Button b = styledButton(text, R.color.button_secondary_bg, R.color.button_secondary_text);
        b.setOnClickListener(listener);
        return b;
    }

    private Button styledButton(String text, int bgRes, int textRes) {
        Button b = new Button(this);
        b.setText(text);
        b.setAllCaps(false);
        b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        b.setTypeface(Typeface.DEFAULT_BOLD);
        b.setTextColor(getColor(textRes));
        b.setEllipsize(TextUtils.TruncateAt.END);
        b.setSingleLine(true);
        b.setPadding(dp(14), dp(10), dp(14), dp(10));
        b.setMinimumHeight(dp(40));
        b.setMinimumWidth(0);
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(getColor(bgRes));
        bg.setCornerRadius(dp(10));
        b.setBackground(bg);
        return b;
    }

    private View divider() {
        View v = new View(this);
        v.setBackgroundColor(getColor(R.color.card_stroke));
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(1));
        lp.topMargin = dp(14);
        lp.bottomMargin = dp(14);
        v.setLayoutParams(lp);
        return v;
    }

    private View spacer(int dpHeight) {
        View v = new View(this);
        v.setLayoutParams(new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(dpHeight)));
        return v;
    }

    private View hSpacer(int dpWidth) {
        View v = new View(this);
        v.setLayoutParams(new LinearLayout.LayoutParams(dp(dpWidth), 1));
        return v;
    }

    private LinearLayout.LayoutParams fullWidthLp() {
        return new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private void toast(String message) {
        if (message == null || message.isEmpty()) return;
        Toast.makeText(this, message, Toast.LENGTH_SHORT).show();
    }
}
