package com.kansodo.account;

import java.util.List;

/** Dependency-free policy tests run when the Keycloak image is built. */
public final class VerificationEmailWindowTest {

    private static void check(boolean condition, String message) {
        if (!condition) throw new AssertionError(message);
    }

    public static void main(String[] args) {
        long now = 200_000;
        var first = VerificationEmailWindow.assess(List.of(), now);
        check(first.allowed(), "The initial email is allowed");
        check(
            first.recordSend(now).equals(List.of(now)),
            "The initial email counts toward the cap"
        );
        var early = VerificationEmailWindow.assess(List.of(now), now + 59);
        check(
            !early.allowed() && early.retryAfter() == 1 && !early.dailyLimit(),
            "Cooldown is exact"
        );
        check(
            VerificationEmailWindow.assess(List.of(now), now + 60).allowed(),
            "Resend allowed at 60 seconds"
        );

        var five = List.of(now, now + 60, now + 120, now + 180, now + 240);
        var full = VerificationEmailWindow.assess(five, now + 300);
        check(!full.allowed() && full.dailyLimit(), "Five sends exhaust the allowance");
        check(full.retryAfter() == 86_100, "Retry time follows the oldest send");
        // With six recent sends, one expiry still leaves the window full.
        var overCap = VerificationEmailWindow.assess(
            List.of(now + 300, now + 120, now, now + 60, now + 240, now + 180),
            now + 360
        );
        check(
            overCap.dailyLimit() && overCap.retryAfter() == 86_100,
            "Retry waits for the second oldest of six sends to expire"
        );
        var boundary = VerificationEmailWindow.assess(five, now + 86_400);
        check(
            boundary.allowed() && boundary.history().size() == 4,
            "Oldest send expires at 24 hours"
        );
        var sixth = boundary.recordSend(now + 86_400);
        check(
            VerificationEmailWindow.assess(sixth, now + 86_459).dailyLimit(),
            "Window rolls instead of resetting"
        );
        check(
            VerificationEmailWindow.assess(sixth, now + 86_460).allowed(),
            "Next allowance expires independently"
        );
        check(
            VerificationEmailWindow.assess(five, now + 86_640)
                .history()
                .isEmpty(),
            "Expired sends are pruned"
        );
        var unordered = VerificationEmailWindow.assess(List.of(now - 10, now - 500), now);
        check(
            unordered.history().equals(List.of(now - 500, now - 10)),
            "History is ordered before applying limits"
        );
        check(
            !unordered.allowed() && unordered.retryAfter() == 50,
            "Cooldown follows the newest send even if history arrived out of order"
        );
        try {
            full.recordSend(now + 300);
            throw new AssertionError("Rejected sends cannot be recorded");
        } catch (IllegalStateException expected) {
            // No quota can be reserved when the decision rejects it.
        }
        System.out.println("Verification email window tests passed");
    }
}
