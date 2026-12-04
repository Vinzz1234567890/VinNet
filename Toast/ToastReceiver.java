package org.VinNet.Toast;

import android.animation.ValueAnimator;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.BitmapShader;
import android.graphics.Canvas;
import android.graphics.Matrix;
import android.graphics.Paint;
import android.graphics.PixelFormat;
import android.graphics.RectF;
import android.graphics.Shader;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.text.TextUtils;
import android.util.Log;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewTreeObserver;
import android.view.WindowManager;
import android.view.animation.DecelerateInterpolator;
import android.widget.LinearLayout;
import android.widget.TextView;

import java.io.InputStream;

public final class ToastReceiver extends BroadcastReceiver {

    public static final String ACTION_SHOW = "org.VinNet.Toast.SHOW";
    private static final String TAG = "VinNetToast";

    private static final int FADE_IN_MS = 200;
    private static final int FADE_OUT_MS = 150;

    private static final int ACCENT_GAMING = 0xFFFF7A59;
    private static final int ACCENT_MULTITASKING = 0xFF4C9EFF;
    private static final int ACCENT_NONE = 0xFF8A93A6;

    /** The banner is a wide illustration: crop around the face, not the middle. */
    private static final float BANNER_FOCUS_X = 0.70f;
    private static final float BANNER_FOCUS_Y = 0.38f;

    /** One overlay at a time: a newer toast takes over instead of stacking. */
    private static Shown sShown;

