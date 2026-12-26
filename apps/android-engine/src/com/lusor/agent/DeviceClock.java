package com.lusor.agent;

import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.time.ZonedDateTime;
import java.time.format.DateTimeFormatter;
import java.util.Locale;
import java.util.TimeZone;

final class DeviceClock {
    private static final DateTimeFormatter LOCAL =
            DateTimeFormatter.ofPattern("uuuu-MM-dd'T'HH:mm:ssxxx", Locale.ROOT);

    final long epochMs;
    final String local;
    final String tz;
    final int utcOffsetMinutes;

    private DeviceClock(long epochMs, String local, String tz, int utcOffsetMinutes) {
        this.epochMs = epochMs;
        this.local = local;
        this.tz = tz;
        this.utcOffsetMinutes = utcOffsetMinutes;
    }

    static DeviceClock of(long epochMs, TimeZone zone) {
        ZoneId id;
        try {
            id = zone.toZoneId();
        } catch (RuntimeException e) {
            id = ZoneOffset.ofTotalSeconds(zone.getOffset(epochMs) / 1000);
        }
        ZonedDateTime at = Instant.ofEpochMilli(epochMs).atZone(id);
        return new DeviceClock(epochMs, LOCAL.format(at), zone.getID(), at.getOffset().getTotalSeconds() / 60);
    }
}
