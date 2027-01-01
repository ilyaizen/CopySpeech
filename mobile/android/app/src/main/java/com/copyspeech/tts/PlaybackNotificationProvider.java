package com.copyspeech.tts;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;

import androidx.core.app.NotificationCompat;
import androidx.media3.common.MediaMetadata;
import androidx.media3.common.Player;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.session.CommandButton;
import androidx.media3.session.MediaNotification;
import androidx.media3.session.MediaSession;
import androidx.media3.session.MediaStyleNotificationHelper;

import com.google.common.collect.ImmutableList;

/** MediaStyle notification with Play/Pause and Stop for CopySpeech readings. */
@UnstableApi
final class PlaybackNotificationProvider implements MediaNotification.Provider {

    static final String CHANNEL_ID = "copyspeech_playback";
    static final String CHANNEL_NAME = "Playback";
    static final int NOTIFICATION_ID = 1001;

    private final Context context;

    PlaybackNotificationProvider(Context context) {
        this.context = context.getApplicationContext();
    }

    @Override
    public MediaNotification createNotification(
            MediaSession mediaSession,
            ImmutableList<CommandButton> mediaButtonPreferences,
            MediaNotification.ActionFactory actionFactory,
            MediaNotification.Provider.Callback onNotificationChangedCallback) {
        ensureChannel();

        Player player = mediaSession.getPlayer();
        int state = player.getPlaybackState();
        boolean playing = player.getPlayWhenReady() && state != Player.STATE_ENDED && state != Player.STATE_IDLE;

        MediaMetadata metadata = player.getMediaMetadata();
        CharSequence title = metadata.title != null ? metadata.title : "CopySpeech";
        CharSequence text = metadata.artist != null ? metadata.artist : "Reading aloud";

        // Explicit, immutable broadcasts to the non-exported PlaybackControlReceiver.
        PendingIntent toggle = PendingIntent.getBroadcast(
                context,
                1,
                new Intent(context, PlaybackControlReceiver.class).setAction(PlaybackControlReceiver.ACTION_TOGGLE),
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        PendingIntent stop = PendingIntent.getBroadcast(
                context,
                2,
                new Intent(context, PlaybackControlReceiver.class).setAction(PlaybackControlReceiver.ACTION_STOP),
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        NotificationCompat.Action toggleAction = new NotificationCompat.Action.Builder(
                        playing ? R.drawable.ic_pause : R.drawable.ic_play,
                        playing ? "Pause" : "Play",
                        toggle)
                .build();
        NotificationCompat.Action stopAction = new NotificationCompat.Action.Builder(R.drawable.ic_stop, "Stop", stop)
                .build();

        NotificationCompat.Builder builder = new NotificationCompat.Builder(context, CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_stat_copyspeech)
                .setContentTitle(title)
                .setContentText(text)
                .setContentIntent(mediaSession.getSessionActivity())
                .setDeleteIntent(stop)
                .setOnlyAlertOnce(true)
                .setShowWhen(false)
                .setOngoing(playing)
                .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
                .setCategory(NotificationCompat.CATEGORY_TRANSPORT)
                .addAction(toggleAction)
                .addAction(stopAction)
                .setStyle(new MediaStyleNotificationHelper.MediaStyle(mediaSession).setShowActionsInCompactView(0, 1));

        return new MediaNotification(NOTIFICATION_ID, builder.build());
    }

    @Override
    public boolean handleCustomCommand(MediaSession session, String action, android.os.Bundle extras) {
        return false;
    }

    @Override
    public NotificationChannelInfo getNotificationChannelInfo() {
        return new NotificationChannelInfo(CHANNEL_ID, CHANNEL_NAME);
    }

    private void ensureChannel() {
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager == null || manager.getNotificationChannel(CHANNEL_ID) != null) return;
        NotificationChannel channel = new NotificationChannel(CHANNEL_ID, CHANNEL_NAME, NotificationManager.IMPORTANCE_LOW);
        channel.setDescription("Reading controls while CopySpeech speaks");
        channel.setShowBadge(false);
        manager.createNotificationChannel(channel);
    }
}
