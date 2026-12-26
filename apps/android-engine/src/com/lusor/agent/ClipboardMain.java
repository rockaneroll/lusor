package com.lusor.agent;

import android.content.ClipData;
import android.os.IBinder;

import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;

public final class ClipboardMain {

    public static void main(String[] args) {
        boolean get = args.length == 1 && args[0].equals("get");
        boolean set = args.length == 2 && args[0].equals("set");
        if (!get && !set) exit(2, "usage: ClipboardMain get | set <base64 UTF-8 text>");
        String text = null;
        if (set) {
            try {
                text = ClipText.decode(args[1]);
            } catch (IllegalArgumentException e) {
                exit(2, "set needs base64 UTF-8 text: " + e.getMessage());
            }
        }
        try {
            if (get) System.out.println(ClipText.frame(read()));
            else write(text);
        } catch (InvocationTargetException e) {
            exit(1, "clipboard failed: " + e.getCause());
        } catch (Exception e) {
            exit(1, "clipboard failed: " + e);
        }
        exit(0, null);
    }

    private static void exit(int code, String error) {
        if (error != null) System.err.println(error);
        System.out.flush();
        System.exit(code);
    }

    private static CharSequence read() throws Exception {
        Object service = clipboard();
        Method get = method(service, "getPrimaryClip");
        ClipData clip = (ClipData) get.invoke(service, ClipText.args(get.getParameterTypes(), null));
        if (clip == null || clip.getItemCount() == 0) return null;
        ClipData.Item item = clip.getItemAt(0);
        if (item.getText() != null) return item.getText();
        return item.getUri() == null ? null : item.getUri().toString();
    }

    static void writeText(String text) throws Exception {
        write(text);
    }

    private static void write(String text) throws Exception {
        Object service = clipboard();
        Method set = method(service, "setPrimaryClip");
        set.invoke(service, ClipText.args(set.getParameterTypes(), ClipData.newPlainText(null, text)));
    }

    private static Object clipboard() throws Exception {
        IBinder binder = (IBinder) Class.forName("android.os.ServiceManager")
                .getMethod("getService", String.class).invoke(null, "clipboard");
        if (binder == null) throw new IllegalStateException("no clipboard service");
        return Class.forName("android.content.IClipboard$Stub")
                .getMethod("asInterface", IBinder.class).invoke(null, binder);
    }

    private static Method method(Object service, String name) {
        Method found = null;
        for (Method m : service.getClass().getMethods()) {
            if (m.getName().equals(name)) {
                if (found != null) throw new IllegalStateException("ambiguous " + name);
                found = m;
            }
        }
        if (found == null) throw new IllegalStateException("no " + name);
        return found;
    }
}
