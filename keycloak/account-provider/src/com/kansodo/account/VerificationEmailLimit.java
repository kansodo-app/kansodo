package com.kansodo.account;

import jakarta.ws.rs.WebApplicationException;
import jakarta.ws.rs.core.MediaType;
import jakarta.ws.rs.core.Response;
import java.util.Map;

/** Also returns a useful 429 response for the administrator's send-email API. */
public final class VerificationEmailLimit extends WebApplicationException {

    private final VerificationEmailWindow.Decision decision;

    public VerificationEmailLimit(VerificationEmailWindow.Decision decision) {
        super(limitResponse(decision));
        this.decision = decision;
    }

    private static Response limitResponse(VerificationEmailWindow.Decision decision) {
        String detail = decision.dailyLimit()
            ? "Five verification emails are allowed per account in 24 hours."
            : "Please wait 60 seconds between verification emails.";
        return Response.status(429)
            .type(MediaType.APPLICATION_JSON_TYPE)
            .header("Retry-After", decision.retryAfter())
            .header("Cache-Control", "no-store")
            .entity(
                Map.of(
                    "error",
                    "verification_email_limit",
                    "detail",
                    detail,
                    "error_description",
                    detail
                )
            )
            .build();
    }

    public long retryAfter() {
        return decision.retryAfter();
    }

    public String messageKey() {
        return decision.dailyLimit()
            ? "kansodoVerificationEmailDailyLimit"
            : "kansodoVerificationEmailCooldown";
    }

    public String messageDelay() {
        if (!decision.dailyLimit()) return quantity(retryAfter(), "second");
        // Round up so the suggested wait never ends before the quota resets.
        long totalMinutes = (retryAfter() + 59) / 60;
        long hours = totalMinutes / 60;
        long minutes = totalMinutes % 60;
        if (hours == 0) return quantity(minutes, "minute");
        if (minutes == 0) return quantity(hours, "hour");
        return quantity(hours, "hour") + " and " + quantity(minutes, "minute");
    }

    private static String quantity(long value, String unit) {
        return value + " " + unit + (value == 1 ? "" : "s");
    }
}
