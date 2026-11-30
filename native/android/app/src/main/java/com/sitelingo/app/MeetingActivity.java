package com.sitelingo.app;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Bundle;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import java.util.Arrays;

public final class MeetingActivity extends Activity {
    private static final int MICROPHONE = 101;
    private static final int DOCUMENT = 102;
    private final Uri origin = Uri.parse(SiteLingoBuild.SERVER_URL);
    private WebView web;
    private PermissionRequest recording;
    private ValueCallback<Uri[]> files;

    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        web = new WebView(this);
        web.getSettings().setJavaScriptEnabled(true);
        web.getSettings().setDomStorageEnabled(true);
        web.getSettings().setAllowFileAccess(false);
        web.getSettings().setAllowContentAccess(false);
        web.getSettings().setMixedContentMode(android.webkit.WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return request.isForMainFrame() && !matches(request.getUrl());
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public void onPermissionRequest(PermissionRequest request) {
                runOnUiThread(() -> askMicrophone(request));
            }
            @Override public void onPermissionRequestCanceled(PermissionRequest request) {
                if (recording == request) recording = null;
            }
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> receiver, FileChooserParams params) {
                if (!matches(Uri.parse(view.getUrl() == null ? "" : view.getUrl()))) return false;
                if (files != null) files.onReceiveValue(null);
                files = receiver;
                try {
                    startActivityForResult(params.createIntent(), DOCUMENT);
                } catch (ActivityNotFoundException unavailable) {
                    files.onReceiveValue(null);
                    files = null;
                }
                return true;
            }
        });
        setContentView(web);
        if (matches(origin)) web.loadUrl(origin.toString());
    }

    private boolean matches(Uri candidate) {
        return "https".equals(candidate.getScheme()) && origin.getHost() != null
            && origin.getHost().equals(candidate.getHost())
            && port(candidate) == port(origin);
    }

    private int port(Uri uri) { return uri.getPort() == -1 ? 443 : uri.getPort(); }

    private void askMicrophone(PermissionRequest request) {
        boolean audioOnly = request.getResources().length == 1
            && Arrays.asList(request.getResources()).contains(PermissionRequest.RESOURCE_AUDIO_CAPTURE);
        if (!audioOnly || !matches(request.getOrigin())) {
            request.deny();
        } else if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
            request.grant(new String[] { PermissionRequest.RESOURCE_AUDIO_CAPTURE });
        } else if (recording == null) {
            recording = request;
            requestPermissions(new String[] { Manifest.permission.RECORD_AUDIO }, MICROPHONE);
        } else {
            request.deny();
        }
    }

    @Override public void onRequestPermissionsResult(int code, String[] permission, int[] grant) {
        super.onRequestPermissionsResult(code, permission, grant);
        if (code != MICROPHONE || recording == null) return;
        if (grant.length == 1 && grant[0] == PackageManager.PERMISSION_GRANTED) {
            recording.grant(new String[] { PermissionRequest.RESOURCE_AUDIO_CAPTURE });
        } else {
            recording.deny();
        }
        recording = null;
    }

    @Override protected void onActivityResult(int code, int result, Intent payload) {
        super.onActivityResult(code, result, payload);
        if (code == DOCUMENT && files != null) {
            files.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result, payload));
            files = null;
        }
    }

    @Override protected void onDestroy() {
        if (recording != null) recording.deny();
        if (files != null) files.onReceiveValue(null);
        web.destroy();
        super.onDestroy();
    }
}
