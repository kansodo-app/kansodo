package com.kansodo.account;

import jakarta.ws.rs.core.Response;
import org.keycloak.authentication.RequiredActionContext;
import org.keycloak.authentication.requiredactions.VerifyEmail;
import org.keycloak.models.Constants;
import org.keycloak.models.UserModel;

public final class LimitedVerifyEmail extends VerifyEmail {

    @Override
    public int order() {
        return 1;
    }

    @Override
    public void requiredActionChallenge(RequiredActionContext context) {
        try {
            super.requiredActionChallenge(context);
        } catch (VerificationEmailLimit limit) {
            limited(context, limit);
        }
    }

    @Override
    public void processAction(RequiredActionContext context) {
        try {
            if (
                "kansodo".equals(context.getRealm().getName()) &&
                !context.getUser().isEmailVerified()
            ) {
                var em = VerificationEmailBudget.lockAccount(
                    context.getSession(),
                    context.getUser()
                );
                VerificationEmailBudget.check(em, context.getUser().getId());
            }
            super.processAction(context);
        } catch (VerificationEmailLimit limit) {
            limited(context, limit);
        }
    }

    private void limited(RequiredActionContext context, VerificationEmailLimit limit) {
        // A rejected send must not leave the authentication session marked as emailed.
        context.getAuthenticationSession().removeAuthNote(Constants.VERIFY_EMAIL_KEY);
        var page = context
            .form()
            .setError(limit.messageKey(), limit.messageDelay())
            .createResponse(UserModel.RequiredAction.VERIFY_EMAIL);
        context.challenge(
            Response.fromResponse(page)
                .status(429)
                .header("Retry-After", limit.retryAfter())
                .header("Cache-Control", "no-store")
                .build()
        );
    }
}
