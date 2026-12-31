package com.kansodo.account;

import java.util.ArrayList;
import java.util.List;

/** Rolling limits shared by every verification-email entry point. */
public final class VerificationEmailWindow {

    public static final long COOLDOWN_SECONDS = 60;
    public static final long WINDOW_SECONDS = 24 * 60 * 60;
    public static final int MAX_EMAILS = 5;

    public record Decision(List<Long> history, long retryAfter, boolean dailyLimit) {
        public boolean allowed() {
            return retryAfter == 0;
        }

        public List<Long> recordSend(long now) {
            if (!allowed()) throw new IllegalStateException("Verification email limit reached");
            var result = new ArrayList<>(history);
            result.add(now);
            return List.copyOf(result);
        }
    }

    public static Decision assess(List<Long> history, long now) {
        var recent = history
            .stream()
            .filter(sent -> sent > now - WINDOW_SECONDS)
            .sorted()
            .toList();
        if (recent.size() >= MAX_EMAILS) {
            return new Decision(
                recent,
                recent.get(recent.size() - MAX_EMAILS) + WINDOW_SECONDS - now,
                true
            );
        }
        if (!recent.isEmpty()) {
            long retry = recent.getLast() + COOLDOWN_SECONDS - now;
            if (retry > 0) return new Decision(recent, retry, false);
        }
        return new Decision(recent, 0, false);
    }
}
