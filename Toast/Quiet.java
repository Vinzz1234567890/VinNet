package org.VinNet.Toast;

import android.os.IBinder;

import java.lang.reflect.Constructor;
import java.lang.reflect.Method;
import java.util.Collections;
import java.util.List;

public final class Quiet {

    private static final String CHANNEL_ID = "com.android.server.wm.AlertWindowNotification - org.VinNet.Toast";
    private static final String SYSTEM_PACKAGE = "android";
    private static final int SYSTEM_UID = 1000;
    private static final int IMPORTANCE_NONE = 0;

    private Quiet() {
    }

    public static void main(String[] args) {
        try {
            Class<?> sliceClass = Class.forName("android.content.pm.ParceledListSlice");
            Class<?> channelClass = Class.forName("android.app.NotificationChannel");
            Constructor<?> constructor = channelClass.getConstructor(String.class, CharSequence.class, int.class);
            Object channel = constructor.newInstance(CHANNEL_ID, CHANNEL_ID, IMPORTANCE_NONE);
            List<Object> channels = Collections.singletonList(channel);
            Object slice = sliceClass.getConstructor(List.class).newInstance(channels);

            Object manager = notificationManager();
            Method create = Class.forName("android.app.INotificationManager").getMethod(
                    "createNotificationChannelsForPackage", String.class, int.class, sliceClass);
            create.invoke(manager, SYSTEM_PACKAGE, SYSTEM_UID, slice);
            System.out.println("quiet: " + CHANNEL_ID);
        } catch (Throwable error) {
            System.err.println("quiet failed: " + error);
            System.exit(1);
        }
    }

    private static Object notificationManager() throws Exception {
        Class<?> serviceManager = Class.forName("android.os.ServiceManager");
        IBinder binder = (IBinder) serviceManager.getMethod("getService", String.class)
                .invoke(null, "notification");
        return Class.forName("android.app.INotificationManager$Stub")
                .getMethod("asInterface", IBinder.class)
                .invoke(null, binder);
    }
}