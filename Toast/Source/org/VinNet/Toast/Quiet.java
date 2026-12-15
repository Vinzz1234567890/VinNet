package org.VinNet.Toast;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.os.IBinder;

import java.lang.reflect.InvocationTargetException;
import java.util.Collections;
import java.util.List;

public final class Quiet {

        private static final String PACKAGE = "org.VinNet.Toast";
        private static final String CHANNEL_ID = "com.android.server.wm.AlertWindowNotification - " + PACKAGE;
        private static final String SYSTEM_PACKAGE = "android";
        private static final int SYSTEM_UID = 1000;

        private Quiet() {
        }

        public static void main(String[] args) {
                try {
                        NotificationChannel channel = new NotificationChannel(
                                        CHANNEL_ID, CHANNEL_ID, NotificationManager.IMPORTANCE_NONE);

                        Class<?> sliceClass = Class.forName("android.content.pm.ParceledListSlice");
                        Object slice = sliceClass.getConstructor(List.class)
                                        .newInstance(Collections.singletonList(channel));

                        Object manager = notificationManager();
                        Class<?> managerClass = Class.forName("android.app.INotificationManager");

                        managerClass.getMethod("createNotificationChannelsForPackage", String.class, int.class,
                                        sliceClass)
                                        .invoke(manager, SYSTEM_PACKAGE, SYSTEM_UID, slice);

                        Throwable updateError = null;
                        try {
                                managerClass
                                                .getMethod("updateNotificationChannelForPackage", String.class,
                                                                int.class,
                                                                NotificationChannel.class)
                                                .invoke(manager, SYSTEM_PACKAGE, SYSTEM_UID, channel);
                        } catch (NoSuchMethodException legacy) {
                                try {
                                        managerClass
                                                        .getMethod("updateNotificationChannelForPackage", String.class,
                                                                        int.class,
                                                                        NotificationChannel.class, boolean.class)
                                                        .invoke(manager, SYSTEM_PACKAGE, SYSTEM_UID, channel, false);
                                } catch (Throwable error) {
                                        updateError = error;
                                }
                        } catch (Throwable error) {
                                updateError = error;
                        }

                        NotificationChannel current;
                        try {
                                current = (NotificationChannel) managerClass
                                                .getMethod("getNotificationChannelForPackage", String.class, int.class,
                                                                String.class,
                                                                String.class, boolean.class)
                                                .invoke(manager, SYSTEM_PACKAGE, SYSTEM_UID, CHANNEL_ID, null, false);
                        } catch (NoSuchMethodException legacy) {
                                current = (NotificationChannel) managerClass
                                                .getMethod("getNotificationChannelForPackage", String.class, int.class,
                                                                String.class)
                                                .invoke(manager, SYSTEM_PACKAGE, SYSTEM_UID, CHANNEL_ID);
                        }
                        if (current == null)
                                throw new IllegalStateException("channel missing");
                        int importance = current.getImportance();
                        if (importance != NotificationManager.IMPORTANCE_NONE) {
                                throw new IllegalStateException("importance still " + importance
                                                + (updateError == null ? "" : " (" + updateError + ")"));
                        }
                        System.out.println("quiet: " + CHANNEL_ID);
                } catch (Throwable error) {
                        Throwable cause = error instanceof InvocationTargetException && error.getCause() != null
                                        ? error.getCause()
                                        : error;
                        System.err.println("quiet failed: " + cause);
                        System.exit(1);
                }
        }

        private static Object notificationManager() throws Exception {
                Class<?> serviceManager = Class.forName("android.os.ServiceManager");
                IBinder binder = (IBinder) serviceManager.getMethod("getService", String.class)
                                .invoke(null, "notification");
                if (binder == null) {
                        throw new IllegalStateException("notification service unavailable");
                }
                return Class.forName("android.app.INotificationManager$Stub")
                                .getMethod("asInterface", IBinder.class)
                                .invoke(null, binder);
        }
}