    /** The banner is only read for a 30dp avatar; kept across toasts. */
    private static Bitmap sBanner;

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null || !ACTION_SHOW.equals(intent.getAction())) {
            return;
        }
        String text = intent.getStringExtra("text");
        if (text == null || text.isEmpty()) {
            return;
        }
        String profile = intent.getStringExtra("profile");
        long duration = intent.getIntExtra("ms", 3000);
        Log.i(TAG, "show ms=" + duration + " profile=" + profile + " text=" + text);
        show(context.getApplicationContext(), text, profile, Math.max(duration, 600), goAsync());
    }

    private static void show(final Context context, final String text, final String profile,
            final long duration, final PendingResult pending) {
        final WindowManager manager = (WindowManager) context.getSystemService(Context.WINDOW_SERVICE);
        if (manager == null) {
            pending.finish();
            return;
        }
        if (sShown != null) {
            drop(sShown);
        }

        final int accent = accentFor(profile);
        final Avatar avatar = new Avatar(context, banner(context), accent);
        final View view = buildView(context, text, accent, avatar);
        final Handler handler = new Handler(Looper.getMainLooper());
        final Shown shown = new Shown(manager, view, handler, avatar, pending);
        sShown = shown;

        final boolean animate = animationsEnabled(context);
        view.setAlpha(animate ? 0f : 1f);
        if (animate) {
            view.setScaleX(0.94f);
            view.setScaleY(0.94f);
            view.setTranslationY(dp(context, 6));
        }
        try {
            manager.addView(view, params(context));
            Log.i(TAG, "added type=" + WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY);
            view.getViewTreeObserver().addOnPreDrawListener(
                    new ViewTreeObserver.OnPreDrawListener() {
                        @Override
                        public boolean onPreDraw() {
                            view.getViewTreeObserver().removeOnPreDrawListener(this);
                            Log.i(TAG, "drawn " + view.getWidth() + "x" + view.getHeight()
                                    + " visible=" + view.isShown());
                            return true;
                        }
                    });
        } catch (Throwable error) {
            Log.e(TAG, "addView failed", error);
            drop(shown);
            return;
        }

        if (animate) {
            view.animate()
                    .alpha(1f)
                    .scaleX(1f)
                    .scaleY(1f)
                    .translationY(0f)
                    .setDuration(FADE_IN_MS)
                    .setInterpolator(new DecelerateInterpolator(1.6f))
                    .start();
        }
        avatar.drain(duration, animate);

        shown.hide = new Runnable() {
            @Override
            public void run() {
                Log.i(TAG, "removing");
                if (!animationsEnabled(context)) {
                    drop(shown);
                    return;
                }
                view.animate()
                        .alpha(0f)
                        .scaleX(0.98f)
                        .scaleY(0.98f)
                        .setDuration(FADE_OUT_MS)
                        .withEndAction(new Runnable() {
                            @Override
                            public void run() {
                                drop(shown);
                            }
                        })
                        .start();
            }
        };
        handler.postDelayed(shown.hide, Math.max(duration - FADE_OUT_MS, 500));
    }

    private static View buildView(Context context, String text, int accent, Avatar avatar) {
        LinearLayout row = new LinearLayout(context);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setMinimumHeight(dp(context, 44));
        row.setPadding(dp(context, 7), dp(context, 6), dp(context, 18), dp(context, 6));

        GradientDrawable background = new GradientDrawable(
                GradientDrawable.Orientation.TOP_BOTTOM,
                new int[] { 0xFF15171E, 0xFF05060A });
        background.setCornerRadius(dp(context, 100));
        background.setStroke(Math.max(2, dp(context, 1f)), accent);
        row.setBackground(background);

        int size = dp(context, 30);
        LinearLayout.LayoutParams avatarParams = new LinearLayout.LayoutParams(size, size);
        avatarParams.rightMargin = dp(context, 11);
        avatar.setLayoutParams(avatarParams);
        row.addView(avatar);

        TextView label = new TextView(context);
        label.setText(text);
        label.setTextColor(0xFFFFFFFF);
        label.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f);
        label.setTypeface(Typeface.create("sans-serif-medium", Typeface.BOLD));
        label.setLetterSpacing(0.015f);
        label.setSingleLine(true);
        label.setEllipsize(TextUtils.TruncateAt.END);
        label.setMaxWidth(
                Math.round(context.getResources().getDisplayMetrics().widthPixels * 0.70f));
        row.addView(label);
        return row;
    }

    private static WindowManager.LayoutParams params(Context context) {
        WindowManager.LayoutParams params = new WindowManager.LayoutParams(
                WindowManager.LayoutParams.WRAP_CONTENT,
                WindowManager.LayoutParams.WRAP_CONTENT,
                WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
                        | WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE,
                PixelFormat.TRANSLUCENT);
        params.gravity = Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL;
        params.y = dp(context, 96);
        params.windowAnimations = 0;
        params.setTitle("VinNetToast");
        return params;
    }

    private static void drop(Shown shown) {
        if (shown.hide != null) {
            shown.handler.removeCallbacks(shown.hide);
        }
        shown.avatar.stop();
        shown.view.animate().cancel();
        try {
            shown.manager.removeView(shown.view);
        } catch (Throwable ignored) {
        }
        if (shown.pending != null) {
            shown.pending.finish();
            shown.pending = null;
        }
        if (sShown == shown) {
            sShown = null;
        }
    }

    private static boolean animationsEnabled(Context context) {
        try {
            return Settings.Global.getFloat(context.getContentResolver(),
                    Settings.Global.ANIMATOR_DURATION_SCALE, 1f) > 0f;
        } catch (Throwable ignored) {
            return true;
        }
    }

    private static int accentFor(String profile) {
        if ("Gaming".equalsIgnoreCase(profile)) {
            return ACCENT_GAMING;
        }
        if ("Multitasking".equalsIgnoreCase(profile)) {
            return ACCENT_MULTITASKING;
        }
        return ACCENT_NONE;
    }

    private static int withAlpha(int color, float alpha) {
        return (color & 0x00FFFFFF) | (Math.round(alpha * 255) << 24);
    }

    private static Bitmap banner(Context context) {
        if (sBanner != null) {
            return sBanner;
        }
        try (InputStream stream = context.getAssets().open("Banner.webp")) {
            BitmapFactory.Options options = new BitmapFactory.Options();
            options.inSampleSize = 4;
            sBanner = BitmapFactory.decodeStream(stream, null, options);
        } catch (Throwable ignored) {
        }
        return sBanner;
    }

    private static int dp(Context context, float value) {
        return Math.round(value * context.getResources().getDisplayMetrics().density);
    }

    private static final class Avatar extends View {

        private final Bitmap portrait;
        private final int stroke;
        private final Paint backdrop = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint track = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint arc = new Paint(Paint.ANTI_ALIAS_FLAG);
        private ValueAnimator drain;

        Avatar(Context context, Bitmap source, int accent) {
            super(context);
            stroke = Math.max(2, dp(context, 2f));
            portrait = source == null ? null : focusCrop(source, dp(context, 30) - stroke);
            backdrop.setStyle(Paint.Style.FILL);
            backdrop.setColor(0xFF0B0D12);
            for (Paint paint : new Paint[] { track, arc }) {
                paint.setStyle(Paint.Style.STROKE);
                paint.setStrokeWidth(stroke);
            }
            track.setColor(withAlpha(accent, 0.18f));
            arc.setColor(accent);
            arc.setStrokeCap(Paint.Cap.ROUND);
        }

        void drain(long duration, boolean animate) {
            if (!animate) {
                return;
            }
            drain = ValueAnimator.ofFloat(1f, 0f);
            drain.setDuration(duration);
            drain.setInterpolator(new android.view.animation.LinearInterpolator());
            drain.addUpdateListener(new ValueAnimator.AnimatorUpdateListener() {
                @Override
                public void onAnimationUpdate(ValueAnimator animation) {
                    invalidate();
                }
            });
            drain.start();
        }

        void stop() {
            if (drain != null) {
                drain.cancel();
                drain = null;
            }
        }

        @Override
        protected void onDraw(Canvas canvas) {
            float cx = getWidth() / 2f;
            float cy = getHeight() / 2f;
            canvas.drawCircle(cx, cy, Math.min(getWidth(), getHeight()) / 2f, backdrop);
            if (portrait != null) {
                canvas.drawBitmap(portrait, cx - portrait.getWidth() / 2f,
                        cy - portrait.getHeight() / 2f, null);
            }
            float radius = (Math.min(getWidth(), getHeight()) - stroke) / 2f;
            RectF oval = new RectF(cx - radius, cy - radius, cx + radius, cy + radius);
            canvas.drawCircle(cx, cy, radius, track);
            float progress = drain == null ? 1f : (float) drain.getAnimatedValue();
            if (progress > 0f) {
                canvas.drawArc(oval, -90f, 360f * progress, false, arc);
            }
        }

        @Override
        protected void onDetachedFromWindow() {
            stop();
            super.onDetachedFromWindow();
        }

        private static Bitmap focusCrop(Bitmap source, int size) {
            Bitmap output = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888);
            Canvas canvas = new Canvas(output);
            Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
            BitmapShader shader = new BitmapShader(source, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP);
            float scale = Math.max((float) size / source.getWidth(), (float) size / source.getHeight());
            float tx = size / 2f - source.getWidth() * BANNER_FOCUS_X * scale;
            float ty = size / 2f - source.getHeight() * BANNER_FOCUS_Y * scale;
            tx = Math.min(0f, Math.max(size - source.getWidth() * scale, tx));
            ty = Math.min(0f, Math.max(size - source.getHeight() * scale, ty));
            Matrix matrix = new Matrix();
            matrix.setScale(scale, scale);
            matrix.postTranslate(tx, ty);
            shader.setLocalMatrix(matrix);
            paint.setShader(shader);
            canvas.drawCircle(size / 2f, size / 2f, size / 2f, paint);
            return output;
        }
    }

    private static final class Shown {
        final WindowManager manager;
        final View view;
        final Handler handler;
        final Avatar avatar;
        Runnable hide;
        PendingResult pending;

        Shown(WindowManager manager, View view, Handler handler, Avatar avatar,
                PendingResult pending) {
            this.manager = manager;
            this.view = view;
            this.handler = handler;
            this.avatar = avatar;
            this.pending = pending;
        }
    }
}