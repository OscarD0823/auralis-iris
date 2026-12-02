package io.github.oscard0823.auralisiris;

import android.content.ClipData;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.Uri;
import android.os.Parcelable;
import android.os.Process;
import android.provider.OpenableColumns;
import android.webkit.WebResourceResponse;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayDeque;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

final class SharedDocuments {
    private static final int MAX_INPUT = 40 * 1024 * 1024;
    private static final int MAX_ENTRIES = 120;

    private final Context context;
    private final ArrayDeque<Batch> waiting = new ArrayDeque<>();
    private Batch active;

    SharedDocuments(Context context) {
        this.context = context;
    }

    static boolean isShare(Intent intent) {
        String action = intent.getAction();
        return Intent.ACTION_SEND.equals(action) || Intent.ACTION_SEND_MULTIPLE.equals(action);
    }

    void receive(Intent intent) {
        Batch batch = new Batch();
        Set<Uri> uris = attachments(intent);
        if (uris.isEmpty()) batch.skipped++;
        for (Uri uri : uris) {
            try {
                if (batch.entries.size() >= MAX_ENTRIES || !readable(uri)) {
                    batch.skipped++;
                    continue;
                }
                ContentResolver resolver = context.getContentResolver();
                String type = resolver.getType(uri);
                if (type == null) type = intent.getType();
                if (type == null) type = "";
                String name = displayName(resolver, uri, type);
                batch.add(uri, name, type);
            } catch (RuntimeException | JSONException e) {
                batch.skipped++;
            }
        }
        synchronized (this) {
            waiting.addLast(batch);
        }
    }

    synchronized String take() {
        if (active != null) return "";
        active = waiting.pollFirst();
        if (active == null) return "";
        return active.json();
    }

    synchronized void finish() {
        active = null;
    }

    WebResourceResponse open(String id) {
        Uri uri;
        synchronized (this) {
            uri = active == null ? null : active.entries.get(id);
        }
        if (uri == null) return LanProxy.message(404, "Archivo compartido no disponible.");
        try {
            InputStream data = context.getContentResolver().openInputStream(uri);
            if (data == null) throw new IOException("Missing stream");
            // One extra byte lets the web importer distinguish an oversized file from an exact fit.
            InputStream limited = new FilterInputStream(data) {
                private int remaining = MAX_INPUT + 1;

                @Override public int read() throws IOException {
                    if (remaining == 0) return -1;
                    int value = super.read();
                    if (value >= 0) remaining--;
                    return value;
                }

                @Override public int read(byte[] bytes, int offset, int length) throws IOException {
                    if (remaining == 0) return -1;
                    int count = super.read(bytes, offset, Math.min(length, remaining));
                    if (count > 0) remaining -= count;
                    return count;
                }
            };
            return new WebResourceResponse("application/octet-stream", null, 200, "OK",
                    Collections.singletonMap("Cache-Control", "no-store"), limited);
        } catch (IOException | RuntimeException e) {
            return LanProxy.message(404, "No se pudo leer el archivo compartido.");
        }
    }

    private boolean readable(Uri uri) {
        if (!ContentResolver.SCHEME_CONTENT.equals(uri.getScheme())
                || (context.getPackageName() + ".files").equals(uri.getAuthority())) return false;
        return context.checkUriPermission(uri, Process.myPid(), Process.myUid(), Intent.FLAG_GRANT_READ_URI_PERMISSION)
                == PackageManager.PERMISSION_GRANTED;
    }

    private static Set<Uri> attachments(Intent intent) {
        Set<Uri> attachments = new LinkedHashSet<>();
        try {
            if (Intent.ACTION_SEND_MULTIPLE.equals(intent.getAction())) {
                Iterable<Parcelable> streams = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
                if (streams != null) {
                    for (Parcelable value : streams) {
                        if (value instanceof Uri) attachments.add((Uri) value);
                    }
                }
            } else {
                Parcelable value = intent.getParcelableExtra(Intent.EXTRA_STREAM);
                if (value instanceof Uri) attachments.add((Uri) value);
            }
            ClipData clip = intent.getClipData();
            if (clip != null) {
                for (int index = 0; index < clip.getItemCount(); index++) {
                    Uri uri = clip.getItemAt(index).getUri();
                    if (uri != null) attachments.add(uri);
                }
            }
        } catch (RuntimeException ignored) {
            // Ignore attachments Android could not decode.
        }
        return attachments;
    }

    private static String displayName(ContentResolver resolver, Uri uri, String type) {
        String name = null;
        try (Cursor rows = resolver.query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (rows != null && rows.moveToFirst()) {
                int column = rows.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (column >= 0) name = rows.getString(column);
            }
        } catch (RuntimeException ignored) {
            // Some providers do not expose OpenableColumns.
        }
        if (name != null && !name.trim().isEmpty()) return name;
        if ("application/pdf".equals(type)) return "Documento compartido.pdf";
        return "Imagen compartida";
    }

    private static final class Batch {
        final Map<String, Uri> entries = new LinkedHashMap<>();
        final JSONArray descriptions = new JSONArray();
        int skipped;

        void add(Uri uri, String name, String type) throws JSONException {
            String id = UUID.randomUUID().toString();
            JSONObject file = new JSONObject().put("id", id).put("name", name).put("type", type);
            descriptions.put(file);
            entries.put(id, uri);
        }

        String json() {
            try {
                return new JSONObject().put("entries", descriptions).put("skipped", skipped).toString();
            } catch (JSONException e) {
                throw new IllegalStateException(e);
            }
        }
    }
}
